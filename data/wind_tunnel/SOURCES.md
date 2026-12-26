# Where the wind-tunnel numbers come from

Nothing in this folder was produced by this project. All values are published measurements.

| File | What it is | Source |
|---|---|---|
| `naca_4digit_summary.csv` | 15 NACA 4-digit sections at Re = 9 million, smooth surface: zero-lift angle, lift slope, moment, maximum lift | Table 4.1-2 of Wolowicz & Yancey, *NASA TN D-6800* (1972), which summarises Abbott, von Doenhoff & Stivers, *Summary of Airfoil Data*, NACA Report 824 (1945) |
| `naca0012_lift_drag.csv` | NACA 0012 lift and drag at Re = 6 million (Gregory: 2.88 million) | Abbott & von Doenhoff, *Theory of Wing Sections* (1959); Ladson, NASA TM 4074 (1988); Gregory & O'Reilly, R&M 3726 (1970). As digitised by the [NASA Turbulence Modeling Resource](https://tmbwg.github.io/turbmodels/naca0012_val.html) |
| `naca0012_pressure.csv` | NACA 0012 upper-surface pressure at 0, 10 and 15 degrees, Re = 2.88 million | Gregory & O'Reilly, R&M 3726 (1970), same resource |
| `naca4412_pressure.csv` | NACA 4412 surface pressure at 13.87 degrees, Re = 1.52 million, close to stall | Coles & Wadcock, *AIAA Journal* 17(4), 1979, as published by the [NASA Turbulence Modeling Resource](https://tmbwg.github.io/turbmodels/naca4412sep_val.html) |

Notes

* The printed table gives the zero-lift angle of NACA 1408 as ".8" without a minus sign. A section with
  positive camber lifts at zero angle, so it is entered here as -0.8.
* "natural" transition means a smooth model. "tripped" means grit was glued near the nose to force a
  turbulent boundary layer, which raises drag. XFoil runs in this project use natural transition, so the
  Abbott data is the like-for-like comparison for drag.
* The Abbott and Gregory data were read off printed plots, so they carry a reading error of a few percent.
* The networks never see any of this. The stall estimate (`src/stall.py`) does: it is a table made from the first file and the
  Abbott points of the second, plus two stall angles at lower Reynolds numbers (Gregory & O'Reilly, Coles & Wadcock).
