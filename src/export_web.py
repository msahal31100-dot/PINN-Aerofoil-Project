"""Step 6: put the trained networks into the web page.

    python -m src.export_web

Writes docs/model.js: the weights of both networks, the wind-tunnel points the page draws,
and the accuracy numbers it quotes (taken from results/, never typed by hand).
Run it after every training run, otherwise the page keeps using the old networks, and again after src/check_flight.py.
"""
import base64
import json

import numpy as np
import pandas as pd
import torch

from src import config
from src.families import FIVE, FOUR
from src.stall import ANGLE_MARGIN, BEND_FROM, PEAK_SHARE, load_calibration


def pack(name, family=FOUR):
    """Layer sizes, all weights as base64 text (32-bit numbers), and how the shape is scaled before it goes in."""
    weights = torch.load(family.model_file(name), map_location="cpu")
    layers = sorted({int(name.split(".")[1]) for name in weights})
    W = [weights[f"net.{i}.weight"].numpy() for i in layers]
    b = [weights[f"net.{i}.bias"].numpy() for i in layers]
    numbers = np.concatenate([part.ravel() for pair in zip(W, b) for part in pair]).astype("<f4")
    return {"sizes": [W[0].shape[1]] + [w.shape[0] for w in W],
            "shape": list(family.scales), "middle": family.middle, "weights": base64.b64encode(numbers.tobytes()).decode()}


def number_range():
    """Which NACA numbers the page offers, in digits, with 4 of them and with 5, and where the wind-tunnel data ends."""
    def percent(values):
        return [round(100 * v) for v in values]
    four = {"camber": percent(config.UI_RANGES["camber"]), "position": [round(10 * p) for p in config.UI_RANGES["camber_pos"]],
            "thickness": percent(config.UI_RANGES["thickness"]), "fold": config.UI_MAX_FOLD}
    five = {**{name: list(ends) for name, ends in config.FIVE_DIGITS.items()},
            "thickness": percent(config.FIVE_UI_RANGES["thickness"]), "fold": config.UI_MAX_FOLD}
    tested = {"last": int(config.LAST_TESTED), "thickness": percent(config.TESTED_THICKNESS),
              "series": config.TESTED_FIVE, "seriesThickness": percent(config.TESTED_FIVE_THICKNESS)}
    return four, five, tested


def wind_tunnel_points():
    summary = pd.concat([pd.read_csv(family.tunnel_file, dtype={"naca": str}) for family in (FOUR, FIVE)])
    points = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_lift_drag.csv")
    pressure = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_pressure.csv")
    lift = points[points.source == "Abbott & von Doenhoff 1959"]
    drag = points[points.source.str.contains("drag polar")]
    return {
        "summary": {r.naca: {"zeroLift": r.alpha_zero_lift_deg, "slope": r.lift_slope_per_deg, "linearEnd": r.alpha_end_of_linear_deg,
                             "stall": r.alpha_at_clmax_deg, "clmax": r.clmax} for r in summary.itertuples()},
        "lift0012": lift[["alpha_deg", "cl"]].round(3).values.tolist(),
        "drag0012": drag[["cl", "cd"]].round(5).values.tolist(),
        "pressure0012": pressure[pressure.alpha_deg == 10][["x", "cp"]].round(4).values.tolist(),
    }


def stall_table(family=FOUR):
    """What src/stall.py needs, for the page to make the same estimate."""
    table = load_calibration(family)
    return {"thickness": table.thickness.tolist(), "angle": table.angle.round(2).tolist(), "keep": table.keep.round(4).tolist(),
            "peakShare": PEAK_SHARE, "angleMargin": ANGLE_MARGIN, "bendFrom": BEND_FROM}


