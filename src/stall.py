"""Where does a real airfoil stall, and what does its lift curve look like on the way there?

    from src.predict import Airfoil
    from src.stall import RealSection, estimate_stall
    estimate_stall(Airfoil("2412"), 3e6)           # {'alpha': 15.6, 'cl': 1.51, ...}
    RealSection(Airfoil("2412"), 3e6).at([4, 14])  # lift and drag with the stall in the right place

XFoil lets the lift grow for too long, and the viscous network has learned that from it: the
computed peak comes several degrees late and is 16 to 37% too high. So this file does not use
the peak as it is. It uses what 16 real sections with 4 digits and 5 with 5 digits did (data/wind_tunnel),
each family for itself, by thickness:

    angle   the angle of attack at which they stalled
    keep    the lift they had there, as a share of the computed lift at the same angle

Those tests were done at Reynolds numbers of 6 and 9 million. At lower ones stall comes earlier,
and there the computed peak is the guide: real sections got to about 85% of that angle.

RealSection then bends the computed lift curve so that it ends in that stall. Past it, no one can
say much without a wind tunnel. There the numbers follow a flat plate and are only a rough guide.
"""
from functools import lru_cache

import numpy as np
import pandas as pd

from src import config
from src.families import FOUR

PEAK_SHARE = 0.85      # real stall angle / angle of the computed peak, from the two tests at lower Reynolds
                       # numbers: NACA 4412 at 1.5 million (13.9 / 16.5) and 0012 at 2.9 million (16.1 / 18)
BEND_FROM = 0.6        # the bend starts at this share of the maximum lift. Of 0.3 to 0.9 this fits the measured
                       # curves of NACA 0012 best (src/validate.py)
ANGLE_MARGIN = 1.5     # the page warns from this many degrees before the estimate ...
LIFT_MARGIN = 0.05     # ... or from this share below the estimated maximum lift
SWEEP = np.arange(config.ALPHA_MIN, config.ALPHA_MAX + 0.25, 0.5)


def data_range(known):
    """First and last row where the networks have something to go by.

    `known` is the chance that XFoil finds a solution. On strongly curved thin sections it wavers, so
    one dip must not end the curve. Start at the surest angle, walk outwards while XFoil succeeds at
    least 3 times in 10, then go back to where it succeeds more often than not.
    """
    first = last = int(np.argmax(known))
    if known[first] <= 0.5:
        return None
    while last + 1 < len(known) and known[last + 1] > 0.3:
        last += 1
    while first > 0 and known[first - 1] > 0.3:
        first -= 1
    while known[last] <= 0.5:
        last -= 1
    while known[first] <= 0.5:
        first += 1
    return first, last


def computed_peak(cl, first, last, way=1):
    """Walk along the computed lift curve, way = 1: nose up, -1: nose down. Returns (row, is it a real peak).

    It is not a real peak when the lift is still growing at the last angle with an answer.
    """
    row = peak = min(last, max(first, int(np.abs(cl - 0.1).argmin())))       # start near zero lift
    while first <= row <= last:
        if way * (cl[peak] - cl[row]) > 0.1:                                 # lift has clearly dropped
            return peak, True
        if way * (cl[row] - cl[peak]) > 0:
            peak = row
        row += way
    return peak, peak != (last if way > 0 else first)


def measured_stalls(family=FOUR):
    """The tested sections (16 with 4 digits, 5 with 5): thickness, stall angle, maximum lift, and the same angle on the computed curve."""
    from src.predict import Airfoil
    summary = pd.read_csv(family.tunnel_file, dtype={"naca": str})
    table = pd.DataFrame({"naca": summary.naca, "reynolds": 9e6, "angle": summary.alpha_at_clmax_deg, "clmax": summary.clmax})
    if family is FOUR:
        points = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_lift_drag.csv")
        top = points.loc[points[points.source == "Abbott & von Doenhoff 1959"].cl.idxmax()]
        table.loc[len(table)] = ["0012", 6e6, top.alpha_deg, top.cl]
    computed = [float(Airfoil(row.naca).solve(row.angle, row.reynolds)["cl"]) for row in table.itertuples()]
    table["keep"] = table.clmax / computed
    table["thickness"] = table.naca.str[-2:].astype(int)
    return table


