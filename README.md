# NACA airfoil lab

A physics-informed neural network (PINN) that knows the 2D flow around whole families of airfoils, the NACA
4-digit sections from 0006 to 9740 and the 5-digit ones like 23012, and a web page to use it with, laid out like XFLR5: type a
number like 2412, compare it with others, see polars, pressure and flow follow the sliders, and fly it.

![The web page](figures/08_web_page.png)

**Try it:** [msahal31100-dot.github.io/portfolio/airfoil-lab](https://msahal31100-dot.github.io/portfolio/airfoil-lab/), or
download this repository and open `docs/index.html`. Nothing to install. It opens blank: type a number and the curves appear.

- **Polars** compares up to six foils: lift, drag, lift/drag and moment. The line above the graphs has the numbers people look for
  first: best lift/drag, lowest drag, stall and zero lift. Drag along a graph to change the angle of attack.
- **Speed, chord and altitude** can take the place of the Reynolds number. The page then says what a metre of wing lifts in kilograms.
- **Flow** shows the air around the foil, the surface pressure, and where the air breaks away near the stall.
- **Find** goes the other way, from weight and speed to the sections that need the least drag, with a map of all of them.
- **Wing** puts the foil on a whole aircraft: stall speed, best glide, power, and where along the span the stall begins.
- **Simulate** flies that aircraft through a stall, an engine failure, a gust or a scenario you make up, or rocks the section in a wind tunnel.
  Scenarios can be saved, and shared as a link.
- **Accuracy** says how close all this is to a wind tunnel, and where it is not.
- **Export** saves a one-page PDF datasheet, the outline and the polar for XFLR5, points for CAD, tables, and the picture.
- **?** is a tour of about a minute. It also greets everyone who opens the page for the first time.

![A Cessna 172 in the stall](figures/10_simulation.png)

## What is inside

| Part | What it does | Learns from |
| --- | --- | --- |
| **Flow PINN** (3,618 weights) | Ideal flow around any NACA 4-digit airfoil at any angle: velocity, pressure, lift | Physics only. No simulation data at all |
| **Viscous network** | Adds friction: real lift, drag, moment, transition and stall, from Re = 0.2 to 10 million | XFoil runs of 341 airfoils at 8 Reynolds numbers each |
| **The same pair again** | For NACA 5-digit airfoils, whose camber line is another curve | Physics, and XFoil runs of 182 airfoils |
| **Validation** | Exact potential flow, XFoil on airfoils kept out of training, and NACA and NASA wind-tunnel data | Published measurements. The networks never saw them |
| **Web page** (`docs/`) | Runs both networks in the browser, with no server behind it | |

![Flow around NACA 2412](figures/01_flow_2412.png)

## Beyond NACA 4424

The wind-tunnel data in this project ends at NACA 4424, and of the 5-digit sections it covers 23012 to 23024. Other numbers work too, up to 9740 and 45030, but nothing here has checked them
against a measurement. So they always carry a warning, **calculated / extrapolated numbers, not actual test data**: on the page,
in the polars, tables and pictures it exports, and from `python -m src.predict 7430`. Their curves are dashed, and the sliders are amber from the
point where the data ends.

Both networks were trained out to these shapes, so the networks do not extrapolate. The table under
[Viscous network against XFoil](#viscous-network-against-xfoil) shows how closely they follow XFoil there. What nobody can tell from this data is how far XFoil
itself is off on such thick or strongly curved sections.

## Results

The tables below are filled in by `python -m src.validate`. None of their numbers is typed by hand.

### Flow PINN against the exact solution

On 100 random airfoils it never saw, at 0, 4 and 8 degrees:
<!-- flow -->
|  | Average error | Worst error |
| --- | ---: | ---: |
| Ideal lift coefficient | 0.0016 | 0.0070 |
| Surface pressure coefficient (rms over the surface) | 0.0041 | 0.0173 |
<!-- /flow -->

![PINN against the exact solution](figures/02_pinn_vs_exact.png)

### Viscous network against XFoil

The airfoils are split 70 / 15 / 15 into training, validation and test. The split is by airfoil, not by data
point, so the 51 test airfoils are completely new to the network.

<!-- models -->
| Model | Lift R² | Lift error | Drag R² | Drag error | Moment error |
| --- | ---: | ---: | ---: | ---: | ---: |
| PINN + viscous network | 0.9989 | 0.0080 | 0.9830 | 1.7% | 0.0012 |
| Same network without the PINN | 0.9983 | 0.0087 | 0.9780 | 1.8% | 0.0013 |
| Gaussian process, 2500 points | 0.9952 | 0.0236 | 0.9337 | 4.9% | 0.0037 |
| Flow PINN alone (no friction) | 0.1068 | 0.4947 | – | – | – |
| Thin-airfoil theory | 0.6392 | 0.2858 | – | – | – |
<!-- /models -->

Starting from the PINN's lift helps the viscous network a little, and only with enough training airfoils
([experiment](HOW_IT_WORKS.md#11-questions-worth-being-ready-for)). What the PINN mainly adds is the flow and the pressure.

The same network, split at NACA 4424 and by distance from stall, where XFoil itself becomes unsure:

<!-- regions -->
| Test points | Airfoils | Points | Lift error | Worst lift error | Drag error |
| --- | ---: | ---: | ---: | ---: | ---: |
| up to 4424, all points | 18 | 7865 | 0.0047 | 0.55 | 1.3% |
| up to 4424, below stall | 18 | 6807 | 0.0036 | 0.21 | 1.1% |
| up to 4424, within 2 deg of stall | 18 | 903 | 0.0076 | 0.27 | 2.4% |
| up to 4424, past stall | 16 | 155 | 0.0364 | 0.55 | 5.4% |
| beyond 4424, all points | 33 | 14407 | 0.0098 | 1.00 | 1.9% |
| beyond 4424, below stall | 33 | 12498 | 0.0084 | 1.00 | 1.8% |
| beyond 4424, within 2 deg of stall | 33 | 1539 | 0.0122 | 0.65 | 2.0% |
| beyond 4424, past stall | 27 | 370 | 0.0478 | 0.87 | 4.6% |
<!-- /regions -->

The few points that are far off come mostly from XFoil runs below Re = 200,000, where XFoil jumps to a different solution near
stall. The page starts at 200,000.

![Test polars](figures/03_test_polars.png)

### Against the wind tunnel

NACA published measurements for 15 sections of this family. At Re = 9 million:

<!-- family -->
| Average over 15 sections | This project | XFoil itself |
| --- | ---: | ---: |
| Zero-lift angle, error | 0.24° | 0.24° |
| Lift slope, error | 8.8% | 8.8% |
| Moment coefficient, error | 0.006 | 0.006 |
| Maximum lift, error | 29% | 27% |
<!-- /family -->

What is left is XFoil's own error, which the network inherits. The big one is stall: the computed lift peaks too high and
several degrees too late. So the page does not take stall from that peak. [`src/stall.py`](src/stall.py) reads it from the
measurements instead, by thickness, and bends the lift curve so that it ends there. Here every section is estimated from the
other 15, so none of them helps itself:

<!-- stall -->
| Average over 16 sections | Computed peak | Stall estimate |
| --- | ---: | ---: |
| Angle of maximum lift, error | 4.7° | 1.0° |
| Maximum lift, error | 28% | 5% |
| NACA 0012, lift from 8° up to the stall, error | 0.045 | 0.024 |
<!-- /stall -->

![15 NACA sections](figures/06_wind_tunnel_family.png)

Surface pressure is where the flow PINN shows its worth. Compare the line with the circles in the two plots on the right:

![NACA 0012](figures/05_wind_tunnel_0012.png)

Sources are in [`data/wind_tunnel/SOURCES.md`](data/wind_tunnel/SOURCES.md).

### NACA 5-digit

The second pair of networks, checked in the same way (`python -m src.validate_five`):

<!-- five -->
| NACA 5-digit | Error | XFoil itself |
| --- | ---: | ---: |
| Ideal lift against the exact solution, 100 airfoils | 0.0010 | – |
| Lift coefficient against XFoil, 27 airfoils kept out of training | 0.0064 | – |
| Drag against XFoil, the same airfoils | 1.7% | – |
| Zero-lift angle against the wind tunnel, 23012 to 23024 | 0.17° | 0.18° |
| Lift slope against the wind tunnel | 9.9% | 9.8% |
| Maximum lift as computed, against the wind tunnel | 15% | 16% |
| Maximum lift from the stall estimate, each section from the other four | 2% | – |
| Stall angle from the estimate | 0.9° | – |
<!-- /five -->

![NACA 23012 to 23024](figures/09_five_digit.png)

### The wing and the simulation

From `python -m src.check_flight`. Three Cessnas have a NACA 2412 wing and a handbook with a stall speed (flaps up, full weight):

<!-- flight -->
| | This page | Compared with |
| --- | ---: | ---: |
| Stall speed, Cessna 152 | 46.0 knots | 48 knots, handbook |
| Stall speed, Cessna 172 | 54.2 knots | 53 knots, handbook |
| Stall speed, Cessna 182 | 59.5 knots | 54 knots, handbook |
| Gust of 7.62 m/s at 45 m/s, load factor | 1.94 | 1.97, certification formula |
| Gust of 7.62 m/s at 55 m/s, load factor | 2.16 | 2.19, certification formula |
| Gust of 7.62 m/s at 65 m/s, load factor | 2.36 | 2.41, certification formula |
| Slow swing of height and speed at 55 m/s | 24.7 s | 24.9 s, Lanchester's formula |
| Glide with the engine off at 40 m/s | 12.9 to 1 | 12.8 to 1, from the drag in level flight |
<!-- /flight -->

### Speed

<!-- speed -->
| Job | Time |
| --- | ---: |
| XFoil, one polar of 61 angles (median) | 2.35 s |
| Networks, the same polar | 0.8 ms |
| Networks, first polar of a new airfoil | 4 ms |
| Potential flow only: PINN | 3 ms |
| Potential flow only: classical solution | 8 ms |
<!-- /speed -->

## How it works, in short

1. **Unwrap the airfoil.** The Karman-Trefftz map (the Joukowski map for a real trailing edge) turns any NACA
   airfoil into a slightly bumpy circle. The pressure spike at the nose is handled by the map, so the network
   only has to learn something small and smooth.
2. **Train on physics.** The network gives the potential and the stream function of the flow. Velocity from a
   potential has no rotation. Velocity from a stream function conserves mass. The loss is the mismatch between
   the two. When it is zero, the flow does both, which is potential flow.
3. **Any angle for free.** Potential flow around a cylinder is a textbook formula, so every angle of attack
   follows without more training. The Kutta condition at the trailing edge sets the lift.
4. **Add friction.** A second network learns what the boundary layer changes. It starts from the PINN's ideal
   lift and only learns the loss.

[HOW_IT_WORKS.md](HOW_IT_WORKS.md) has the equations, the reasons behind each choice, and what did not work.

## What it cannot do

- **Stall is an estimate.** The computed lift peaks 16 to 38% too high, like XFoil's, so the page corrects it with wind-tunnel data. Those
  tests were done at Re = 6 and 9 million on sections 6 to 24% thick. The estimate is less sure below 1 million and a guess for thicker sections.
  Past the stall the numbers follow a flat plate and are only a rough guide.
- **Low speed only.** No compressibility, so stay below about Mach 0.3.
- **Wings are straight.** No sweep, flaps, fuselage or propeller wash. The aircraft climbs, dives and pitches, but it never rolls or spins, and a real stall is rougher.
- **Smooth surfaces.** XFoil was run with natural transition (Ncrit = 9). Dirt, rivets and rain add drag.
- **Inside the trained range only:** camber 0 to 9%, camber position 20 to 70%, thickness 6 to 40%,
  Re 0.2 to 10 million, -8 to 18 degrees. With five digits: 1 to 4, 2 to 5, then a 0, thickness 6 to 30%. Thick sections with much camber far forward are left out, 9227 for example: their lower
  surface almost folds near the nose.

## Run it

Python 3.10 or newer. All commands run from this folder.

```bat
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python -m pytest
python -m src.predict 2412 --alpha 4 --re 3e6
python -m src.predict 4415 --alpha 8 --re 1e6 --plot flow.png
python -m src.predict 7430
```

On macOS or Linux, activate with `source .venv/bin/activate`.

### Train it again

The trained networks are in `models/`, so this is only needed after changing something.

| Step | Command | Time on 2 CPU cores |
| --- | --- | --- |
| 1. Choose the airfoils | `python -m src.make_airfoils` | seconds |
| 2. Run XFoil (needs [XFoil](https://web.mit.edu/drela/Public/web/xfoil/)) | `python -m src.run_xfoil --workers 2` | 1 h 15 min |
| 3. Train the flow PINN | `python -m src.train_flow` | 40 min (one core) |
| 4. Train the viscous network | `python -m src.train_viscous --baselines` | 15 min |
| 5. Check it | `python -m src.validate` | 1 min |
| 6. Update the web page | `python -m src.export_web` | seconds |
| 7. Check the wing and the flight (needs [Node.js](https://nodejs.org)), then step 6 again | `python -m src.check_flight` | seconds |
| 8. Pack the page for the website (needs Node.js) | `python -m src.build_page` | seconds |

Steps 1 to 4 train the 4-digit networks. Add `--family five` for the other pair, and check it with `python -m src.validate_five` in step 5.

Step 2 only runs what is not saved in `data/` yet, so after changing the airfoils it fills in the new ones (`--fresh` starts from
nothing). To try a step without touching the trained networks, add `--limit 5` to step 2 or `--quick` to step 3 or 4. No XFoil
on your machine? Skip steps 1 and 2: its results are saved in `data/`. For XFoil on Windows, unzip it anywhere and
tell the scripts where it is: `set XFOIL_PATH=C:\tools\xfoil\xfoil.exe` (in PowerShell:
`$env:XFOIL_PATH = "C:\tools\xfoil\xfoil.exe"`). A free GPU version of steps 3 to 6 is in
[`notebooks/train_on_colab.ipynb`](notebooks/train_on_colab.ipynb).

XFoil from `apt install xfoil` on Ubuntu 24.04 crashes on every run with friction, because it was built to stop at any floating-point
exception. This switches that off:

```bash
echo 'void _gfortran_set_fpe(int x) { (void)x; }' | gcc -shared -fPIC -o nofpe.so -xc -
export LD_PRELOAD=$PWD/nofpe.so
```

### Put the page online

The page lives in the public portfolio repository, so this one can be private. After a change in `docs/`, step 8 packs the
page into one file without comments or readable code, straight into a copy of the portfolio next to this folder:

```bash
python -m src.build_page ../portfolio/airfoil-lab/index.html
```

Commit and push the portfolio, and a minute later the new page is live.

## Where to change things

| I want to change ... | Edit |
| --- | --- |
| airfoil range, Reynolds range, network size, training length | `src/config.py` |
| the physics loss | `physics_residuals()` in `src/flow_pinn.py` |
| what the viscous network sees | `ViscousNet.inputs()` in `src/viscous_net.py`, and `viscous()` in `docs/engine.js` |
| the stall estimate | `src/stall.py`, and `stall()` in `docs/engine.js` |
| where the warning starts | `LAST_TESTED` and `TESTED_THICKNESS` in `src/config.py`, then step 6 |
| Reynolds steps, examples, wording on the page | the settings at the top of `docs/app.js` |
| the ready-made aircraft and scenarios | `docs/scenarios.js` |
| how the wing and the flight are worked out | `docs/wing.js` and `docs/flight.js`, then step 7 |
| what can happen in a scenario, and the graphs to choose from | `KINDS` and `CHANNELS` in `docs/simulate.js` |
| colours and layout | the variables at the top of `docs/style.css` |
| graphs, flow picture, export formats | `docs/graph.js`, `docs/flowview.js`, `docs/files.js` |
| the PDF datasheet | `docs/datasheet.js` |
| my contact details | the contact card in `docs/index.html` |
| what makes a family of airfoils | `src/families.py`, and `makeShape()` in `docs/engine.js` |
| the greeting and the tour | `GREETING` and `STEPS` at the top of `docs/tour.js` |

After training again, run steps 5 to 8, then `python -m pytest`. One test runs the page's JavaScript next to the
Python code and fails if they disagree.

## Folders

```
src/         geometry, conformal map, both networks, training, XFoil runs, stall, validation
models/      trained weights
data/        the airfoil set, XFoil results, wind-tunnel measurements
results/     accuracy tables, written by the scripts
figures/     figures used in this README
docs/        the web page, readable. Step 8 makes the published one from it
tests/       python -m pytest
notebooks/   training on Google Colab
```

## References

- T. Theodorsen, *Theory of Wing Sections of Arbitrary Shape*, NACA Report 411, 1931
- E. N. Jacobs, R. M. Pinkerton, *Tests in the Variable-Density Wind Tunnel of Related Airfoils Having the Maximum Camber Unusually Far Forward*, NACA Report 537, 1935, for the 5-digit family
- I. H. Abbott, A. E. von Doenhoff, L. S. Stivers, *Summary of Airfoil Data*, NACA Report 824, 1945
- L. Prandtl, *Tragflügeltheorie*, 1918, for the lifting line, and F. W. Lanchester, *Aerodonetics*, 1908, for the phugoid
- K. G. Pratt, *A Revised Formula for the Calculation of Gust Loads*, NACA TN 2964, 1953
- M. Drela, *XFOIL: An Analysis and Design System for Low Reynolds Number Airfoils*, 1989
- D. Lednicer, [*The Incomplete Guide to Airfoil Usage*](https://m-selig.ae.illinois.edu/ads/aircraft.html), for the aircraft
  named on the page
- M. Raissi, P. Perdikaris, G. E. Karniadakis, *Physics-informed neural networks*, Journal of Computational
  Physics 378, 2019

Built by Mohammed Sahal Shaikh.
