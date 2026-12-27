"""Single source of truth for every setting in the project.

Change values here, not inside the scripts, so every run is reproducible and
there is one place to look for "what exactly was trained and simulated".
"""
from pathlib import Path

# ---- Paths ------------------------------------------------------------------
ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
PARAMS_FILE = DATA_DIR / "airfoil_params.csv"      # one row of (m, p, t) per airfoil
POLARS_FILE = DATA_DIR / "xfoil_polars.csv.gz"     # every converged XFoil point
XFOIL_LOG_FILE = DATA_DIR / "xfoil_run_log.csv"    # what converged and what did not
WIND_TUNNEL_DIR = DATA_DIR / "wind_tunnel"         # published NACA measurements
MODELS_DIR = ROOT / "models"
RESULTS_DIR = ROOT / "results"
FIGURES_DIR = ROOT / "figures"
WEB_DIR = ROOT / "docs"                            # the readable web page, packed for the website by build_page.py

# ---- Airfoil family (all values are fractions of chord) ---------------------
# What the web page offers: NACA 0006 to 9740.
UI_RANGES = {
    "camber":     (0.00, 0.09),   # m: max camber              (1st digit / 100)
    "camber_pos": (0.20, 0.70),   # p: position of max camber  (2nd digit / 10)
    "thickness":  (0.06, 0.40),   # t: max thickness           (last two digits / 100)
}
# What the networks are trained on: slightly wider, so that every airfoil the
# page offers is inside the training range and never right on its edge.
DESIGN_RANGES = {
    "camber":     (0.00, 0.095),
    "camber_pos": (0.18, 0.72),
    "thickness":  (0.055, 0.41),
}
# A thick section with its camber far forward folds: near the nose its lower surface turns more
# sharply than half the thickness allows. fold() in src/naca.py is 1 when that happens. Shapes that
# come close are left out: on the page above 0.60, so 9226 works and 9227 does not.
UI_MAX_FOLD, DESIGN_MAX_FOLD = 0.60, 0.65
# The part of it that real wings use. It gets most of the training airfoils.
CORE_RANGES = {
    "camber":     (0.00, 0.065),
    "camber_pos": (0.18, 0.62),
    "thickness":  (0.055, 0.25),
}
# The wind-tunnel data in data/wind_tunnel ends at NACA 4424. Everything beyond is
# calculated only, and marked as such on the page and by src/predict.py.
LAST_TESTED = "4424"
TESTED_THICKNESS = (0.06, 0.24)
TESTED_FIVE, TESTED_FIVE_THICKNESS = "230", (0.12, 0.24)       # of the 5-digit sections: NACA 23012 to 23024

# The second family, NACA 5-digit. 23012 has its highest camber, 1.8%, at 15% of the chord. On the page the
# first digit goes from 1 to 4, the second from 2 to 5 (10 to 25% of the chord), the third is always 0.
FIVE_DIGITS = {"camber": (1, 4), "position": (2, 5)}
FIVE_UI_RANGES = {"camber": (0.0, 0.0453), "camber_pos": (0.10, 0.25), "thickness": (0.06, 0.30)}
FIVE_DESIGN_RANGES = {"camber": (0.0, 0.047), "camber_pos": (0.095, 0.255), "thickness": (0.055, 0.31)}
FIVE_CORE_RANGES = {"camber": (0.0, 0.040), "camber_pos": (0.095, 0.255), "thickness": (0.055, 0.25)}
N_FIVE_CORE_AIRFOILS, N_FIVE_WIDE_AIRFOILS = 150, 200      # before the folding ones are dropped

N_CORE_AIRFOILS = 200
N_WIDE_AIRFOILS = 200           # spread over DESIGN_RANGES; those inside the core are dropped
RANDOM_SEED = 42
N_POINTS_PER_SURFACE = 100      # points written per surface; XFoil re-panels them

# ---- XFoil runs --------------------------------------------------------------
REYNOLDS_RANGE = (1.5e5, 1.2e7)   # trained range, sampled evenly in log(Re)
UI_REYNOLDS_RANGE = (2e5, 1e7)    # offered on the page
N_REYNOLDS_PER_AIRFOIL = 8        # one random value in each of 8 equal log-slices
MACH = 0.0                        # incompressible
NCRIT = 9                         # XFoil's standard "average wind tunnel" turbulence
ALPHA_MIN, ALPHA_MAX, ALPHA_STEP = -10.0, 20.0, 0.5   # degrees
XFOIL_PANELS = 200
XFOIL_TIMEOUT_S = 15              # a normal sweep takes 1 to 3 s

# ---- Flow PINN (no data, physics only) ----------------------------------------
PINN_WIDTH, PINN_DEPTH = 32, 4      # 3,618 weights: small enough for Levenberg-Marquardt
PINN_N_SHAPES = 4096                # random airfoils the physics is enforced on, half of them from the core
PINN_ADAM_STEPS = 4000
PINN_ADAM_BATCH = 4096              # new random points every step
PINN_ADAM_LR = (3e-3, 1e-4)         # start and end learning rate
PINN_LM_STEPS = 120                 # Levenberg-Marquardt iterations
PINN_LM_POINTS = (12000, 40000)     # points in the first and the last one. Late in training a small batch gets memorised
PINN_LM_REDRAW = 5                  # new random points every 5 iterations

# ---- Viscous network (trained on XFoil) ----------------------------------------
VISCOUS_WIDTH, VISCOUS_DEPTH = 64, 4
VISCOUS_BATCH = 2048
VISCOUS_EPOCHS = 1000
VISCOUS_LR = (3e-3, 2e-5)
