"""Ask the trained networks about any NACA 4- or 5-digit airfoil.

    python -m src.predict 2412                              at 4 degrees, Re = 3 million
    python -m src.predict 4415 --alpha 8 --re 1e6
    python -m src.predict 2412 --alpha 4 --plot flow.png    also save a picture of the flow
    python -m src.predict 2412 --sweep                      table from -8 to 18 degrees
    python -m src.predict 23012                             a 5-digit section
    python -m src.predict 7430                              past 4424: works, with a warning

From Python:

    from src.predict import Airfoil
    wing = Airfoil("2412")
    wing.solve(alpha=4, reynolds=3e6)      # {'cl': ..., 'cd': ..., 'cm': ..., ...}
"""
import argparse

import numpy as np
import pandas as pd
import torch

from src import config
from src.families import FIVE, FOUR
from src.flow import AirfoilFlow
from src.naca import beyond_tests, family_of, naca_label, parse_naca
from src.viscous_net import ViscousNet

NOT_TESTED = "calculated / extrapolated numbers, not actual test data. "
TESTS_END = {FOUR: f"The wind-tunnel data here ends at NACA {config.LAST_TESTED}.",
             FIVE: f"Of the 5-digit sections, the wind-tunnel data here covers NACA {config.TESTED_FIVE}06 to {config.TESTED_FIVE}24."}


def load_viscous_net(family=FOUR):
    weights = torch.load(family.model_file("viscous_net"), map_location="cpu")
    width = weights["net.0.weight"].shape[0]
    depth = sum(name.endswith("weight") for name in weights) - 1
    model = ViscousNet(width, depth, family=family)
    model.load_state_dict(weights)
    return model.eval()


class Airfoil:
    """Both networks behind one simple interface."""

    def __init__(self, naca=None, *, camber=None, camber_pos=0.4, thickness=None, family=FOUR):
        """Give a NACA number, or the three values themselves (fractions of chord) and the family."""
        self.m, self.p, self.t = parse_naca(naca) if naca else (camber, camber_pos, thickness)
        self.family = family_of(naca) if naca else family
        self.name = f"NACA {naca}".replace("NACA NACA", "NACA") if naca else naca_label(self.m, self.p, self.t, family)
        self.warnings = self._check_range()
        self.flow = AirfoilFlow(self.m, self.p, self.t, family=self.family)
        self.viscous = load_viscous_net(self.family)

    def _check_range(self):
        """What a user has to know before trusting the numbers, as sentences."""
        values = {"camber": self.m, "camber_pos": self.p, "thickness": self.t}
        outside = [f"{name} = {values[name]:g} is outside the trained range {low:g} to {high:g}"
                   for name, (low, high) in self.family.design.items()
                   if not low <= values[name] <= high]
        if self.family.fold(self.m, self.p, self.t) > config.DESIGN_MAX_FOLD:
            outside.append("the lower surface folds or nearly folds near the nose, which neither network has seen")
        return ([NOT_TESTED + TESTS_END[self.family]] if beyond_tests(self.m, self.p, self.t, self.family) else []) + outside

    def solve(self, alpha, reynolds):
        """Lift, drag, moment and transition at one angle (degrees) or an array of angles.

        `known` is the chance that XFoil has a solution there. Below 0.5, do not trust the rest.
        """
        alpha = np.asarray(alpha, dtype=float)
        a = torch.tensor(alpha, dtype=torch.float32)
        def same(v):
            return torch.full_like(a, float(v))
        ideal = torch.tensor(self.flow.lift(alpha), dtype=torch.float32)
        with torch.no_grad():
            out = self.viscous(same(self.m), same(self.p), same(self.t), a, same(reynolds), ideal)
        result = {name: value.numpy().astype(float) for name, value in out.items()}
        result["cd"] = np.exp(result.pop("log_cd"))
        result["known"] = 1 / (1 + np.exp(-result["known"]))
        result["ideal_cl"] = ideal.numpy().astype(float)
        return result

    def sweep(self, reynolds, alphas=np.arange(-8, 18.5, 0.5)):
        table = pd.DataFrame({"alpha": alphas, **self.solve(alphas, reynolds)})
        table["lift_to_drag"] = table.cl / table.cd
        return table

    def pressure(self, alpha, reynolds):
        """x and Cp along the surface, for the lift the real airfoil has."""
        cl = self.solve(alpha, reynolds)["cl"]
        return self.flow.surface_pressure(self.flow.matching_angle(cl))


