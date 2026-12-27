"""The two families of NACA airfoils this project knows, and the few things in which they differ.

A section is described by the same three numbers in both, all as fractions of chord:

    m   maximum camber
    p   chordwise position of the maximum camber
    t   maximum thickness

The thickness distribution is the same too. Only the shape of the camber line differs:

    FOUR   NACA 4-digit, e.g. 2412. Two parabolas that meet at p.
    FIVE   NACA 5-digit, e.g. 23012. A cubic near the nose, then a straight line to the tail, which puts
           the camber far forward (p = 10 to 25%). Jacobs and Pinkerton, NACA Report 537 (1935).

Each family has its own airfoils, XFoil runs and pair of networks. The code is the same for both: most
functions take `family=FOUR` as their last argument.
"""
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from src import config


@dataclass(frozen=True, eq=False)
class Family:
    key: str            # what follows --family on the command line
    title: str
    prefix: str         # in front of the names of its files
    camber_line: object   # (x, m, p) -> height, slope, and how fast the slope changes
    nose_bend: object     # (m, p) -> curvature of the camber line at the nose
    ui: dict            # ranges offered on the page: camber, camber_pos, thickness
    design: dict        # ranges the networks are trained on, slightly wider
    core: dict          # the part that real wings use
    n_core: int
    n_wide: int
    scales: tuple       # bring m, m (p - middle) and t to about -1 to 1, see shape_inputs() in flow_pinn.py
    middle: float
    seed: int

    def end_slopes(self, m, p):
        """Slope of the camber line at the nose and at the tail."""
        zero, one = np.zeros_like(np.asarray(m, dtype=float) + p), np.ones_like(np.asarray(m, dtype=float) + p)
        return self.camber_line(zero, m, p)[1], self.camber_line(one, m, p)[1]

    def fold(self, m, p, t):
        """How close the lower surface is to folding, 1 = it does.

        The lower surface runs t/2 below the camber line, on the inside of the bend near the nose. It creases
        where t/2 reaches the radius of that bend.
        """
        return 0.5 * t * self.nose_bend(m, p)

    # ---- its files
    @property
    def params_file(self) -> Path: return config.DATA_DIR / f"{self.prefix}airfoil_params.csv"
    @property
    def polars_file(self) -> Path: return config.DATA_DIR / f"{self.prefix}xfoil_polars.csv.gz"
    @property
    def log_file(self) -> Path: return config.DATA_DIR / f"{self.prefix}xfoil_run_log.csv"
    @property
    def tunnel_file(self) -> Path: return config.WIND_TUNNEL_DIR / f"naca_{self.key.replace('four', '4').replace('five', '5')}digit_summary.csv"
    def model_file(self, name) -> Path: return config.MODELS_DIR / f"{self.prefix}{name}.pt"
    def result_file(self, name) -> Path: return config.RESULTS_DIR / f"{self.prefix}{name}.csv"


# ---- NACA 4-digit ---------------------------------------------------------------------------

def four_digit_line(x, m, p):
    """Two parabolas that meet at x = p, where the camber reaches its maximum m."""
    scale = np.where(x < p, m / p**2, m / (1 - p) ** 2)
    height = np.where(x < p, scale * (2 * p * x - x**2), scale * (1 - 2 * p + 2 * p * x - x**2))
    return height, 2 * scale * (p - x), -2 * scale


# ---- NACA 5-digit ---------------------------------------------------------------------------

def cubic_end(p):
    """Where the cubic turns into the straight line, for a camber line that is highest at p.

    NACA picked this point r so that the curvature fades to zero there. Setting the slope to zero at p gives
    p = r (1 - sqrt(r / 3)), which is solved here by Newton's method. For p = 0.15 it is 0.2025.
    """
    r = 1.35 * np.asarray(p, dtype=float)
    for _ in range(8):
        root = np.sqrt(r / 3)
        r = r - (r * (1 - root) - p) / (1 - 1.5 * root)
    return r


def cubic_scale(m, p):
    """The factor k1 / 6 in front of the camber line, so that its highest point is m."""
    r = cubic_end(p)
    return m / (p**3 - 3 * r * p**2 + r**2 * (3 - r) * p), r


def five_digit_line(x, m, p):
    """A cubic up to x = r, then a straight line down to the tail."""
    k, r = cubic_scale(m, p)
    front = x < r
    height = np.where(front, k * (x**3 - 3 * r * x**2 + r**2 * (3 - r) * x), k * r**3 * (1 - x))
    slope = np.where(front, k * (3 * x**2 - 6 * r * x + r**2 * (3 - r)), -k * r**3)
    return height, slope, np.where(front, 6 * k * (x - r), 0.0)


def camber_for_design_lift(cl, p):
    """Maximum camber of the 5-digit line whose ideal lift coefficient is cl (0.3 for NACA 230xx).

    The first digit times 0.15 is the design lift: the lift at which the flow meets the nose head-on in
    thin-airfoil theory. That fixes k1, and k1 fixes the camber.
    """
    r = cubic_end(p)
    n = ((3 * r - 7 * r**2 + 8 * r**3 - 4 * r**4) / np.sqrt(r * (1 - r))
         - 1.5 * (1 - 2 * r) * (np.pi / 2 - np.arcsin(1 - 2 * r)))
    return cl / n * (p**3 - 3 * r * p**2 + r**2 * (3 - r) * p)


FOUR = Family(
    key="four", title="NACA 4-digit", prefix="", camber_line=four_digit_line, nose_bend=lambda m, p: 2 * m / p**2,
    ui=config.UI_RANGES, design=config.DESIGN_RANGES, core=config.CORE_RANGES,
    n_core=config.N_CORE_AIRFOILS, n_wide=config.N_WIDE_AIRFOILS,
    scales=(0.095, 0.0304, 0.2325, 0.1775), middle=0.4, seed=config.RANDOM_SEED)

FIVE = Family(
    key="five", title="NACA 5-digit", prefix="five_digit_", camber_line=five_digit_line,
    nose_bend=lambda m, p: 6 * cubic_scale(m, p)[0] * cubic_scale(m, p)[1],
    ui=config.FIVE_UI_RANGES, design=config.FIVE_DESIGN_RANGES, core=config.FIVE_CORE_RANGES,
    n_core=config.N_FIVE_CORE_AIRFOILS, n_wide=config.N_FIVE_WIDE_AIRFOILS,
    scales=(0.047, 0.0038, 0.1825, 0.1275), middle=0.175, seed=config.RANDOM_SEED + 100)

FAMILIES = {family.key: family for family in (FOUR, FIVE)}
