"""Step 5: how good is it? Every number in the README and on the page comes from here.

    python -m src.validate            uses the saved XFoil reference runs
    python -m src.validate --xfoil    repeats those runs first (needs XFoil)
    python -m src.validate --keep-times    does not measure the speed again, for when the computer is busy

Three separate questions:
    1. Flow PINN against the exact potential-flow solution, on airfoils it never saw.
    2. Viscous network against XFoil, on the test airfoils it never saw. Sections up to NACA 4424
       and beyond are counted separately, because question 3 can only be asked for the first.
    3. Both together against NACA wind-tunnel measurements, including where stall begins.

Outputs: results/*.csv, results/summary.json, figures/*.png and the tables in README.md
"""
import argparse
import json
import re
import time

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

from src import config
from src.exact_flow import ExactFlow
from src.families import FOUR
from src.flow import AirfoilFlow
from src.naca import beyond_tests, naca_label, parse_naca
from src.plotting import INK, INK_SECONDARY, PREDICTION, SERIES, XFOIL, apply_style
from src.predict import Airfoil, load_viscous_net, plot_flow
from src.stall import BEND_FROM, RealSection, calibrate, leave_one_out, load_calibration, measured_stalls
from src.train_viscous import load_dataset, predict, scores

CATALOGUE_FILE = config.RESULTS_DIR / "xfoil_catalogue.csv"
CATALOGUE_CP_FILE = config.RESULTS_DIR / "xfoil_pressure_0012.csv"
RE_FAMILY, RE_0012, RE_PRESSURE = 9e6, 6e6, 2.88e6      # Reynolds numbers of the measurements
SHAPE = ["camber", "camber_pos", "thickness"]
REGIONS = ["below stall", "within 2 deg of stall", "past stall"]


# ---- 1. Flow PINN against the exact solution ---------------------------------------

def check_flow(family=FOUR, n_shapes=100, alphas=(0, 4, 8)):
    """Lift and surface pressure on random airfoils from the range offered on the page."""
    rng = np.random.default_rng(2026)
    lows, highs = np.array(list(family.ui.values())).T
    rows = []
    for m, p, t in lows + (highs - lows) * rng.random((n_shapes, 3)):
        pinn, exact = AirfoilFlow(m, p, t, family=family), ExactFlow(m, p, t, n_per_side=100, family=family)
        for alpha in alphas:
            error = pinn.surface_pressure(alpha)[1] - exact.surface_pressure(alpha)[1]
            rows.append({"camber": m, "camber_pos": p, "thickness": t, "alpha": alpha,
                         "cl_exact": exact.lift(alpha), "cl_pinn": pinn.lift(alpha),
                         "cp_rms_error": np.sqrt(np.mean(error**2)), "cp_max_error": np.abs(error).max(),
                         "cp_lowest_exact": exact.surface_pressure(alpha)[1].min()})
    table = pd.DataFrame(rows)
    table["cl_error"] = (table.cl_pinn - table.cl_exact).abs()
    table.to_csv(family.result_file("flow_vs_exact"), index=False, float_format="%.5f")
    return table


# ---- 2. Viscous network against XFoil ----------------------------------------------

def test_points(family=FOUR):
    """Every point of the test airfoils: what XFoil found, what the network says (_net), and how far it is from the stall."""
    data = load_dataset(family)
    asked = data[data.split == "test"].copy()
    answer = predict(load_viscous_net(family), asked)
    asked[[f"{c}_net" for c in answer.columns]] = answer
    known_right = ((asked.known_net >= 0.5) == asked.found).mean()
    test = asked[asked.found]

    run = ["airfoil_id", "reynolds"]
    peaks = test.loc[test.groupby(run).cl.idxmax()].set_index(run).alpha.rename("alpha_stall")
    test = test.join(peaks, on=run)
    test["from_stall"] = test.alpha - test.alpha_stall
    test["region"] = np.select([test.from_stall <= -2, test.from_stall <= 2], REGIONS[:2], REGIONS[2])
    return test, known_right


def scores_by_region(groups):
    """groups = {name: points}. One row of errors for each group as a whole and for each region of it."""
    renamed = {"cl_net": "cl", "cd_net": "cd", "cm_net": "cm"}
    table = {}
    for group, points in groups.items():
        for name in ["all points", *REGIONS]:
            part = points if name == "all points" else points[points.region == name]
            table[f"{group}, {name}"] = {"airfoils": part.airfoil_id.nunique(), "points": len(part),
                                         **scores(part, part[list(renamed)].rename(columns=renamed))}
    return pd.DataFrame(table).T


