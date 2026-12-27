"""Step 4: train the viscous network on the XFoil runs, and compare it with baselines.

    python -m src.train_viscous              train the final network
    python -m src.train_viscous --family five    the same for the 5-digit airfoils
    python -m src.train_viscous --baselines  also train and score the simpler models
    python -m src.train_viscous --quick      a 1-minute trial, saved separately

The airfoils are split 70/15/15 into train, validation and test (data/airfoil_params.csv).
    train       adjusts the weights
    validation  picks the best epoch ("early stopping"), so the network does not
                memorise the noise of the training airfoils
    test        is touched once, at the end, to report the accuracy

Outputs: models/viscous_net.pt, results/viscous_*.csv
"""
import argparse
import time

import numpy as np
import pandas as pd
import torch
from torch.nn.functional import binary_cross_entropy_with_logits, huber_loss

from src import config
from src.families import FAMILIES, FOUR
from src.flow import AirfoilFlow
from src.make_airfoils import family_argument
from src.viscous_net import ViscousNet

# Typical size of an error we care about. Dividing by it puts all outputs on one scale.
ERROR_SCALE = {"cl": 0.02, "log_cd": 0.04, "cm": 0.003, "xtr_top": 0.03, "xtr_bottom": 0.03}


def load_dataset(family=FOUR):
    """Every point XFoil was asked for, with the airfoil shape, the split and the PINN's ideal lift.

    The column `found` says whether XFoil converged there. Where it did not, cl, cd, cm are empty.
    """
    airfoils = pd.read_csv(family.params_file)
    runs = pd.read_csv(family.log_file)[["airfoil_id", "reynolds"]]
    alphas = np.arange(config.ALPHA_MIN, config.ALPHA_MAX + config.ALPHA_STEP / 2, config.ALPHA_STEP)
    asked = runs.merge(pd.DataFrame({"alpha": alphas}), how="cross")
    polars = asked.merge(pd.read_csv(family.polars_file), how="left", on=["airfoil_id", "reynolds", "alpha"])
    polars["found"] = polars.cd.notna()
    ideal = [AirfoilFlow(a.camber, a.camber_pos, a.thickness, family=family) for a in airfoils.itertuples()]
    airfoils["radius"] = [f.radius for f in ideal]
    airfoils["zero_lift"] = [f.zero_lift_angle for f in ideal]
    data = polars.merge(airfoils, on="airfoil_id")
    data["ideal_cl"] = (8 * np.pi * data.radius
                        * np.sin(np.radians(data.alpha) - data.zero_lift))
    return data


def to_tensors(data, device="cpu"):
    def column(name):
        return torch.tensor(data[name].to_numpy(), dtype=torch.float32, device=device)
    x = [column(c) for c in ["camber", "camber_pos", "thickness", "alpha", "reynolds", "ideal_cl"]]
    y = {"cl": column("cl"), "log_cd": torch.log(column("cd")), "cm": column("cm"),
         "xtr_top": column("xtr_top"), "xtr_bottom": column("xtr_bottom"), "found": column("found")}
    return x, y


def loss_function(prediction, target):
    """Huber loss where XFoil has an answer, plus a yes/no loss for whether it has one.

    Huber is squared for small errors and linear for large ones. Deep in stall XFoil itself
    is erratic, and the linear part stops a few such points from dominating the training.
    """
    found = target["found"] > 0.5
    total = 0.0
    for name, scale in ERROR_SCALE.items():
        total = total + huber_loss(prediction[name][found] / scale, target[name][found] / scale)
    return total / len(ERROR_SCALE) + 0.1 * binary_cross_entropy_with_logits(prediction["known"], target["found"])


def train_network(data, use_ideal_lift=True, epochs=config.VISCOUS_EPOCHS, seed=0, verbose=True, check_every=1, family=FOUR):
    torch.manual_seed(seed)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    x, y = to_tensors(data[data.split == "train"], device)
    x_val, y_val = to_tensors(data[data.split == "validation"], device)
    model = ViscousNet(config.VISCOUS_WIDTH, config.VISCOUS_DEPTH, use_ideal_lift, family).to(device)
    first, last = config.VISCOUS_LR
    optimizer = torch.optim.Adam(model.parameters(), lr=first)
    decay = torch.optim.lr_scheduler.ExponentialLR(optimizer, (last / first) ** (1 / epochs))

    best, best_weights, log = np.inf, None, []
    for epoch in range(1, epochs + 1):
        order, total = torch.randperm(len(x[0]), device=device), 0.0
        for i in range(0, len(order), config.VISCOUS_BATCH):
            pick = order[i:i + config.VISCOUS_BATCH]
            optimizer.zero_grad()
            loss = loss_function(model(*(c[pick] for c in x)), {k: v[pick] for k, v in y.items()})
            loss.backward()
            optimizer.step()
            total += loss.item() * len(pick)
        decay.step()
        if epoch % check_every:
            continue
        with torch.no_grad():
            validation = loss_function(model(*x_val), y_val).item()
        log.append({"epoch": epoch, "train_loss": total / len(order), "validation_loss": validation})
        if validation < best:
            best, best_weights = validation, {k: v.detach().clone() for k, v in model.state_dict().items()}
        if verbose and epoch % 25 == 0:
            print(f"epoch {epoch:4d}  train {log[-1]['train_loss']:.3f}  validation {validation:.3f}", flush=True)
    model.load_state_dict(best_weights)
    return model.cpu().eval(), pd.DataFrame(log)


