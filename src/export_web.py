"""Step 6: put the trained networks into the web page.

    python -m src.export_web

Writes docs/model.js: the weights of both networks, the wind-tunnel points the page draws,
and the accuracy numbers it quotes (taken from results/, never typed by hand).
Run it after every training run, otherwise the page keeps using the old networks.
"""
import base64
import json

import numpy as np
import pandas as pd
import torch

from src import config
from src.flow_pinn import SHAPE_SCALES
from src.stall import ANGLE_MARGIN, LIFT_MARGIN, PEAK_SHARE, load_calibration


def pack(path):
    """Layer sizes, all weights as base64 text (32-bit numbers), and how the shape is scaled before it goes in."""
    weights = torch.load(path, map_location="cpu")
    layers = sorted({int(name.split(".")[1]) for name in weights})
    W = [weights[f"net.{i}.weight"].numpy() for i in layers]
    b = [weights[f"net.{i}.bias"].numpy() for i in layers]
    numbers = np.concatenate([part.ravel() for pair in zip(W, b) for part in pair]).astype("<f4")
    return {"sizes": [W[0].shape[1]] + [w.shape[0] for w in W],
            "shape": list(SHAPE_SCALES), "weights": base64.b64encode(numbers.tobytes()).decode()}


def number_range():
    """Which NACA numbers the page offers, in digits, and where the wind-tunnel data ends."""
    offered = {name: [round(scale * v) for v in config.UI_RANGES[key]]
               for name, key, scale in [("camber", "camber", 100), ("position", "camber_pos", 10), ("thickness", "thickness", 100)]}
    offered["fold"] = config.UI_MAX_FOLD
    tested = {"last": int(config.LAST_TESTED), "thickness": [round(100 * t) for t in config.TESTED_THICKNESS]}
    return offered, tested


def wind_tunnel_points():
    summary = pd.read_csv(config.WIND_TUNNEL_DIR / "naca_4digit_summary.csv", dtype={"naca": str})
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


def stall_table():
    """What src/stall.py needs, for the page to make the same estimate."""
    table = load_calibration()
    return {"thickness": table.thickness.tolist(), "angle": table.angle.round(2).tolist(), "keep": table.keep.round(4).tolist(),
            "peakShare": PEAK_SHARE, "angleMargin": ANGLE_MARGIN, "liftMargin": LIFT_MARGIN}


def accuracy_section():
    """The words and numbers of the section "How close is it to a real wind tunnel?"."""
    s = json.loads((config.RESULTS_DIR / "summary.json").read_text())
    offered, _ = number_range()
    family = pd.read_csv(config.RESULTS_DIR / "wind_tunnel_family.csv", dtype={"naca": str})
    return {
        "intro": "Wind tunnels measured this family of airfoils from the 1930s on, and the results are public. "
                 "The networks were never trained on them, so they are a fair test.",
        "pressureCaption": "NACA 0012 at 10 degrees, top surface. Circles: Gregory and O'Reilly, 1970. Line: this page.",
        "clmaxCaption": f"One circle per NACA section at Reynolds number 9 million. The computed peak is {s['family_clmax_bias']:.0f}% too high on "
                        "average, like XFoil, which the network learned from. So the page reads stall from the measurements instead. On "
                        f"sections it was not given, that is off by {s['stall_angle_mae']:.0f}° and {s['stall_clmax_mape']:.0f}%.",
        "beyond": f"The wind-tunnel data used here stops at NACA {config.LAST_TESTED}. Past that, nothing on this page has been checked against a "
                  f"measurement. The numbers are calculated: the networks learned from XFoil runs up to {offered['camber'][1]}% camber and "
                  f"{offered['thickness'][1]}% thickness. On {s['beyond_airfoils']:.0f} such sections kept out of training they are {s['beyond_cl_mae']:.3f} "
                  f"off in lift coefficient and {s['beyond_cd_mape']:.1f}% in drag, against XFoil. XFoil itself is less dependable there, because "
                  "the air leaves thick and strongly curved sections early. Use these numbers to compare ideas, not to size a wing.",
        "clmax": [[r.naca, round(r.clmax_tunnel, 2), round(r.clmax_net, 2)] for r in family.itertuples()],
        "facts": [
            [f"{s['family_alpha0_mae']:.1f}°", "average error in the angle where lift is zero, against the wind tunnel, 15 sections"],
            [f"{s['family_slope_mape']:.0f}%", "average error in how fast lift grows with angle, against the wind tunnel, 15 sections"],
            [f"{s['test_cl_mae']:.3f}", f"average error in lift coefficient against XFoil, on {s['test_airfoils']:.0f} sections up to {config.LAST_TESTED} kept out of training. In drag it is {s['test_cd_mape']:.1f}%"],
            [f"{s['flow_cl_mean_error']:.4f}", "average error of the flow network in ideal lift coefficient against the exact solution, on 100 airfoils it never saw"],
        ],
        "limits": [
            "Stall. Close to it the lift reads high. The picture always shows air that follows the surface, so past stall the page greys it out and the numbers are only a rough guide.",
            "High speed. Compressibility is left out, so keep below about 100 m/s (Mach 0.3).",
            "Whole wings. This is a 2D section. A real wing loses some lift and gains drag at its tips.",
            "Rough or dirty surfaces. The numbers are for a smooth, clean surface in calm air. Bugs, rivets and rain add drag and bring stall forward.",
            f"Other families. Only NACA 4-digit shapes with camber up to {offered['camber'][1]}%, camber position {offered['position'][0]}0 to "
            f"{offered['position'][1]}0% and thickness {offered['thickness'][0]} to {offered['thickness'][1]}%.",
        ],
    }


def main():
    offered, tested = number_range()
    model = {"range": offered, "tested": tested, "flow": pack(config.MODELS_DIR / "flow_pinn.pt"), "viscous": pack(config.MODELS_DIR / "viscous_net.pt"),
             "windTunnel": wind_tunnel_points(), "stall": stall_table(), "trust": accuracy_section()}
    path = config.WEB_DIR / "model.js"
    path.write_text("/* Written by `python -m src.export_web`. Do not edit by hand. */\n"
                    f"window.AIRFOIL_MODEL = {json.dumps(model, ensure_ascii=False)};\n", encoding="utf-8")
    print(f"Wrote {path} ({path.stat().st_size / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
