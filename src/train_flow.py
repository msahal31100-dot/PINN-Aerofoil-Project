"""Step 3: train the flow PINN. No simulation data is used, only the physics loss.

    python -m src.train_flow                  full training (about 40 min on one CPU core)
    python -m src.train_flow --family five    the same for the 5-digit airfoils
    python -m src.train_flow --quick          a 1-minute trial, saved separately

Two phases:
    1. Adam, the usual neural-network optimiser, with fresh random points every step.
       Gets to a rough solution quickly, then crawls.
    2. Levenberg-Marquardt, the classic curve-fitting algorithm (scipy's least_squares
       uses it too). The loss is a sum of squares, and for a small network we can afford
       to solve for the best step for all weights at once. It takes over where Adam stalls.

Outputs: models/flow_pinn.pt and results/flow_pinn_training.csv
"""
import argparse
import time
import warnings

import numpy as np
import pandas as pd
import torch
from torch.func import functional_call, jacrev, vmap

from src import config
from src.conformal import airfoil_outline
from src.families import FAMILIES, FOUR
from src.flow_pinn import FlowPINN, physics_loss, physics_residuals, shape_inputs
from src.make_airfoils import family_argument

warnings.filterwarnings("ignore", message=".*torch.jit.script.*")


def random_shapes(n, rng, family=FOUR):
    """n rows of (m, p, t): half from the core that real wings use, half from the whole range."""
    def draw(ranges, n):
        lows, highs = np.array(list(ranges.values())).T
        lows = lows - np.array([0.004, 0, 0])     # slightly negative camber, so 00xx is interior
        shapes = lows + (highs - lows) * rng.random((2 * n, 3))
        return shapes[family.fold(*shapes.T) <= config.DESIGN_MAX_FOLD][:n]
    return np.vstack([draw(family.core, n // 2), draw(family.design, n - n // 2)])


class PointSampler:
    """Hands out random points around random airfoils of a NACA family."""

    def __init__(self, n_shapes, seed, device="cpu", dtype=torch.float32, family=FOUR):
        m, p, t = random_shapes(n_shapes, np.random.default_rng(seed), family).T
        outline = airfoil_outline(m, p, t, 100, family)

        def tensor(a):
            return torch.as_tensor(a, dtype=dtype, device=device)
        self.theta, self.log_r, self.slope = map(tensor, (outline.theta, outline.log_r, outline.slope))
        self.shape = shape_inputs(tensor(m), tensor(p), tensor(t), family)
        self.generator = torch.Generator(device=device).manual_seed(seed)

    def draw(self, n):
        """n points: a fifth on the airfoil, the rest spread outwards but denser near it.

        Returns s, theta, ln R, slope and the shape inputs, ready for physics_residuals().
        """
        def rand():
            return torch.rand(n, generator=self.generator, device=self.theta.device, dtype=self.theta.dtype)
        i = (rand() * self.theta.shape[0]).long()        # which airfoil
        j = (rand() * self.theta.shape[1]).long()        # which direction around it
        s = 1 - rand() ** 2
        s[: n // 5] = 1.0
        return s, self.theta[i, j], self.log_r[i, j], self.slope[i, j], self.shape[i]


def train_adam(model, sampler, steps, record):
    first, last = config.PINN_ADAM_LR
    optimizer = torch.optim.Adam(model.parameters(), lr=first)
    decay = torch.optim.lr_scheduler.ExponentialLR(optimizer, (last / first) ** (1 / steps))
    for step in range(1, steps + 1):
        optimizer.zero_grad()
        loss = physics_loss(model, sampler.draw(config.PINN_ADAM_BATCH))
        loss.backward()
        optimizer.step()
        decay.step()
        if step % max(1, steps // 20) == 0:
            record("adam", step, loss.item())


def train_levenberg_marquardt(model, sampler, exam, steps, record, checkpoint, n_points=config.PINN_LM_POINTS, chunk=1000):
    """Least-squares training: at each step, solve for the best change of all weights.

    Near the current weights w the mismatch r changes almost linearly, r(w + d) = r + J d,
    where J holds the derivative of every mismatch with respect to every weight. The d that
    minimises |r + J d|^2 solves (J'J) d = -J'r. The straight-line picture only holds nearby,
    so "damping" is added to the diagonal: large damping means a short, careful step. It is
    lowered after a step that works and raised after one that does not.

    `exam` is a batch of points around other airfoils, never trained on. The loss that gets
    printed and logged is measured there.
    """
    names = [name for name, _ in model.named_parameters()]
    shapes = [w.shape for w in model.parameters()]
    sizes = [w.numel() for w in model.parameters()]
    weights = torch.cat([w.detach().reshape(-1) for w in model.parameters()])
    identity = torch.eye(len(weights), dtype=weights.dtype, device=weights.device)

    def as_model(vector):
        """The network with its weights taken from one long vector."""
        parts = {n: v.view(s) for n, v, s in zip(names, torch.split(vector, sizes), shapes)}
        return lambda *inputs: functional_call(model, parts, inputs)

    def mismatch(vector, *point):
        return physics_residuals(as_model(vector), *point)
    jacobian = vmap(jacrev(mismatch), in_dims=(None, 0, 0, 0, 0, 0))

    def loss_at(vector, points):
        with torch.no_grad():
            return physics_loss(as_model(vector), points).item()

    damping, first, last = 1e-3, *n_points
    for step in range(1, steps + 1):
        if step % config.PINN_LM_REDRAW == 1:
            n = int(first + (last - first) * step / steps)
            points = sampler.draw(n)
            loss = loss_at(weights, points)
        JtJ, Jtr = torch.zeros_like(identity, dtype=torch.float32), torch.zeros_like(weights)
        for part in zip(*(torch.split(c, chunk) for c in points)):     # in pieces, to save memory
            J = jacobian(weights, *part).reshape(-1, len(weights))
            r = mismatch(weights, *part).detach().reshape(-1)
            Jtr += J.T @ r
            J = J.float()                                  # J'J takes most of the time. 32 bits halve it and are
            JtJ += J.T @ J                                 # good enough: a poor step is refused below anyway
        JtJ, Jtr = JtJ.double() / n, Jtr / n

        for _ in range(12):
            d = torch.linalg.solve(JtJ + damping * identity, -Jtr)
            new_loss = loss_at(weights + d, points)
            if new_loss < loss:
                weights, loss = weights + d, new_loss
                damping = max(damping / 3, 1e-13)
                break
            damping *= 4
        if step % 10 == 0 or step == steps:
            record("lm", step, loss_at(weights, exam))
            model.load_state_dict({n: v.view(s) for n, v, s in zip(names, torch.split(weights, sizes), shapes)})
            torch.save(model.state_dict(), checkpoint)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--quick", action="store_true", help="tiny run to check the code")
    parser.add_argument("--adam", type=int, default=config.PINN_ADAM_STEPS)
    parser.add_argument("--lm", type=int, default=config.PINN_LM_STEPS)
    family_argument(parser)
    args = parser.parse_args()
    family = FAMILIES[args.family]
    points = config.PINN_LM_POINTS
    if args.quick:
        args.adam, args.lm, points = 300, 5, (4000, 4000)

    config.MODELS_DIR.mkdir(exist_ok=True)
    config.RESULTS_DIR.mkdir(exist_ok=True)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    torch.manual_seed(config.RANDOM_SEED)
    model = FlowPINN(config.PINN_WIDTH, config.PINN_DEPTH).to(device)
    print(f"{sum(w.numel() for w in model.parameters())} weights, on {device}")
    log, start = [], time.perf_counter()

    def record(phase, step, loss):
        log.append({"phase": phase, "step": step, "loss": loss, "seconds": round(time.perf_counter() - start, 1)})
        print(f"{phase:4s} {step:5d}  loss {loss:.3e}  {log[-1]['seconds']:.0f} s", flush=True)

    train_adam(model, PointSampler(config.PINN_N_SHAPES, config.RANDOM_SEED, device, family=family), args.adam, record)
    model.double()                          # least squares needs the extra digits
    sampler, unseen = (PointSampler(config.PINN_N_SHAPES, config.RANDOM_SEED + k, device, torch.float64, family) for k in (1, 2))
    train_levenberg_marquardt(model, sampler, unseen.draw(40000), args.lm, record, family.model_file("flow_pinn_checkpoint"), points)

    name = "flow_pinn_quick" if args.quick else "flow_pinn"
    torch.save({k: v.cpu() for k, v in model.state_dict().items()}, family.model_file(name))
    pd.DataFrame(log).to_csv(family.result_file(f"{name}_training"), index=False, float_format="%.4e")


if __name__ == "__main__":
    main()
