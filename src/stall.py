"""Where does a real airfoil stall? Read from wind-tunnel data, not from the networks.

    from src.predict import Airfoil
    from src.stall import estimate_stall
    estimate_stall(Airfoil("2412"), 3e6)      # {'alpha': 15.6, 'cl': 1.51, ...}

XFoil lets the lift grow for too long, and the viscous network has learned that from it: the
computed peak comes several degrees late and is 16 to 37% too high. So this file does not use
the peak as it is. It uses what 16 real sections did (data/wind_tunnel), by thickness:

    angle   the angle of attack at which they stalled
    keep    the lift they had there, as a share of the computed lift at the same angle

Those tests were done at Reynolds numbers of 6 and 9 million. At lower ones stall comes earlier,
and there the computed peak is the guide: real sections got to about 85% of that angle.
"""
from functools import lru_cache

import numpy as np
import pandas as pd

from src import config

CALIBRATION_FILE = config.RESULTS_DIR / "stall_calibration.csv"
PEAK_SHARE = 0.85      # real stall angle / angle of the computed peak, from the two tests at lower Reynolds
                       # numbers: NACA 4412 at 1.5 million (13.9 / 16.5) and 0012 at 2.9 million (16.1 / 18)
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


def measured_stalls():
    """The 16 sections: thickness, stall angle, maximum lift, and the same angle on the computed curve."""
    from src.predict import Airfoil
    summary = pd.read_csv(config.WIND_TUNNEL_DIR / "naca_4digit_summary.csv", dtype={"naca": str})
    table = pd.DataFrame({"naca": summary.naca, "reynolds": 9e6, "angle": summary.alpha_at_clmax_deg, "clmax": summary.clmax})
    points = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_lift_drag.csv")
    top = points.loc[points[points.source == "Abbott & von Doenhoff 1959"].cl.idxmax()]
    table.loc[len(table)] = ["0012", 6e6, top.alpha_deg, top.cl]
    computed = [float(Airfoil(row.naca).solve(row.angle, row.reynolds)["cl"]) for row in table.itertuples()]
    table["keep"] = table.clmax / computed
    table["thickness"] = table.naca.str[2:].astype(int)
    return table


def calibrate(table):
    """Average angle and keep for every measured thickness."""
    return table.groupby("thickness")[["angle", "keep"]].mean().reset_index()


@lru_cache(maxsize=1)
def load_calibration():
    return pd.read_csv(CALIBRATION_FILE)


def estimate_stall(airfoil, reynolds, way=1, calibration=None):
    """Angle and lift at which a real section like this one should stall.

    Both are NaN when XFoil has no answer up to that point. That happens on thin sections at low
    Reynolds numbers. `first` and `last` are the angles between which there is an answer.
    """
    table = load_calibration() if calibration is None else calibration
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


def leave_one_out(table):
    """Estimate each tested section from the other 15. The honest measure of how good this is."""
    from src.predict import Airfoil
    rows = []
    for i, row in table.iterrows():
        guess = estimate_stall(Airfoil(row.naca), row.reynolds, calibration=calibrate(table.drop(i)))
        rows.append({"naca": row.naca, "reynolds": row.reynolds, "angle_tunnel": row.angle, "angle_estimate": guess["alpha"],
                     "angle_computed": guess["computed_alpha"], "clmax_tunnel": row.clmax, "clmax_estimate": guess["cl"],
                     "clmax_computed": guess["computed_cl"]})
    return pd.DataFrame(rows)