def calibrate(table, family=FOUR):
    """Average angle and keep for every measured thickness.

    The 5-digit tests start at 12%. Thinner sections of that family follow the 4-digit table, scaled so that both meet there.
    """
    own = table.groupby("thickness")[["angle", "keep"]].mean().reset_index()
    if family is FOUR:
        return own
    four, first = load_calibration(FOUR), own.iloc[0]
    thin = four[four.thickness < first.thickness].copy()
    for name in ("angle", "keep"):
        thin[name] *= first[name] / np.interp(first.thickness, four.thickness, four[name])
    return pd.concat([thin, own], ignore_index=True)


@lru_cache(maxsize=2)
def load_calibration(family=FOUR):
    return pd.read_csv(family.result_file("stall_calibration"))


def estimate_stall(airfoil, reynolds, way=1, calibration=None):
    """Angle and lift at which a real section like this one should stall.

    Both are NaN when XFoil has no answer up to that point. That happens on thin sections at low
    Reynolds numbers. `first` and `last` are the angles between which there is an answer.
    """
    table = load_calibration(airfoil.family) if calibration is None else calibration
    angle = np.interp(100 * airfoil.t, table.thickness, table.angle)
    keep = np.interp(100 * airfoil.t, table.thickness, table.keep)

    sweep = airfoil.sweep(reynolds, SWEEP)
    alpha, cl = sweep.alpha.to_numpy(), sweep.cl.to_numpy()
    found = data_range(sweep.known.to_numpy())
    if found is None:                                                         # no answer at any angle
        return dict.fromkeys(("alpha", "cl", "computed_alpha", "computed_cl", "first", "last"), np.nan)
    first, last = found
    peak, real_peak = computed_peak(cl, first, last, way)
    if real_peak:
        angle = min(angle, max(0.0, PEAK_SHARE * way * alpha[peak]))
    edge = alpha[last if way > 0 else first]
    known = angle <= way * edge
    return {"alpha": way * angle if known else np.nan,
            "cl": keep * float(np.interp(way * angle, alpha, cl)) if known else np.nan,
            "computed_alpha": alpha[peak], "computed_cl": cl[peak], "first": alpha[first], "last": alpha[last]}


def flat_plate(alpha):
    """Lift and drag of a flat plate at a steep angle, a fair picture of any stalled section.

    Hoerner, Fluid-Dynamic Drag (1965): the force at right angles to the plate is 1 / (0.222 + 0.283 / sin alpha).
    """
    a = np.radians(np.abs(np.asarray(alpha, dtype=float)))
    force = np.sin(a) / (0.222 * np.sin(a) + 0.283)
    return np.sign(alpha) * force * np.cos(a), force * np.sin(a)


def fading_angle(airfoil):
    """Over how many degrees the lift falls after the stall. A rule of thumb.

    McCullough and Gault (NACA TN 2502, 1951) describe the kinds of stall. Where the air leaves at a thin, round
    nose, the lift drops at once. Where it leaves at the tail first, on thick or cambered sections, it fades.
    """
    camber = 100 * airfoil.m if airfoil.family is FOUR else 0         # the 230 sections drop suddenly although they are cambered
    return float(np.clip(2 + 0.6 * (100 * airfoil.t - 12) + 1.5 * camber, 2, 10))


