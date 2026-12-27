"""Step 2: run every airfoil through XFoil.

    python -m src.run_xfoil              all airfoils that have no results yet
    python -m src.run_xfoil --workers 4  the same, four XFoil processes at a time
    python -m src.run_xfoil --fresh      start again from nothing (about 2.5 hours on one core)
    python -m src.run_xfoil --limit 5    a 2-minute trial, saved as data/trial_*.csv
    python -m src.run_xfoil --family five    the 5-digit airfoils (about an hour on one core)

Results are saved as it goes, so an interrupted run continues where it stopped.
Points that do not converge are dropped and counted in the log, never filled in.

Outputs
    data/xfoil_polars.csv.gz   one row per converged point
    data/xfoil_run_log.csv     one row per run: shape, points asked for, converged, seconds
"""
import argparse
import time
from concurrent.futures import ThreadPoolExecutor

import pandas as pd

from src import config
from src.families import FAMILIES
from src.make_airfoils import PARAM_NAMES, family_argument, reynolds_numbers
from src.xfoil import viscous_polar

TRIAL_RUNS = 8        # if none of the first few gives a single point, something is wrong with XFoil itself
POINTS_PER_SWEEP = round((config.ALPHA_MAX - config.ALPHA_MIN) / config.ALPHA_STEP) + 1


def run_one(job, family):
    """One airfoil at one Reynolds number. Never raises: a failure becomes a log row."""
    row, reynolds = job
    start = time.perf_counter()
    polar, finished = viscous_polar(row.camber, row.camber_pos, row.thickness, reynolds, family=family)
    polar.insert(0, "airfoil_id", row.airfoil_id)
    polar.insert(1, "reynolds", round(reynolds))
    log = {"airfoil_id": row.airfoil_id, "camber": row.camber, "camber_pos": row.camber_pos, "thickness": row.thickness,
           "reynolds": round(reynolds), "points_asked": POINTS_PER_SWEEP, "points_converged": len(polar),
           "timed_out": not finished, "seconds": round(time.perf_counter() - start, 2)}
    return polar, log


def key(row, reynolds):
    """What makes a run the same run: the shape and the Reynolds number."""
    return (row.airfoil_id, *(round(getattr(row, name), 6) for name in PARAM_NAMES), round(reynolds))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--fresh", action="store_true", help="ignore and replace the saved results")
    parser.add_argument("--limit", type=int, default=None, help="only the first N airfoils, saved separately")
    family_argument(parser)
    args = parser.parse_args()
    family = FAMILIES[args.family]

    airfoils = pd.read_csv(family.params_file)
    if args.limit:                                       # a trial must not overwrite the real data
        polars_file, log_file = config.DATA_DIR / "trial_polars.csv", config.DATA_DIR / "trial_run_log.csv"
        airfoils = airfoils.head(args.limit)
    else:
        polars_file, log_file = family.polars_file, family.log_file
    jobs = [(row, re) for i, row in enumerate(airfoils.itertuples()) for re in reynolds_numbers(i)]

    polars, logs = [], []
    if log_file.exists() and not args.fresh and not args.limit:
        wanted = {key(*job) for job in jobs}
        old_log, old_polars = pd.read_csv(log_file), pd.read_csv(polars_file)
        old_log = old_log[[key(row, row.reynolds) in wanted for row in old_log.itertuples()]]
        done = {key(row, row.reynolds) for row in old_log.itertuples()}
        jobs = [job for job in jobs if key(*job) not in done]
        logs = old_log.to_dict("records")
        polars = [old_polars.merge(old_log[["airfoil_id", "reynolds"]], on=["airfoil_id", "reynolds"])]
        print(f"{len(done)} runs are already saved")

    def save():
        pd.concat(polars, ignore_index=True).to_csv(polars_file, index=False)
        pd.DataFrame(logs).to_csv(log_file, index=False)

    found = 0
    with ThreadPoolExecutor(args.workers) as pool:       # threads only wait for XFoil
        for n, (polar, log) in enumerate(pool.map(lambda job: run_one(job, family), jobs), start=1):
            polars.append(polar)
            logs.append(log)
            found += len(polar)
            if n == TRIAL_RUNS and not found:
                pool.shutdown(cancel_futures=True)
                raise SystemExit(f"{n} runs without a single answer, so this copy of XFoil does not work. Nothing was saved. "
                                 "On Ubuntu, see the README.")
            if n % 40 == 0 or n == len(jobs):
                save()
                print(f"{n}/{len(jobs)} runs", flush=True)

    logs = pd.DataFrame(logs)
    share = logs.points_converged.sum() / logs.points_asked.sum()
    print(f"{logs.points_converged.sum()} converged points, {share:.1%} of those asked for; "
          f"{logs.seconds.mean():.2f} s per run. Saved in {polars_file.name}")


if __name__ == "__main__":
    main()