def predict(model, data):
    """Network answers for a table of cases, as columns cl, cd, cm, xtr_top, xtr_bottom, known."""
    x, _ = to_tensors(data)
    with torch.no_grad():
        out = model(*x)
    table = pd.DataFrame({name: value.numpy() for name, value in out.items()}, index=data.index)
    table["cd"] = np.exp(table.pop("log_cd"))
    table["known"] = 1 / (1 + np.exp(-table.known))
    return table


def scores(truth, prediction, columns=("cl", "cd", "cm")):
    """R2, mean absolute error, worst error, and for drag the typical percentage error."""
    row = {}
    for c in columns:
        error = prediction[c] - truth[c]
        row[f"{c}_r2"] = 1 - (error**2).sum() / ((truth[c] - truth[c].mean()) ** 2).sum()
        row[f"{c}_mae"] = error.abs().mean()
        row[f"{c}_max"] = error.abs().max()
        if c == "cd":
            row["cd_mape_%"] = 100 * (error.abs() / truth[c]).mean()
    return row


# ---- Baselines: what the network has to beat --------------------------------------

def thin_airfoil_theory(data):
    """Cl = 2 pi (alpha - alpha0), with alpha0 from the camber line. No thickness, no friction."""
    beta = np.linspace(0, np.pi, 400)
    x = 0.5 * (1 - np.cos(beta))
    cl = np.empty(len(data))
    for (m, p), rows in data.groupby(["camber", "camber_pos"]).indices.items():
        slope = np.where(x < p, 2 * m / p**2, 2 * m / (1 - p) ** 2) * (p - x)
        alpha0 = -np.trapezoid(slope * (np.cos(beta) - 1), beta) / np.pi
        cl[rows] = 2 * np.pi * (np.radians(data.alpha.to_numpy()[rows]) - alpha0)
    return cl


def gaussian_process(data, n_points=2500, seed=0):
    """A Gaussian process on a random subset: its cost grows with the cube of the points."""
    from sklearn.gaussian_process import GaussianProcessRegressor
    from sklearn.gaussian_process.kernels import RBF, WhiteKernel
    train, test = data[(data.split == "train") & data.found], data[(data.split == "test") & data.found]
    subset = train.sample(n_points, random_state=seed)

    def features(d):
        return ViscousNet.inputs(*to_tensors(d)[0][:5]).numpy()
    prediction = pd.DataFrame(index=test.index)
    for name in ("cl", "cd", "cm"):
        y = np.log(subset.cd) if name == "cd" else subset[name]
        kernel = RBF(np.ones(5), (0.05, 20)) + WhiteKernel(1e-3, (1e-6, 1e-1))
        gp = GaussianProcessRegressor(kernel, normalize_y=True, random_state=seed)
        gp.fit(features(subset), y.to_numpy())
        answer = gp.predict(features(test))
        prediction[name] = np.exp(answer) if name == "cd" else answer
    return prediction


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--baselines", action="store_true", help="also train and score the simpler models")
    parser.add_argument("--quick", action="store_true", help="short run to check the code")
    parser.add_argument("--epochs", type=int, default=config.VISCOUS_EPOCHS)
    family_argument(parser)
    args = parser.parse_args()
    family = FAMILIES[args.family]
    if args.quick:
        args.epochs = 25

    config.RESULTS_DIR.mkdir(exist_ok=True)
    data = load_dataset(family)
    test = data[(data.split == "test") & data.found]
    print(data[data.found].groupby("split").airfoil_id.agg(["nunique", "size"]).to_string())

    start = time.perf_counter()
    model, log = train_network(data, epochs=args.epochs, family=family)
    print(f"trained in {time.perf_counter() - start:.0f} s")
    if args.quick:                                       # a trial must not replace the trained network
        torch.save(model.state_dict(), family.model_file("viscous_net_quick"))
        print(pd.Series(scores(test, predict(model, test))).round(4).to_string())
        return
    torch.save(model.state_dict(), family.model_file("viscous_net"))
    log.to_csv(family.result_file("viscous_training"), index=False, float_format="%.5f")

    table = {"PINN + viscous network": scores(test, predict(model, test))}
    if args.baselines:
        plain, _ = train_network(data, use_ideal_lift=False, epochs=args.epochs, verbose=False, family=family)
        table["Same network without the PINN"] = scores(test, predict(plain, test))
        table["Gaussian process, 2500 points"] = scores(test, gaussian_process(data))
        table["Flow PINN alone (no friction)"] = scores(test, pd.DataFrame({"cl": test.ideal_cl}), ["cl"])
        thin = pd.DataFrame({"cl": thin_airfoil_theory(test)}, index=test.index)
        table["Thin-airfoil theory"] = scores(test, thin, ["cl"])
    table = pd.DataFrame(table).T
    table.index.name = "model"
    table.to_csv(family.result_file("viscous_test_scores"), float_format="%.5f")
    print(table.round(4).T.to_string())


if __name__ == "__main__":
    main()
