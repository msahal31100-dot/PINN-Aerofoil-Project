"""Run XFoil from Python.

XFoil is Mark Drela's free airfoil solver (panel method + boundary layer). It is
driven by typing commands, so we write those commands to its standard input and
read back the "polar" file it saves.

Finding XFoil: set the environment variable XFOIL_PATH to the program, e.g.
    Windows:  set XFOIL_PATH=C:\\tools\\xfoil\\xfoil.exe       (PowerShell: $env:XFOIL_PATH = "C:\\...")
    Linux:    export XFOIL_PATH=/usr/bin/xfoil
or put xfoil on your PATH.
"""
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd

from src import config
from src.families import FOUR
from src.naca import coordinates, write_dat

POLAR_COLUMNS = ["alpha", "cl", "cd", "cd_pressure", "cm", "xtr_top", "xtr_bottom"]


def find_xfoil():
    path = os.environ.get("XFOIL_PATH") or shutil.which("xfoil") or shutil.which("xfoil.exe")
    if not path:
        raise FileNotFoundError("XFoil not found. Set XFOIL_PATH (see the top of src/xfoil.py).")
    return path


def work_folder():
    """A temporary folder that disappears afterwards. Windows may still hold a file of a
    stopped XFoil for a moment, which is not worth an error."""
    return tempfile.TemporaryDirectory(ignore_cleanup_errors=True)


def run_commands(commands, folder, timeout=config.XFOIL_TIMEOUT_S):
    """Feed commands to XFoil. Returns True if it finished before the timeout."""
    try:
        subprocess.run([find_xfoil()], input="\n".join(commands) + "\n", text=True, cwd=folder,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=timeout)
        return True
    except subprocess.TimeoutExpired:
        return False


def read_polar(path):
    """Read a saved polar. XFoil writes only the points that converged."""
    if not Path(path).exists():
        return pd.DataFrame(columns=POLAR_COLUMNS)
    rows = []
    for line in Path(path).read_text().splitlines()[12:]:    # 12 header lines
        values = line.split()
        try:
            rows.append([float(v) for v in values[:7]])
        except ValueError:
            continue                                         # "*****" = garbled number
    table = pd.DataFrame(rows, columns=POLAR_COLUMNS)
    return table.drop_duplicates("alpha").sort_values("alpha", ignore_index=True)


def setup_commands():
    """Commands every run starts with: graphics off, load the shape, re-panel it."""
    return ["PLOP", "G F", "", "LOAD airfoil.dat", "PPAR", f"N {config.XFOIL_PANELS}", "", "",
            "PANE", "OPER"]


def viscous_polar(m, p, t, reynolds, alpha_min=config.ALPHA_MIN, alpha_max=config.ALPHA_MAX,
                  step=config.ALPHA_STEP, family=FOUR):
    """Lift, drag and moment against angle of attack for one airfoil at one Re.

    The sweep starts at 0 deg and walks outwards in each direction, because XFoil uses
    each solution as the first guess for the next. The two directions run separately,
    so if one gets stuck and is stopped by the timeout, the other is not lost. Points
    that do not converge are simply missing from the table.

    The blunt trailing edge is the real NACA shape, so the result matches typing
    "NACA 2412" into XFoil by hand.
    """
    sweeps, finished = [], True
    for start, stop, sign in ((0, alpha_max, 1), (-step, alpha_min, -1)):
        with work_folder() as folder:
            write_dat(Path(folder) / "airfoil.dat", coordinates(m, p, t, sharp_te=False, family=family), "AF")
            commands = setup_commands() + [
                f"VISC {reynolds:.0f}", f"MACH {config.MACH}", "VPAR", f"N {config.NCRIT}", "",
                "ITER 100", "PACC", "polar.txt", "", f"ASEQ {start} {stop} {sign * step}",
                "PACC", "", "QUIT"]
            finished &= run_commands(commands, folder)
            sweeps.append(read_polar(Path(folder) / "polar.txt"))
    return pd.concat(sweeps).sort_values("alpha", ignore_index=True), finished


def inviscid_solution(m, p, t, alphas, sharp_te=True, family=FOUR):
    """XFoil without a boundary layer: the independent reference for the flow PINN.

    Returns a table of lift and moment, and the surface pressure at each angle.
    """
    alphas = np.atleast_1d(alphas)
    with work_folder() as folder:
        write_dat(Path(folder) / "airfoil.dat",
                  coordinates(m, p, t, n_points=160, sharp_te=sharp_te, family=family), "AF")
        commands = setup_commands() + ["PACC", "polar.txt", ""]
        for i, alpha in enumerate(alphas):
            commands += [f"ALFA {alpha}", f"CPWR cp{i}.txt"]
        run_commands(commands + ["PACC", "", "QUIT"], folder)
        polar = read_polar(Path(folder) / "polar.txt")
        pressures = [read_cp(Path(folder) / f"cp{i}.txt") for i in range(len(alphas))]
    return polar, pressures


def viscous_pressure(m, p, t, reynolds, alphas):
    """Surface pressure at each angle with the boundary layer switched on."""
    with work_folder() as folder:
        write_dat(Path(folder) / "airfoil.dat", coordinates(m, p, t, sharp_te=False), "AF")
        commands = setup_commands() + [f"VISC {reynolds:.0f}", "ITER 200"]
        for i, alpha in enumerate(alphas):
            commands += [f"ASEQ 0 {alpha} 1" if alpha > 0 else f"ALFA {alpha}",
                         f"ALFA {alpha}", f"CPWR cp{i}.txt", "INIT"]
        run_commands(commands + ["", "QUIT"], folder)
        return [read_cp(Path(folder) / f"cp{i}.txt") for i in range(len(alphas))]


def read_cp(path):
    """Read a CPWR file: rows of (x, Cp), trailing edge -> top -> nose -> bottom.

    Some XFoil versions also write y in the middle column, so take first and last.
    """
    if not Path(path).exists():
        return None
    rows = [line.split() for line in Path(path).read_text().splitlines()]
    numeric = [row for row in rows if len(row) in (2, 3) and row[0][0] in "0123456789.-"]
    return np.array([[float(row[0]), float(row[-1])] for row in numeric])
