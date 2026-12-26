"""Shared figure style, so every plot in the project looks consistent."""
import matplotlib.pyplot as plt
from matplotlib.colors import LinearSegmentedColormap

# Neutral colours: light chart surface, dark text, recessive grid and axes.
SURFACE = "#ffffff"
INK = "#000000"
INK_SECONDARY = "#5b5b5b"
GRID = "#dddddd"

# Series colours, always used in this order. The same two as on the web page:
# orange is this project's prediction, blue the thing it is compared with.
SERIES = ["#257de0", "#e8500a", "#008a17", "#6a4ce2"]
XFOIL, PREDICTION = SERIES[0], SERIES[1]

# Blue pulls (pressure below still air), white is still air, red pushes.
PRESSURE_COLOURS = LinearSegmentedColormap.from_list("pressure", ["#0b57c4", "#ffffff", "#d92b2b"])


def apply_style():
    """Call once at the top of any script or notebook that makes figures."""
    plt.rcParams.update({
        "figure.facecolor": SURFACE,
        "axes.facecolor": SURFACE,
        "savefig.facecolor": SURFACE,
        "figure.dpi": 110,
        "savefig.dpi": 150,
        "savefig.bbox": "tight",
        "font.family": "sans-serif",
        "font.size": 10,
        "text.color": INK,
        "axes.labelcolor": INK,
        "axes.titlesize": 11,
        "axes.titleweight": "bold",
        "axes.titlelocation": "left",
        "axes.edgecolor": INK_SECONDARY,
        "axes.linewidth": 0.8,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "axes.grid": True,
        "axes.axisbelow": True,
        "axes.prop_cycle": plt.cycler(color=SERIES),
        "grid.color": GRID,
        "grid.linewidth": 0.6,
        "xtick.color": INK_SECONDARY,
        "ytick.color": INK_SECONDARY,
        "lines.linewidth": 1.8,
        "legend.frameon": False,
    })
