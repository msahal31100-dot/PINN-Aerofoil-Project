"""Step 5 for the second family, NACA 5-digit. The same three questions as in src/validate.py, in short.

    python -m src.validate_five
    python -m src.validate_five --xfoil     repeats the five XFoil reference runs first

Outputs: results/five_digit_*.csv, results/five_digit_summary.json, figures/09_five_digit.png and its table in README.md
"""
import argparse
import json

from src import config
from src.families import FIVE
from src.plotting import apply_style
from src.validate import (check_flow, check_stall, check_wind_tunnel_family, figure_family, markdown_table, run_xfoil_references,
                          scores_by_region, test_points, write_readme)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--xfoil", action="store_true", help="repeat the XFoil reference runs")
    if parser.parse_args().xfoil:
        run_xfoil_references(FIVE)
    apply_style()

    flow = check_flow(FIVE)
    test, _ = test_points(FIVE)
    regions = scores_by_region({"5-digit": test})
    regions.index.name = "region"
    regions.to_csv(FIVE.result_file("viscous_by_region"), float_format="%.5f")
    family = check_wind_tunnel_family(FIVE)
    stall, _ = check_stall(FIVE)
    every = regions.loc["5-digit, all points"]

    s = {
        "flow_cl_mean_error": flow.cl_error.mean(), "flow_cl_max_error": flow.cl_error.max(),
        "test_airfoils": every.airfoils, "test_cl_mae": every.cl_mae, "test_cd_mape": every["cd_mape_%"],
        "alpha0_mae": (family.alpha0_net - family.alpha0_tunnel).abs().mean(), "alpha0_mae_xfoil": (family.alpha0_xfoil - family.alpha0_tunnel).abs().mean(),
        "slope_mape": 100 * (family.slope_net / family.slope_tunnel - 1).abs().mean(), "slope_mape_xfoil": 100 * (family.slope_xfoil / family.slope_tunnel - 1).abs().mean(),
        "clmax_mape": 100 * (family.clmax_net / family.clmax_tunnel - 1).abs().mean(), "clmax_mape_xfoil": 100 * (family.clmax_xfoil / family.clmax_tunnel - 1).abs().mean(),
        "stall_angle_mae": (stall.angle_estimate - stall.angle_tunnel).abs().mean(),
        "stall_clmax_mape": 100 * (stall.clmax_estimate / stall.clmax_tunnel - 1).abs().mean(),
    }
    s = {name: float(f"{value:.5g}") for name, value in s.items()}
    (config.RESULTS_DIR / "five_digit_summary.json").write_text(json.dumps(s, indent=2) + "\n")
    figure_family(family, stall, "09_five_digit.png")
    write_readme({"five": markdown_table(
        ["NACA 5-digit", "Error", "XFoil itself"],
        [["Ideal lift against the exact solution, 100 airfoils", f"{s['flow_cl_mean_error']:.4f}", "–"],
         [f"Lift coefficient against XFoil, {s['test_airfoils']:.0f} airfoils kept out of training", f"{s['test_cl_mae']:.4f}", "–"],
         ["Drag against XFoil, the same airfoils", f"{s['test_cd_mape']:.1f}%", "–"],
         ["Zero-lift angle against the wind tunnel, 23012 to 23024", f"{s['alpha0_mae']:.2f}°", f"{s['alpha0_mae_xfoil']:.2f}°"],
         ["Lift slope against the wind tunnel", f"{s['slope_mape']:.1f}%", f"{s['slope_mape_xfoil']:.1f}%"],
         ["Maximum lift as computed, against the wind tunnel", f"{s['clmax_mape']:.0f}%", f"{s['clmax_mape_xfoil']:.0f}%"],
         ["Maximum lift from the stall estimate, each section from the other four", f"{s['stall_clmax_mape']:.0f}%", "–"],
         ["Stall angle from the estimate", f"{s['stall_angle_mae']:.1f}°", "–"]])})
    print(json.dumps(s, indent=2))
    print(stall.round(3).to_string())


if __name__ == "__main__":
    main()