def check_viscous():
    """Test airfoils only. Errors are split at NACA 4424, and by how close each point is to stall."""
    test, known_right = test_points()
    test["beyond"] = [beyond_tests(*shape) for shape in test[SHAPE].to_numpy()]
    table = scores_by_region({"up to 4424": test[~test.beyond], "beyond 4424": test[test.beyond]})
    table.index.name = "region"
    table.to_csv(config.RESULTS_DIR / "viscous_by_region.csv", float_format="%.5f")

    stall = []
    for (airfoil, reynolds), run in test[test.known_net >= 0.5].groupby(["airfoil_id", "reynolds"]):
        top, top_net = run.loc[run.cl.idxmax()], run.loc[run.cl_net.idxmax()]
        if top.alpha < config.ALPHA_MAX:                     # only runs where XFoil did reach a peak
            stall.append({"airfoil_id": airfoil, "reynolds": reynolds, "clmax": top.cl, "clmax_net": top_net.cl_net,
                          "alpha_stall": top.alpha, "alpha_stall_net": top_net.alpha})
    return test, table, pd.DataFrame(stall), known_right


# ---- 3. Against the wind tunnel ------------------------------------------------------

def run_xfoil_references(family=FOUR):
    """XFoil at the exact conditions of the measurements, so its own error can be told apart."""
    from src.xfoil import viscous_polar, viscous_pressure
    summary = pd.read_csv(family.tunnel_file, dtype={"naca": str})
    polars = []
    for naca, reynolds in [(n, RE_FAMILY) for n in summary.naca] + ([("0012", RE_0012), ("0012", RE_PRESSURE)] if family is FOUR else []):
        start = time.perf_counter()
        polar, _ = viscous_polar(*parse_naca(naca), reynolds, family=family)
        polars.append(polar.assign(naca=naca, reynolds=reynolds, seconds=round(time.perf_counter() - start, 2)))
        print(f"XFoil NACA {naca} at Re = {reynolds:g}: {len(polar)} points")
    pd.concat(polars).to_csv(family.result_file("xfoil_catalogue"), index=False)
    if family is not FOUR:
        return
    pressures = viscous_pressure(*parse_naca("0012"), RE_PRESSURE, [0, 10, 15])
    pd.concat([pd.DataFrame(cp, columns=["x", "cp"]).assign(alpha=a) for a, cp in zip([0, 10, 15], pressures)]
              ).to_csv(CATALOGUE_CP_FILE, index=False)


def line_features(alpha, cl, cm):
    """Zero-lift angle, lift slope and low-angle moment, the way NACA read them off a plot."""
    alpha, cl, cm = map(np.asarray, (alpha, cl, cm))
    linear = np.abs(cl) <= 0.45
    slope, offset = np.polyfit(alpha[linear], cl[linear], 1)
    return -offset / slope, slope, cm[linear].mean()


def check_wind_tunnel_family(family=FOUR):
    """The sections with published data at Re = 9 million: 15 with 4 digits, 5 with 5."""
    measured = pd.read_csv(family.tunnel_file, dtype={"naca": str})
    xfoil = pd.read_csv(family.result_file("xfoil_catalogue"), dtype={"naca": str})
    rows = []
    for tunnel in measured.itertuples():
        row = {"naca": tunnel.naca, "alpha0_tunnel": tunnel.alpha_zero_lift_deg, "slope_tunnel": tunnel.lift_slope_per_deg,
               "cm_tunnel": tunnel.cm_quarter_chord, "clmax_tunnel": tunnel.clmax}
        net = Airfoil(tunnel.naca).sweep(RE_FAMILY, np.arange(-10, 20.5, 0.5))
        runs = xfoil[(xfoil.naca == tunnel.naca) & (xfoil.reynolds == RE_FAMILY)]
        for name, polar in [("net", net), ("xfoil", runs)]:
            row[f"alpha0_{name}"], row[f"slope_{name}"], row[f"cm_{name}"] = line_features(polar.alpha, polar.cl, polar.cm)
            trusted = polar.known >= 0.5 if name == "net" else polar.cl > -9
            row[f"clmax_{name}"] = polar.cl[trusted].max()
        rows.append(row)
    table = pd.DataFrame(rows)
    table.to_csv(family.result_file("wind_tunnel_family"), index=False, float_format="%.4f")
    return table


