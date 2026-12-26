"""Extra experiment: does the flow PINN help the viscous network, and how much?

    python -m src.learning_curve             about 30 min on one CPU core
    python -m src.learning_curve --resume    go on with an interrupted run

Trains the same network twice, with and without the PINN's ideal lift, on fewer and fewer
airfoils. Everything else is equal: number of training steps, validation and test airfoils.

Outputs: results/learning_curve.csv and figures/07_learning_curve.png
"""
import argparse

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

from src import config
from src.plotting import INK_SECONDARY, PREDICTION, apply_style
from src.train_viscous import load_dataset, predict, scores, train_network

SIZES = (10, 20, 40, 80, 160)       # training airfoils, and at the end all of them
SEEDS = (0, 1, 2)
STEPS = 5000
RESULTS_FILE = config.RESULTS_DIR / "learning_curve.csv"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--resume", action="store_true", help="keep the runs that are already in the results file")
    args = parser.parse_args()

    data = load_dataset()
    test = data[(data.split == "test") & data.found]
    train_ids = data[data.split == "train"].airfoil_id.unique()
    sizes = [*SIZES, len(train_ids)]
    rows = pd.read_csv(RESULTS_FILE).to_dict("records") if args.resume and RESULTS_FILE.exists() else []
    done = {(row["airfoils"], row["seed"], row["with_pinn"]) for row in rows}
    for size in sizes:
        for seed in SEEDS:
            chosen = np.random.default_rng(seed).choice(train_ids, size, replace=False)
            subset = data[(data.split != "train") | data.airfoil_id.isin(chosen)]
            batches = np.ceil((subset.split == "train").sum() / config.VISCOUS_BATCH)
            for with_pinn in (True, False):
                if (size, seed, with_pinn) in done:
                    continue
                epochs = int(STEPS / batches)
                model, _ = train_network(subset, with_pinn, epochs, seed, verbose=False, check_every=max(1, epochs // 150))
                score = scores(test, predict(model, test))
                rows.append({"airfoils": size, "seed": seed, "with_pinn": with_pinn,
                             "cl_mae": round(score["cl_mae"], 4), "cd_mape_%": round(score["cd_mape_%"], 2)})
                pd.DataFrame(rows).to_csv(RESULTS_FILE, index=False)
                print(f"{size:4d} airfoils, seed {seed}, {'with' if with_pinn else 'without'} PINN: "
                      f"lift error {rows[-1]['cl_mae']:.4f}, drag error {rows[-1]['cd_mape_%']:.2f}%", flush=True)
    table = pd.DataFrame(rows)

    apply_style()
    fig, ax = plt.subplots(figsize=(6.5, 4))
    for with_pinn, colour, name in [(True, PREDICTION, "with the PINN's ideal lift"), (False, INK_SECONDARY, "without")]:
        part = table[table.with_pinn == with_pinn].groupby("airfoils").cl_mae
        ax.fill_between(part.mean().index, part.min(), part.max(), color=colour, alpha=0.15, linewidth=0)
        ax.plot(part.mean().index, part.mean(), "o-", color=colour, label=name)
    ax.set(xscale="log", yscale="log", xlabel="airfoils used for training", ylabel="error in lift coefficient",
           title="Test error against the amount of data")
    ax.set_xticks(sizes, sizes)
    ax.set_yticks([0.01, 0.02, 0.05, 0.1], ["0.01", "0.02", "0.05", "0.1"])
    ax.minorticks_off()
    ax.legend()
    fig.tight_layout()
    fig.savefig(config.FIGURES_DIR / "07_learning_curve.png")


if __name__ == "__main__":
    main()