def plot_flow(airfoil, alpha, reynolds, path):
    """Pressure around the airfoil with streamlines, and pressure along its surface."""
    import matplotlib.pyplot as plt
    from src.plotting import PRESSURE_COLOURS, SERIES, apply_style
    apply_style()
    angle = float(airfoil.flow.matching_angle(airfoil.solve(alpha, reynolds)["cl"]))
    turn = np.exp(-1j * np.radians(angle))                       # tilt the airfoil, not the wind
    X, Y = np.meshgrid(np.linspace(-0.9, 1.5, 480), np.linspace(-0.6, 0.6, 240))
    body = (X + 1j * Y) / turn + 0.25
    u, v = airfoil.flow.velocity(body.real, body.imag, angle)
    velocity = (u + 1j * v) * turn
    cp = 1 - np.abs(velocity) ** 2

    fig, (ax, side) = plt.subplots(1, 2, figsize=(13, 4.2), width_ratios=[2, 1])
    ax.contourf(X, Y, np.clip(cp, -2, 1), levels=np.linspace(-2, 1, 61), cmap=PRESSURE_COLOURS, vmin=-2, vmax=2)
    ax.streamplot(X[0], Y[:, 0], velocity.real, velocity.imag, density=1.3, color="#333333", linewidth=0.6, arrowsize=0.7)
    outline = (airfoil.flow.z - 0.25) * turn
    ax.fill(outline.real, outline.imag, color="black", zorder=3)
    ax.set(aspect="equal", xlim=(-0.9, 1.5), ylim=(-0.6, 0.6), title=f"{airfoil.name} at {alpha:g} degrees")
    ax.set_axis_off()
    x, cp = airfoil.pressure(alpha, reynolds)
    side.plot(x, cp, color=SERIES[1])
    side.invert_yaxis()
    side.set(xlabel="x / chord", title="Pressure coefficient along the surface")
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("naca", help="NACA number, e.g. 2412 or 23012")
    parser.add_argument("--alpha", type=float, default=4.0, help="angle of attack in degrees")
    parser.add_argument("--re", type=float, default=3e6, help="Reynolds number, e.g. 1e6")
    parser.add_argument("--sweep", action="store_true", help="print a table over all angles")
    parser.add_argument("--plot", metavar="FILE.png", help="save a picture of the flow")
    args = parser.parse_args()

    try:
        airfoil = Airfoil(args.naca)
    except ValueError as problem:
        parser.error(str(problem))
    for warning in airfoil.warnings:
        print("Warning:", warning)
    low, high = config.REYNOLDS_RANGE
    if not low <= args.re <= high:
        print(f"Warning: Re = {args.re:g} is outside the trained range {low:g} to {high:g}")

    if args.sweep:
        print(airfoil.sweep(args.re).iloc[::2].round(4).to_string(index=False))
    else:
        r = airfoil.solve(args.alpha, args.re)
        print(f"{airfoil.name} at {args.alpha:g} degrees, Re = {args.re:g}")
        print(f"  lift coefficient    {r['cl']:8.3f}   (ideal flow: {r['ideal_cl']:.3f})")
        print(f"  drag coefficient    {r['cd']:8.5f}")
        print(f"  lift / drag         {r['cl'] / r['cd']:8.1f}")
        print(f"  moment coefficient  {r['cm']:8.4f}")
        print(f"  turbulent from      {100 * r['xtr_top']:.0f}% of chord on top, {100 * r['xtr_bottom']:.0f}% below")
        from src.stall import estimate_stall
        stall = estimate_stall(airfoil, args.re)
        if not np.isnan(stall["alpha"]):
            print(f"  real sections like this {'might ' if any(NOT_TESTED in w for w in airfoil.warnings) else ''}stall near "
                  f"{stall['alpha']:.0f} degrees, at a lift of about {stall['cl']:.1f}")
        if not stall["first"] <= args.alpha <= stall["last"]:
            print("  XFoil finds no steady flow at this angle, so these numbers are a guess.")
    if args.plot:
        plot_flow(airfoil, args.alpha, args.re, args.plot)
        print("Saved", args.plot)


if __name__ == "__main__":
    main()