class RealSection:
    """Lift and drag at one Reynolds number, bent to the stall that wind tunnels found.

    Between BEND_FROM and the maximum, with x going from 0 to 1 in angle:

        cl = clmax - (clmax - cl_start) (1 - x)^n

    n is chosen so that the curve leaves the computed one without a kink. At the stall it is level.
    Drag stays as computed up to the stall. After it, both go over to those of a flat plate.

    Where XFoil's answers end before any stall is known, the curve is not bent and the flat plate takes over there.
    """

    def __init__(self, airfoil, reynolds, calibration=None, bend_from=BEND_FROM):
        self.bend_from = bend_from
        sweep = airfoil.sweep(reynolds, SWEEP)
        self.alpha, self.cl, self.log_cd = sweep.alpha.to_numpy(), sweep.cl.to_numpy(), np.log(sweep.cd.to_numpy())
        self.fade = fading_angle(airfoil)
        self.sides = [side for side in (self._bend(airfoil, reynolds, way, calibration) for way in (1, -1)) if side]

    def _bend(self, airfoil, reynolds, way, calibration):
        """Where the bend starts and how strong it is, for nose up (way = 1) or nose down (-1)."""
        stall = estimate_stall(airfoil, reynolds, way, calibration)
        if np.isnan(stall["last"]):                                                   # no answer at any angle
            return None
        if np.isnan(stall["alpha"]):
            edge = stall["last"] if way > 0 else stall["first"]
            return {"way": way, "start": np.inf, "stall": way * edge, "clmax": way * float(np.interp(edge, self.alpha, self.cl)), "power": 1.0}
        alpha, cl = way * self.alpha[::way], way * self.cl[::way]                     # rising angles, lift counted positive
        top_angle, top = way * stall["alpha"], way * stall["cl"]
        i = int(np.argmax((cl >= self.bend_from * top) & (alpha > alpha[np.abs(cl).argmin()])))
        start = alpha[i - 1] + (self.bend_from * top - cl[i - 1]) / (cl[i] - cl[i - 1]) * (alpha[i] - alpha[i - 1])
        slope = (cl[i] - cl[i - 1]) / (alpha[i] - alpha[i - 1])
        power = max(1.0, slope * (top_angle - start) / ((1 - self.bend_from) * top))
        return {"way": way, "start": start, "stall": top_angle, "clmax": top, "power": power}

    def at(self, alpha):
        """cl, cd and `stalled` for one angle or many, in degrees."""
        alpha = np.asarray(alpha, dtype=float)
        cl, cd = np.interp(alpha, self.alpha, self.cl), np.exp(np.interp(alpha, self.alpha, self.log_cd))
        stalled = np.zeros(alpha.shape, dtype=bool)
        for side in self.sides:
            a, top = side["way"] * alpha, side["clmax"]
            if np.isfinite(side["start"]):
                x = np.clip((a - side["start"]) / (side["stall"] - side["start"]), 0, 1)
                cl = np.where(a > side["start"], side["way"] * (top - (1 - self.bend_from) * top * (1 - x) ** side["power"]), cl)
            past = np.clip((a - side["stall"]) / self.fade, 0, 1)
            left = 1 - past**2 * (3 - 2 * past)                       # 1 at the stall, 0 when the flat plate has taken over
            plate_cl, plate_cd = flat_plate(alpha)
            cl = np.where(a > side["stall"], left * side["way"] * top + (1 - left) * plate_cl, cl)
            cd = np.where(a > side["stall"], left * cd + (1 - left) * plate_cd, cd)
            stalled |= a > side["stall"]
        return {"cl": cl, "cd": cd, "stalled": stalled}


def leave_one_out(table, family=FOUR):
    """Estimate each tested section from the others. The honest measure of how good this is."""
    from src.predict import Airfoil
    rows = []
    for i, row in table.iterrows():
        guess = estimate_stall(Airfoil(row.naca), row.reynolds, calibration=calibrate(table.drop(i), family))
        rows.append({"naca": row.naca, "reynolds": row.reynolds, "angle_tunnel": row.angle, "angle_estimate": guess["alpha"],
                     "angle_computed": guess["computed_alpha"], "clmax_tunnel": row.clmax, "clmax_estimate": guess["cl"],
                     "clmax_computed": guess["computed_cl"]})
    return pd.DataFrame(rows)