def accuracy_section():
    """The words and numbers of the section "How close is it to a real wind tunnel?"."""
    s = json.loads((config.RESULTS_DIR / "summary.json").read_text())
    five = json.loads((config.RESULTS_DIR / "five_digit_summary.json").read_text())
    offered, _, _ = number_range()
    stall = pd.read_csv(config.RESULTS_DIR / "stall_check.csv", dtype={"naca": str})
    return {
        "intro": "Wind tunnels measured this family of airfoils from the 1930s on, and the results are public. "
                 "The networks were never trained on them, so they are a fair test.",
        "pressureCaption": "NACA 0012 at 10 degrees, top surface. Circles: Gregory and O'Reilly, 1970. Line: this page.",
        "clmaxCaption": f"One pair per NACA section. The computed peak (grey) is {s['stall_clmax_mape_computed']:.0f}% too high on average, like XFoil's, "
                        "which the network learned from. So the page bends every lift curve to a stall read from the measurements (blue). For "
                        f"each section it was read from the 15 others, and it is off by {s['stall_clmax_mape']:.0f}% and {s['stall_angle_mae']:.0f}°.",
        "five": f"Numbers with five digits, like 23012, have two networks of their own, trained and checked in the same way. On {five['test_airfoils']:.0f} such "
                f"sections kept out of training they are {five['test_cl_mae']:.3f} off in lift coefficient and {five['test_cd_mape']:.1f}% in drag, against XFoil. Wind tunnels "
                f"tested 23012 to 23024. When the stall of each is read from the other four, it is off by {five['stall_angle_mae']:.1f}° and {five['stall_clmax_mape']:.0f}% of the lift.",
        "sheet": {
            "four": "Calculated, not measured. The flow comes from a physics-informed neural network that solves ideal flow, friction from a second network trained on XFoil "
                    f"(smooth surface, Ncrit 9). Against the NACA wind tunnel, over 15 sections up to {config.LAST_TESTED}, the zero-lift angle is {s['family_alpha0_mae']:.1f}° off on average. The stall is read "
                    f"from those tests and is off by {s['stall_angle_mae']:.0f}° and {s['stall_clmax_mape']:.0f}% of the lift on sections left out. This is one section of an endless wing, below Mach 0.3.",
            "five": "Calculated, not measured. The flow comes from a physics-informed neural network that solves ideal flow, friction from a second network trained on XFoil "
                    f"(smooth surface, Ncrit 9). Against the NACA wind tunnel, on 23012 to 23024, the zero-lift angle is {five['alpha0_mae']:.1f}° off on average. The stall is read "
                    f"from those tests and is off by {five['stall_angle_mae']:.0f}° and {five['stall_clmax_mape']:.0f}% of the lift on sections left out. This is one section of an endless wing, below Mach 0.3.",
        },
        "beyond": f"The wind-tunnel data used here stops at NACA {config.LAST_TESTED}. Past that, nothing on this page has been checked against a "
                  f"measurement. The numbers are calculated: the networks learned from XFoil runs up to {offered['camber'][1]}% camber and "
                  f"{offered['thickness'][1]}% thickness. On {s['beyond_airfoils']:.0f} such sections kept out of training they are {s['beyond_cl_mae']:.3f} "
                  f"off in lift coefficient and {s['beyond_cd_mape']:.1f}% in drag, against XFoil. XFoil itself is less dependable there, because "
                  "the air leaves thick and strongly curved sections early. Use these numbers to compare ideas, not to size a wing.",
        "clmax": [[r.naca, round(r.clmax_tunnel, 2), round(r.clmax_computed, 2), round(r.clmax_estimate, 2)] for r in stall.itertuples()],
        "facts": [
            [f"{s['family_alpha0_mae']:.1f}°", "average error in the angle where lift is zero, against the wind tunnel, 15 sections"],
            [f"{s['family_slope_mape']:.0f}%", "average error in how fast lift grows with angle, against the wind tunnel, 15 sections"],
            [f"{s['near_stall_cl_mae']:.3f}", f"average error in lift coefficient on the way to the stall, NACA 0012 in three wind tunnels. Before the correction it was {s['near_stall_cl_mae_computed']:.3f}"],
            [f"{s['test_cl_mae']:.3f}", f"average error in lift coefficient against XFoil, on {s['test_airfoils']:.0f} sections up to {config.LAST_TESTED} kept out of training. In drag it is {s['test_cd_mape']:.1f}%"],
            [f"{s['flow_cl_mean_error']:.4f}", "average error of the flow network in ideal lift coefficient against the exact solution, on 100 airfoils it never saw"],
        ],
        "flight": flight_section(),
        "limits": [
            "After the stall. Up to there the lift curve is corrected with wind-tunnel data. Past it the numbers go over to those of a flat plate, which is only a rough guide.",
            "Air that has broken away. The point where it leaves the surface is worked out from the lost lift. The grey wake behind it is a sketch.",
            "High speed. Compressibility is left out, so keep below about 100 m/s (Mach 0.3).",
            "Whole wings. The page works them out from their sections with Prandtl's lifting line: straight wings, no sweep, flaps, fuselage or propeller wash.",
            "Flights. The aircraft climbs, dives and pitches, but never rolls or spins, and the pilot only holds an angle of attack. A real stall is rougher.",
            "Rough or dirty surfaces. The numbers are for a smooth, clean surface in calm air. Bugs, rivets and rain add drag and bring stall forward.",
            f"Other families. Only NACA 4-digit shapes with camber up to {offered['camber'][1]}%, camber position {offered['position'][0]}0 to "
            f"{offered['position'][1]}0% and thickness {offered['thickness'][0]} to {offered['thickness'][1]}%, and 5-digit ones with a 0 in the middle.",
        ],
    }


def flight_section():
    """The words and numbers of "The wing and the simulation", from src/check_flight.py. Left out until that has run."""
    path = config.RESULTS_DIR / "wing_and_flight.json"
    if not path.exists():
        return []
    checks = json.loads(path.read_text())
    stall = checks["stall_knots"]
    names = ", ".join(f"{name.replace('Cessna ', '')}: {page:g} instead of {handbook} knots" for name, (page, handbook) in stall.items())
    worst = max(abs(page / handbook - 1) for page, handbook in stall.values())
    gust = max(abs(page / formula - 1) for _, page, formula in checks["gust_load"])
    page, theory = checks["phugoid_s"]
    return [
        [f"{100 * worst:.0f}%", f"largest error in the stall speed of three Cessnas with a NACA 2412 wing, against their handbooks. {names}"],
        [f"{100 * gust:.0f}%", "largest difference between the load factor of a gust here and the formula that light aircraft are certified with, at three speeds"],
        [f"{100 * abs(page / theory - 1):.0f}%", f"difference in the slow swing of height and speed that every aircraft has. Here it takes {page:.1f} s, by Lanchester's formula of 1908 {theory:.1f} s"],
    ]


def main():
    four, five, tested = number_range()
    model = {"range": four, "tested": tested, "flow": pack("flow_pinn"), "viscous": pack("viscous_net"),
             "five": {"range": five, "flow": pack("flow_pinn", FIVE), "viscous": pack("viscous_net", FIVE), "stall": stall_table(FIVE)},
             "windTunnel": wind_tunnel_points(), "stall": stall_table(), "trust": accuracy_section()}
    path = config.WEB_DIR / "model.js"
    path.write_text("/* Written by `python -m src.export_web`. Do not edit by hand. */\n"
                    f"window.AIRFOIL_MODEL = {json.dumps(model, ensure_ascii=False)};\n", encoding="utf-8")
    print(f"Wrote {path} ({path.stat().st_size / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
