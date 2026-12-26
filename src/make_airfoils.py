"""Step 1: choose the airfoil set.

    python -m src.make_airfoils

Draws the airfoils with a maximin Latin hypercube, gives each one 8 Reynolds numbers, and
splits them into train / validation / test. There are two groups:

    core   200 airfoils, up to 6.5% camber and 25% thickness: what real wings use
    wide   about 140 more, spread over the rest, up to 9.5% camber and 41% thickness

Output: data/airfoil_params.csv, one row per airfoil.
"""
import numpy as np
import pandas as pd

from src import config
from src.naca import fold, naca_label
from src.sampling import maximin_latin_hypercube, scale_to_ranges

PARAM_NAMES = list(config.DESIGN_RANGES)      # ["camber", "camber_pos", "thickness"]


def draw(n, ranges, seed):
    """n airfoils spread evenly over the ranges, as rows of (m, p, t)."""
    unit = maximin_latin_hypercube(n, len(PARAM_NAMES), seed=seed)
    return scale_to_ranges(unit, [ranges[name] for name in PARAM_NAMES])


def inside_core(values):
    lows, highs = np.array([config.CORE_RANGES[name] for name in PARAM_NAMES]).T
    return ((values >= lows) & (values <= highs)).all(axis=1)


def sample_airfoils():
    """The airfoil table: id, group, (m, p, t), nearest catalogue name and split."""
    core = draw(config.N_CORE_AIRFOILS, config.CORE_RANGES, config.RANDOM_SEED)
    wide = draw(config.N_WIDE_AIRFOILS, config.DESIGN_RANGES, config.RANDOM_SEED + 10)
    wide = wide[~inside_core(wide) & (fold(*wide.T) <= config.DESIGN_MAX_FOLD)]
    values = np.vstack([core, wide])

    table = pd.DataFrame(values, columns=PARAM_NAMES)
    table.insert(0, "airfoil_id", [f"AF{i:03d}" for i in range(len(table))])
    table["nearest_naca"] = [naca_label(m, p, t) for m, p, t in values]
    table["group"] = ["core"] * len(core) + ["wide"] * len(wide)
    table["split"] = np.concatenate([split_by_airfoil(len(core)), split_by_airfoil(len(wide))])
    return table


def split_by_airfoil(n):
    """70 / 15 / 15 split. The split is by airfoil, never by data point.

    Neighbouring points of one polar are almost identical. If some of them were in
    the training set and others in the test set, the test would only measure how
    well the network fills small gaps, not how it does on an airfoil it never saw.
    """
    order = np.random.default_rng(config.RANDOM_SEED + 1).permutation(n)
    split = np.full(n, "train", dtype=object)
    n_val = n_test = round(0.15 * n)
    split[order[:n_test]] = "test"
    split[order[n_test:n_test + n_val]] = "validation"
    return split


def reynolds_numbers(airfoil_index):
    """8 Reynolds numbers for one airfoil: one random value per equal log-slice."""
    rng = np.random.default_rng([config.RANDOM_SEED, airfoil_index])
    low, high = np.log10(config.REYNOLDS_RANGE)
    n = config.N_REYNOLDS_PER_AIRFOIL
    return 10 ** (low + (high - low) * (np.arange(n) + rng.random(n)) / n)


def main():
    table = sample_airfoils()
    config.DATA_DIR.mkdir(exist_ok=True)
    table.to_csv(config.PARAMS_FILE, index=False, float_format="%.6f")
    print(f"Wrote {len(table)} airfoils to {config.PARAMS_FILE}")
    print(table.groupby(["group", "split"]).size().unstack().to_string())


if __name__ == "__main__":
    main()