def check_wind_tunnel_0012():
    """Lift, drag and pressure of NACA 0012 against the measurements."""
    tunnel = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_lift_drag.csv")
    pressure = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_pressure.csv")
    airfoil = Airfoil("0012")
    lift = tunnel[(tunnel.source == "Abbott & von Doenhoff 1959") & tunnel.alpha_deg.between(-12, 12)]
    drag = tunnel[tunnel.source.str.contains("drag polar") & (tunnel.cl.abs() <= 1.1)]
    sweep = airfoil.sweep(RE_0012, np.arange(-14, 14.25, 0.25))
    cl_error = np.interp(lift.alpha_deg, sweep.alpha, sweep.cl) - lift.cl
    cd_error = np.interp(drag.cl, sweep.cl, sweep.cd) / drag.cd - 1
    facts = {"cl_mae_0012": cl_error.abs().mean(), "cd_mape_0012": 100 * cd_error.abs().mean()}
    for alpha in (0, 10, 15):
        points = pressure[pressure.alpha_deg == alpha]
        points = points[(points.x > 0.02) & (points.x < 0.98)]
        for name, angle in [("matched", airfoil.flow.matching_angle(airfoil.solve(alpha, RE_PRESSURE)["cl"])), ("ideal", alpha)]:
            x, cp = airfoil.flow.surface_pressure(angle)
            top = slice(0, len(x) // 2 + 1)
            facts[f"cp_mae_{alpha}_{name}"] = np.abs(np.interp(points.x, x[top][::-1], cp[top][::-1]) - points.cp).mean()
    return facts


def check_pressure_at_stall():
    """NACA 4412 right at maximum lift, where attached flow is no longer a good picture."""
    points = pd.read_csv(config.WIND_TUNNEL_DIR / "naca4412_pressure.csv")
    points = points[(points.surface == "upper") & (points.x > 0.02) & (points.x < 0.98)]
    x, cp = Airfoil("4412").pressure(points.alpha_deg.iloc[0], points.reynolds.iloc[0])
    top = slice(0, len(x) // 2 + 1)
    return {"cp_mae_4412_at_max_lift": np.abs(np.interp(points.x, x[top][::-1], cp[top][::-1]) - points.cp).mean()}


def check_stall(family=FOUR):
    """Refresh the stall table, and test the method on sections it has not been given."""
    table = measured_stalls(family)
    calibrate(table, family).to_csv(family.result_file("stall_calibration"), index=False, float_format="%.4f")
    load_calibration.cache_clear()
    check = leave_one_out(table, family)
    check.to_csv(family.result_file("stall_check"), index=False, float_format="%.4f")
    return check, table


def check_bend(table):
    """Lift of NACA 0012 between 8 degrees and the stall, against three wind-tunnel curves.

    As computed, and bent to the stall from different shares of the maximum lift (BEND_FROM in stall.py is one of
    them). The stall itself is estimated from the other 15 sections, so NACA 0012 does not help itself.
    """
    others, airfoil = calibrate(table[table.naca != "0012"]), Airfoil("0012")
    tunnel = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_lift_drag.csv")
    curves = [("Abbott & von Doenhoff 1959", RE_0012), ("Ladson 1988 (120 grit)", RE_0012), ("Gregory & O'Reilly 1970", RE_PRESSURE)]
    rows = []
    for share in [None, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]:
        row = {"bend_from": share or "as computed"}
        for source, reynolds in curves:
            section = RealSection(airfoil, reynolds, others, share or BEND_FROM)
            points = tunnel[(tunnel.source == source) & tunnel.alpha_deg.between(8, section.sides[0]["stall"])]
            lift = section.at(points.alpha_deg)["cl"] if share else airfoil.solve(points.alpha_deg, reynolds)["cl"]
            row[source] = np.abs(lift - points.cl).mean()
        rows.append({**row, "mean": np.mean([row[source] for source, _ in curves])})
    rows = pd.DataFrame(rows).set_index("bend_from")
    rows.to_csv(config.RESULTS_DIR / "stall_bend.csv", float_format="%.4f")
    return rows


# ---- Speed ---------------------------------------------------------------------------

def measure_speed():
    """Time per answer. XFoil's comes from the saved reference runs, the rest is measured now."""
    def best_of(job, repeats=5):
        times = []
        for _ in range(repeats):
            start = time.perf_counter()
            job()
            times.append(time.perf_counter() - start)
        return min(times)
    airfoil = Airfoil("2412")
    alphas = np.arange(-10, 20.5, 0.5)
    xfoil = pd.read_csv(CATALOGUE_FILE).drop_duplicates(["naca", "reynolds"])
    return {"xfoil_polar_s": xfoil.seconds.median(),
            "network_polar_s": best_of(lambda: airfoil.sweep(3e6, alphas)),
            "new_airfoil_s": best_of(lambda: Airfoil("4415").sweep(3e6, alphas)),
            "exact_flow_s": best_of(lambda: ExactFlow(0.02, 0.4, 0.12)),
            "pinn_flow_s": best_of(lambda: AirfoilFlow(0.02, 0.4, 0.12, n_per_side=200))}


# ---- Figures ---------------------------------------------------------------------------

def figure_method(shape=(0.05, 0.4, 0.18)):
    """The three planes: airfoil, near-circle, perfect circle, with the same grid drawn in each."""
    flow = AirfoilFlow(*shape)
    first = flow.theta[0]

    def planes(s, theta):
        """One curve of the grid in all three planes."""
        s, theta = np.broadcast_arrays(np.asarray(s, float), np.asarray(theta, float))
        log_r = np.interp(theta, flow.theta, flow.log_r)
        zeta = flow.center + np.exp(log_r + 1j * theta) / s
        u, v, _, _ = flow._network(s, theta, log_r)
        return flow.map.to_physical(zeta)[0], zeta, np.exp(log_r - np.log(s) - u + 1j * (theta - v))

    fig, axes = plt.subplots(1, 3, figsize=(14, 4.6))
    turn, out = np.linspace(first, first + 2 * np.pi, 400), np.linspace(1, 0.42, 60)
    for s in np.linspace(1, 0.42, 9)[1:]:
        for ax, curve in zip(axes, planes(np.full_like(turn, s), turn)):
            ax.plot(curve.real, curve.imag, color="#b5b5b5", linewidth=0.8)
    for theta in first + np.arange(24) * 2 * np.pi / 24:
        for ax, curve in zip(axes, planes(out, np.full_like(out, theta))):
            ax.plot(curve.real, curve.imag, color="#b5b5b5", linewidth=0.8)
    for ax, curve in zip(axes, planes(np.ones_like(turn), turn)):
        ax.fill(curve.real, curve.imag, color=INK, zorder=3)
    for where, colour in [(0.0, PREDICTION), (0.25, XFOIL), (0.5, "#008a17")]:      # follow three points across
        for ax, point in zip(axes, planes([1.0], [first + 2 * np.pi * where])):
            ax.plot(point.real, point.imag, "o", color=colour, markersize=10, markeredgecolor="white", zorder=4)
    titles = ["The airfoil", "After the Karman-Trefftz map: a bumpy circle", "After the PINN: a perfect circle"]
    for ax, title in zip(axes, titles):
        ax.set_aspect("equal", adjustable="datalim")
        ax.set_title(title, loc="center")
        ax.set_axis_off()
    fig.tight_layout()
    fig.savefig(config.FIGURES_DIR / "00_method.png")
    plt.close(fig)


def figure_flow(flow):
    """Surface pressure on three unseen airfoils, and the error over all of them."""
    fig, axes = plt.subplots(1, 4, figsize=(15, 3.6), width_ratios=[1, 1, 1, 1.1])
    order = flow[flow.alpha == 4].sort_values("cp_rms_error")
    picks = [("typical", order.iloc[len(order) // 2]), ("90th percentile", order.iloc[int(0.9 * len(order))]), ("worst of 100", order.iloc[-1])]
    for ax, (name, row) in zip(axes, picks):
        shape = (row.camber, row.camber_pos, row.thickness)
        x, cp = ExactFlow(*shape, n_per_side=100).surface_pressure(4)
        ax.plot(x, cp, color=XFOIL, linewidth=4, alpha=0.45, label="exact solution")
        x, cp = AirfoilFlow(*shape).surface_pressure(4)
        ax.plot(x, cp, color=PREDICTION, linewidth=1.3, label="flow PINN")
        ax.invert_yaxis()
        ax.set(xlabel="x / chord", title=f"{name} error: near {naca_label(*shape)[5:]}")
    axes[0].set_ylabel("pressure coefficient at 4 degrees")
    axes[0].legend()
    axes[3].hist(np.log10(flow.cl_error.clip(lower=1e-6)), bins=24, color=PREDICTION, edgecolor="white")
    axes[3].set_xticks([-5, -4, -3, -2], ["0.00001", "0.0001", "0.001", "0.01"])
    axes[3].set(xlabel="error in lift coefficient", ylabel="cases", title=f"{len(flow)} unseen cases")
    fig.tight_layout()
    fig.savefig(config.FIGURES_DIR / "02_pinn_vs_exact.png")
    plt.close(fig)


def figure_polars(test):
    """Predicted and XFoil polars for four test airfoils."""
    ids = ["thin", "typical", "cambered", "thick"]
    shapes = test.drop_duplicates("airfoil_id").set_index("airfoil_id")
    middle = (shapes.thickness - 0.13).abs() + (shapes.camber - 0.025).abs()
    chosen = [shapes.thickness.idxmin(), middle.idxmin(), shapes.camber.idxmax(), shapes.thickness.idxmax()]
    fig, axes = plt.subplots(2, 4, figsize=(15, 6.6))
    for column, (name, airfoil) in enumerate(zip(ids, chosen)):
        runs = test[test.airfoil_id == airfoil]
        levels = sorted(runs.reynolds.unique())
        for reynolds, alpha in [(levels[2], 0.45), (levels[6], 1.0)]:
            run = runs[runs.reynolds == reynolds]
            for ax, x, y in [(axes[0, column], "alpha", "cl"), (axes[1, column], "cl", "cd")]:
                xnet = run[x] if x == "alpha" else run[f"{x}_net"]
                ax.plot(run[x], run[y], "o", color=XFOIL, markersize=3, alpha=alpha, label=f"XFoil, Re = {reynolds / 1e6:.1f} M")
                ax.plot(xnet, run[f"{y}_net"], color=PREDICTION, alpha=alpha, label=f"network, Re = {reynolds / 1e6:.1f} M")
        s = shapes.loc[airfoil]
        axes[0, column].set(title=f"{name}: near {naca_label(s.camber, s.camber_pos, s.thickness)[5:]}", xlabel="angle of attack (deg)")
        axes[1, column].set(xlabel="lift coefficient", ylim=(0, 0.04))
        axes[0, column].legend(fontsize=8)
    axes[0, 0].set_ylabel("lift coefficient")
    axes[1, 0].set_ylabel("drag coefficient")
    fig.tight_layout()
    fig.savefig(config.FIGURES_DIR / "03_test_polars.png")
    plt.close(fig)


def figure_parity(test):
    """Every test point: network against XFoil."""
    fig, axes = plt.subplots(1, 3, figsize=(13, 4.2))
    colours = {"below stall": PREDICTION, "within 2 deg of stall": "#008a17", "past stall": "#9a9a9a"}
    for ax, key, title in zip(axes, ["cl", "cd", "cm"], ["Lift coefficient", "Drag coefficient", "Moment coefficient"]):
        for region in reversed(REGIONS):
            part = test[test.region == region]
            ax.plot(part[key], part[f"{key}_net"], ".", markersize=2, alpha=0.35, color=colours[region], rasterized=True)
            ax.plot([], [], "o", color=colours[region], label=region)
        ends = [test[key].min(), test[key].max()]
        ax.plot(ends, ends, color=INK, linewidth=0.8)
        ax.set(xlabel="XFoil", ylabel="network", title=title)
    axes[1].set(xscale="log", yscale="log")
    axes[0].legend()
    fig.tight_layout()
    fig.savefig(config.FIGURES_DIR / "04_parity.png")
    plt.close(fig)


def figure_0012():
    """NACA 0012 against the wind tunnel: lift, drag, pressure."""
    tunnel = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_lift_drag.csv")
    pressure = pd.read_csv(config.WIND_TUNNEL_DIR / "naca0012_pressure.csv")
    catalogue = pd.read_csv(CATALOGUE_FILE, dtype={"naca": str})
    xfoil = catalogue[(catalogue.naca == "0012") & (catalogue.reynolds == RE_0012)]
    xfoil_cp = pd.read_csv(CATALOGUE_CP_FILE)
    airfoil = Airfoil("0012")
    sweep = airfoil.sweep(RE_0012, np.arange(-10, 20.25, 0.25))
    ring = dict(marker="o", linestyle="none", markerfacecolor="white", markeredgecolor=INK, markersize=5)

    fig, axes = plt.subplots(1, 4, figsize=(16, 4.1))
    abbott = tunnel[tunnel.source == "Abbott & von Doenhoff 1959"]
    ladson = tunnel[tunnel.source.str.startswith("Ladson") & (tunnel.alpha_deg < 17.5)]
    axes[0].plot(xfoil.alpha, xfoil.cl, color=XFOIL, label="XFoil")
    axes[0].plot(sweep.alpha, sweep.cl, color=PREDICTION, label="this project")
    axes[0].plot(abbott.alpha_deg, abbott.cl, **ring, label="NACA (Abbott), smooth")
    axes[0].plot(ladson.alpha_deg, ladson.cl, "x", color=INK_SECONDARY, markersize=5, label="NASA (Ladson), tripped")
    axes[0].set(xlim=(-10, 20), ylim=(-1.2, 2.1), xlabel="angle of attack (deg)", title="Lift, Re = 6 million")
    axes[0].legend(fontsize=8)

    smooth = tunnel[tunnel.source.str.contains("drag polar")]
    axes[1].plot(xfoil.cl, xfoil.cd, color=XFOIL)
    axes[1].plot(sweep.cl, sweep.cd, color=PREDICTION)
    axes[1].plot(smooth.cl, smooth.cd, **ring)
    axes[1].plot(ladson.cl, ladson.cd, "x", color=INK_SECONDARY, markersize=5)
    axes[1].set(xlim=(-1.1, 1.6), ylim=(0, 0.025), xlabel="lift coefficient", title="Drag, Re = 6 million")

    for ax, alpha in zip(axes[2:], (0, 10)):
        x, cp = airfoil.pressure(alpha, RE_PRESSURE)
        xf, points = xfoil_cp[xfoil_cp.alpha == alpha], pressure[pressure.alpha_deg == alpha]
        ax.plot(xf.x, xf.cp, color=XFOIL)
        ax.plot(x, cp, color=PREDICTION)
        ax.plot(points.x, points.cp, **ring, label="Gregory & O'Reilly, top surface")
        ax.invert_yaxis()
        ax.set(xlabel="x / chord", title=f"Pressure at {alpha} degrees, Re = 2.9 million")
        ax.legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(config.FIGURES_DIR / "05_wind_tunnel_0012.png")
    plt.close(fig)


def figure_family(family, stall, name="06_wind_tunnel_family.png"):
    """The tested sections of a family: four key numbers, wind tunnel against prediction."""
    family = family.merge(stall[stall.reynolds == RE_FAMILY], on="naca", suffixes=("", "_stall"))
    fig, axes = plt.subplots(2, 2, figsize=(13, 7.6))
    axes = axes.ravel()
    x = np.arange(len(family))
    for ax, key, title in zip(axes, ["alpha0", "slope", "clmax"],
                              ["Zero-lift angle (deg)", "Lift slope (per degree)", "Maximum lift coefficient"]):
        ax.vlines(x, family[[f"{key}_tunnel", f"{key}_net", f"{key}_xfoil"]].min(axis=1),
                  family[[f"{key}_tunnel", f"{key}_net", f"{key}_xfoil"]].max(axis=1), color="#bbbbbb", linewidth=1)
        ax.plot(x, family[f"{key}_xfoil"], "s", color=XFOIL, markersize=5, label="XFoil")
        ax.plot(x, family[f"{key}_net"], "o", color=PREDICTION, markersize=6, label="this project")
        ax.plot(x, family[f"{key}_tunnel"], "o", markerfacecolor="white", markeredgecolor=INK, markersize=6, label="wind tunnel")
        ax.set_title(title)
    axes[1].set_ylim(0.08, 0.13)
    axes[2].plot(x, family.clmax_estimate, "D", color=SERIES[2], markersize=5, label="stall estimate")
    axes[3].plot(x, family.angle_computed, "o", color=PREDICTION, markersize=6)
    axes[3].plot(x, family.angle_estimate, "D", color=SERIES[2], markersize=5, label="stall estimate, made without this section")
    axes[3].plot(x, family.angle_tunnel, "o", markerfacecolor="white", markeredgecolor=INK, markersize=6)
    axes[3].set(title="Angle of maximum lift (deg)", ylim=(0, 21))
    for ax in axes:
        ax.set_xticks(x, family.naca, rotation=60)
        ax.grid(axis="x", visible=False)
    axes[0].legend(fontsize=9)
    axes[3].legend(fontsize=9, loc="lower right")
    fig.tight_layout()
    fig.savefig(config.FIGURES_DIR / name)
    plt.close(fig)


# ---- README tables -----------------------------------------------------------------------

def write_readme(tables):
    """Replace the text between <!-- name --> and <!-- /name --> in README.md."""
    path = config.ROOT / "README.md"
    if not path.exists():
        return
    text = path.read_text(encoding="utf-8")
    for name, content in tables.items():
        text = re.sub(rf"(<!-- {name} -->\n).*?(<!-- /{name} -->)", lambda m: m[1] + content + "\n" + m[2], text, flags=re.S)
    path.write_text(text, encoding="utf-8")


def markdown_table(header, rows):
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join([" --- "] + [" ---: "] * (len(header) - 1)) + "|"]
    return "\n".join(lines + ["| " + " | ".join(str(c) for c in row) + " |" for row in rows])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--xfoil", action="store_true", help="repeat the XFoil reference runs")
    parser.add_argument("--keep-times", action="store_true", help="keep the times measured last")
    args = parser.parse_args()
    config.FIGURES_DIR.mkdir(exist_ok=True)
    apply_style()
    if args.xfoil:
        run_xfoil_references()

    flow = check_flow()
    test, regions, stall, known_right = check_viscous()
    family = check_wind_tunnel_family()
    stall_check, measured = check_stall()
    bend = check_bend(measured)
    old = config.RESULTS_DIR / "summary.json"
    speed = {k: v for k, v in json.loads(old.read_text()).items() if k.endswith("_s")} if args.keep_times and old.exists() else measure_speed()
    models = pd.read_csv(config.RESULTS_DIR / "viscous_test_scores.csv", index_col=0)
    log = pd.read_csv(config.XFOIL_LOG_FILE)

    inside, beyond = regions.loc["up to 4424, all points"], regions.loc["beyond 4424, all points"]
    attached = regions.loc["up to 4424, below stall"]
    summary = {
        "flow_cl_mean_error": flow.cl_error.mean(), "flow_cl_max_error": flow.cl_error.max(),
        "flow_cp_rms_mean": flow.cp_rms_error.mean(), "flow_cp_rms_max": flow.cp_rms_error.max(),
        "test_airfoils": inside.airfoils, "test_cl_mae": inside.cl_mae, "test_cl_r2": inside.cl_r2,
        "test_cd_mape": inside["cd_mape_%"], "test_cd_r2": inside.cd_r2,
        "below_stall_cl_mae": attached.cl_mae, "below_stall_cd_mape": attached["cd_mape_%"],
        "beyond_airfoils": beyond.airfoils, "beyond_cl_mae": beyond.cl_mae, "beyond_cd_mape": beyond["cd_mape_%"],
        "test_clmax_mape": 100 * (stall.clmax_net / stall.clmax - 1).abs().mean(),
        "test_alpha_stall_mae": (stall.alpha_stall_net - stall.alpha_stall).abs().mean(),
        "known_share_right": known_right,
        "family_alpha0_mae": (family.alpha0_net - family.alpha0_tunnel).abs().mean(),
        "family_alpha0_mae_xfoil": (family.alpha0_xfoil - family.alpha0_tunnel).abs().mean(),
        "family_slope_mape": 100 * (family.slope_net / family.slope_tunnel - 1).abs().mean(),
        "family_slope_mape_xfoil": 100 * (family.slope_xfoil / family.slope_tunnel - 1).abs().mean(),
        "family_clmax_bias": 100 * (family.clmax_net / family.clmax_tunnel - 1).mean(),
        "family_clmax_mape": 100 * (family.clmax_net / family.clmax_tunnel - 1).abs().mean(),
        "family_clmax_mape_xfoil": 100 * (family.clmax_xfoil / family.clmax_tunnel - 1).abs().mean(),
        "family_cm_mae": (family.cm_net - family.cm_tunnel).abs().mean(),
        "family_cm_mae_xfoil": (family.cm_xfoil - family.cm_tunnel).abs().mean(),
        "stall_angle_mae": (stall_check.angle_estimate - stall_check.angle_tunnel).abs().mean(),
        "stall_angle_bias_computed": (stall_check.angle_computed - stall_check.angle_tunnel).mean(),
        "stall_clmax_mape": 100 * (stall_check.clmax_estimate / stall_check.clmax_tunnel - 1).abs().mean(),
        "stall_clmax_mape_computed": 100 * (stall_check.clmax_computed / stall_check.clmax_tunnel - 1).abs().mean(),
        "near_stall_cl_mae": bend.loc[BEND_FROM, "mean"], "near_stall_cl_mae_computed": bend.loc["as computed", "mean"],
        "xfoil_runs": len(log), "xfoil_points": int(log.points_converged.sum()),
        "xfoil_converged_share": log.points_converged.sum() / log.points_asked.sum(),
        **check_wind_tunnel_0012(), **check_pressure_at_stall(), **speed}
    summary = {k: float(f"{v:.5g}") for k, v in summary.items()}
    (config.RESULTS_DIR / "summary.json").write_text(json.dumps(summary, indent=2))

    plot_flow(Airfoil("2412"), 6, 3e6, config.FIGURES_DIR / "01_flow_2412.png")
    figure_method()
    figure_flow(flow)
    figure_polars(test)
    figure_parity(test)
    figure_0012()
    figure_family(family, stall_check)

    s = summary
    write_readme({
        "flow": markdown_table(
            ["", "Average error", "Worst error"],
            [["Ideal lift coefficient", f"{s['flow_cl_mean_error']:.4f}", f"{s['flow_cl_max_error']:.4f}"],
             ["Surface pressure coefficient (rms over the surface)", f"{s['flow_cp_rms_mean']:.4f}", f"{s['flow_cp_rms_max']:.4f}"]]),
        "models": markdown_table(
            ["Model", "Lift R²", "Lift error", "Drag R²", "Drag error", "Moment error"],
            [[name, f"{r.cl_r2:.4f}", f"{r.cl_mae:.4f}", *(["–"] * 3 if np.isnan(r.cd_r2) else
              [f"{r.cd_r2:.4f}", f"{r['cd_mape_%']:.1f}%", f"{r.cm_mae:.4f}"])] for name, r in models.iterrows()]),
        "regions": markdown_table(
            ["Test points", "Airfoils", "Points", "Lift error", "Worst lift error", "Drag error"],
            [[name, int(r.airfoils), int(r.points), f"{r.cl_mae:.4f}", f"{r.cl_max:.2f}", f"{r['cd_mape_%']:.1f}%"] for name, r in regions.iterrows()]),
        "family": markdown_table(
            ["Average over 15 sections", "This project", "XFoil itself"],
            [["Zero-lift angle, error", f"{s['family_alpha0_mae']:.2f}°", f"{s['family_alpha0_mae_xfoil']:.2f}°"],
             ["Lift slope, error", f"{s['family_slope_mape']:.1f}%", f"{s['family_slope_mape_xfoil']:.1f}%"],
             ["Moment coefficient, error", f"{s['family_cm_mae']:.3f}", f"{s['family_cm_mae_xfoil']:.3f}"],
             ["Maximum lift, error", f"{s['family_clmax_mape']:.0f}%", f"{s['family_clmax_mape_xfoil']:.0f}%"]]),
        "stall": markdown_table(
            ["Average over 16 sections", "Computed peak", "Stall estimate"],
            [["Angle of maximum lift, error", f"{s['stall_angle_bias_computed']:.1f}°", f"{s['stall_angle_mae']:.1f}°"],
             ["Maximum lift, error", f"{s['stall_clmax_mape_computed']:.0f}%", f"{s['stall_clmax_mape']:.0f}%"],
             ["NACA 0012, lift from 8° up to the stall, error", f"{s['near_stall_cl_mae_computed']:.3f}", f"{s['near_stall_cl_mae']:.3f}"]]),
        "speed": markdown_table(
            ["Job", "Time"],
            [["XFoil, one polar of 61 angles (median)", f"{s['xfoil_polar_s']:.2f} s"],
             ["Networks, the same polar", f"{1000 * s['network_polar_s']:.1f} ms"],
             ["Networks, first polar of a new airfoil", f"{1000 * s['new_airfoil_s']:.0f} ms"],
             ["Potential flow only: PINN", f"{1000 * s['pinn_flow_s']:.0f} ms"],
             ["Potential flow only: classical solution", f"{1000 * s['exact_flow_s']:.0f} ms"]]),
    })
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
