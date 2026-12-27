"""Step 1: choose the airfoil set.

    python -m src.make_airfoils                   NACA 4-digit
    python -m src.make_airfoils --family five     NACA 5-digit

Draws the airfoils with a maximin Latin hypercube, gives each one 8 Reynolds numbers, and
splits them into train / validation / test. There are two groups (numbers for 4 digits):

    core   200 airfoils, up to 6.5% camber and 25% thickness: what real wings use
    wide   about 140 more, spread over the rest, up to 9.5% camber and 41% thickness

Output: data/airfoil_params.csv, one row per airfoil. The 5-digit files start with five_digit_.
"""
import argparse

import numpy as np
import pandas as pd

from src import config
from src.families import FAMILIES, FOUR
from src.naca import naca_label
from src.sampling import maximin_latin_hypercube, scale_to_ranges

PARAM_NAMES = list(config.DESIGN_RANGES)      # ["camber", "camber_pos", "thickness"]


def family_argument(parser):
    """The option --family, which every step of the pipeline has."""
    parser.add_argument("--family", choices=FAMILIES, default="four", help="NACA 4-digit (default) or 5-digit airfoils")


def draw(n, ranges, seed):
    """n airfoils spread evenly over the ranges, as rows of (m, p, t)."""
    unit = maximin_latin_hypercube(n, len(PARAM_NAMES), seed=seed)
    return scale_to_ranges(unit, [ranges[name] for name in PARAM_NAMES])


def inside_core(values, family):
    lows, highs = np.array([family.core[name] for name in PARAM_NAMES]).T
    return ((values >= lows) & (values <= highs)).all(axis=1)


def sample_airfoils(family=FOUR):
    """The airfoil table: id, group, (m, p, t), nearest catalogue name and split."""
    core = draw(family.n_core, family.core, family.seed)
    wide = draw(family.n_wide, family.design, family.seed + 10)
    core, wide = (part[family.fold(*part.T) <= config.DESIGN_MAX_FOLD] for part in (core, wide))
    wide = wide[~inside_core(wide, family)]
    values = np.vstack([core, wide])

    table = pd.DataFrame(values, columns=PARAM_NAMES)
    table.insert(0, "airfoil_id", [f"{'AF' if family is FOUR else 'BF'}{i:03d}" for i in range(len(table))])
    table["nearest_naca"] = [naca_label(m, p, t, family) for m, p, t in values]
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
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    family_argument(parser)
    family = FAMILIES[parser.parse_args().family]
    table = sample_airfoils(family)
    config.DATA_DIR.mkdir(exist_ok=True)
    table.to_csv(family.params_file, index=False, float_format="%.6f")
    print(f"Wrote {len(table)} airfoils to {family.params_file}")
    print(table.groupby(["group", "split"]).size().unstack().to_string())


if __name__ == "__main__":
    main()
