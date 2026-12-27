# How it works

The README says what the project does. This page says why it is built the way it is, so that every choice can be
explained and changed.

## 1. The physics

Away from the thin layer of air next to the surface, slow air behaves as an ideal fluid. Two rules describe it:

- **Mass is conserved.** Air that flows in has to flow out.
- **There is no rotation.** Air parcels do not spin.

In 2D each rule can be met automatically by writing the velocity as a derivative of one function. A *potential* φ gives a
velocity without rotation. A *stream function* ψ gives a velocity that conserves mass. If both give the same velocity, both
rules hold. Written out, that is the pair of Cauchy-Riemann equations, here in polar coordinates with ρ = ln r:

```
∂φ/∂θ =  ∂ψ/∂ρ        velocity around the airfoil, once from φ and once from ψ
∂φ/∂ρ = −∂ψ/∂θ        velocity away from it, once from φ and once from ψ
```

The PINN outputs φ and ψ, and its loss is how far these equations are from being true. Automatic differentiation gives the
derivatives, so no mesh and no simulation data are needed.

## 2. Making it easy to learn

![Three planes](figures/00_method.png)

A plain PINN in x and y does badly here. At the nose the pressure changes by several units within 1% of the chord, and the
trailing edge is a corner. Networks are good at smooth functions and bad at spikes.

So the airfoil is first unwrapped with the **Karman-Trefftz map**, the Joukowski map extended to a trailing edge with a
finite angle. It turns every NACA 4-digit section into a circle with small bumps. The map is a formula, it is exact, and it
keeps ideal flow ideal. The spike at the nose is now inside the map instead of inside the network.

What is left for the network is to turn the *bumpy* circle into a *perfect* one. That correction is small (a few percent) and
smooth. Theodorsen solved the same problem in 1931 in NACA Report 411 with an integral equation, one airfoil at a time. The
network learns it once for all shapes, because camber, camber position and thickness are inputs.

Once the airfoil is a perfect circle, the flow is the textbook cylinder with circulation. Angle of attack enters through a
formula. The Kutta condition (air leaves smoothly at the trailing edge) sets the circulation, and lift follows:

```
cl = 8π a sin(α − α₀)
```

The cylinder radius a and the zero-lift angle α₀ are read from the network. Its whole lift curve is two numbers per airfoil.

## 3. Conditions that are built in, not trained

| Condition | How |
| --- | --- |
| Air does not pass through the surface | u = ln R on the surface, by construction. The network is multiplied by (1 − s²), which is 0 there |
| Free stream far away | s = 0 is a single point of the input space, so the network can only give one value |
| Kutta condition | solved exactly after training |
| An airfoil flown upside down mirrors its lift, drag stays the same | the viscous network is averaged with its own mirror image |

With the conditions built in, the loss has one term. There are no weights to balance between "physics" and "boundary", which is
the usual headache with PINNs.

## 4. Training

**Adam, then Levenberg-Marquardt.** Adam gets close and then crawls. The loss is a sum of squares, so the algorithm engineers use for
curve fitting applies: at every step, solve a linear system for the best change of all weights at once. That needs a matrix with
one row and column per weight, so it only works for small networks. With 3,618 weights one step takes 10 to 25 seconds on one
CPU core, and 120 steps bring the loss from 8.5e-5 to 1.7e-6. The loss is measured on airfoils the network is not trained on.

**Which airfoils.** Half of the training shapes come from the core that real wings use (up to 6.5% camber and 25% thickness), half
from the whole range. Shapes that come close to folding are left out. In front of its highest point the camber line bends with radius p²/2m, and the lower
surface runs half a thickness inside that bend. When t/2 reaches the radius, the surface creases. The ratio of the two, t·m/p², is
0.015 for NACA 2412, 0.36 for 8218 and 1 at the crease. The page stops at 0.60 and the training at 0.65.

**The price of the wide range.** One network of the same size now covers about three times as much. Its average error in ideal lift is 0.0016
from 0006 to 9740. It was 0.0005 when the range ended at 6624. Next to XFoil's own errors both are small.

## 5. Adding friction

Ideal flow has no drag and never stalls. The second network learns the difference from **XFoil**, which couples a panel method to
a boundary-layer model. It gets the shape, the angle and the Reynolds number, and gives lift, ln(drag), moment and the points where
the boundary layer turns turbulent.

- **ln(drag)** instead of drag: always positive, and an error of 0.0005 matters at 0.005 but not at 0.05.
- **Lift = ideal lift from the PINN + learned loss.** The network only has to learn what friction takes away.
- **Split by airfoil.** Neighbouring points of one polar are nearly identical. A random split by point would put twins in training and
  test, and the test score would look far too good.
- **Early stopping** on the validation airfoils: keep the weights from the epoch that did best on airfoils not used for training.

**The pressure for real lift.** The page takes the pressure on the surface from ideal flow at a slightly smaller angle, the one at which ideal lift
equals real lift. That brings it much closer to the wind tunnel. On NACA 0012 at 10 degrees the average error in the pressure coefficient drops
from 0.084 to 0.026. Right at maximum lift the picture stops being true: on NACA 4412 at 13.87 degrees, where air already separates near
the trailing edge, the error is 0.21.

**Knowing where XFoil ends.** On thin sections XFoil finds no solution near stall. The network also learns that boundary, as a
probability called `known`. Where XFoil mostly fails, the page shows no numbers instead of made-up ones.

**Where stall is.** Computed lift peaks 28% too high and more than 4 degrees too late, in XFoil and so in the network. More training cannot
fix that, because the error is in the data. So [`src/stall.py`](src/stall.py) does not use the peak. It takes the stall angle and the
maximum lift from 16 wind-tunnel sections, as a function of thickness. At lower Reynolds numbers, where stall comes earlier, it uses 85% of
the angle of the computed peak, a share taken from two tests at 1.5 and 2.9 million. When a section is left out and estimated from the
others, the result is 1 degree and 5% off on average.

**A lift curve that ends there.** The computed curve would run past that stall as if nothing happened. So from 60% of the maximum lift on it is
replaced by one that leaves it without a kink and arrives level at the stall, with x going from 0 to 1 in angle:

```
cl = clmax − (clmax − cl_start) (1 − x)ⁿ
```

n is chosen so that the slope matches at the start. The 60% was picked by comparing NACA 0012 with three wind-tunnel curves (`results/stall_bend.csv`).
Between 8 degrees and the stall the error in lift drops from 0.045 to 0.024. Drag stays as computed up to the stall.

**After the stall** nobody can say much without a wind tunnel. The page lets lift and drag go over to those of a flat plate (Hoerner, 1965), quickly for thin
sections and slowly for thick or cambered ones. That is a rule of thumb, and the page calls it a rough guide.

**Where the air lets go.** The lost lift also tells how far back the air stays on the surface. In Kirchhoff's flow with a free wake,
lift / attached lift = ((1 + √f) / 2)², where f is that point as a share of the chord. The picture covers what lies behind it with a grey wake, because
ideal flow is not true there. The size of the wake follows from f, its shape is a sketch.

**Where the wind tunnel ends.** The measurements stop at NACA 4424. A number past it, or a thickness outside 6 to 24%, is marked as calculated by
one rule in three places: `beyond_tests()` in [`src/naca.py`](src/naca.py) for Python, `beyond` in `docs/foil.js` for the page, and a test that
checks that both agree. The networks were trained on XFoil out to 9% camber and 40% thickness, so they do not have to extrapolate there. The stall
estimate does: beyond 24% it keeps the values of the 24% sections.

## 6. Numbers with five digits

NACA 23012 is not a 4-digit section with one more digit. Its camber line is another curve: a cubic up to about 20% of the chord, then a straight line to
the tail. That puts the camber far forward, which gives a high maximum lift with very little nose-down moment. The number says: first digit times 0.15 is the design lift
(2 gives 0.3), the next two divided by 2 are the position of the highest camber in percent (30 gives 15%), and the last two are the thickness.

- **Same code, own networks.** [`src/families.py`](src/families.py) holds everything in which the families differ: the camber line, the ranges and a few scales. The map, the PINN,
  the viscous network and the stall estimate are the same code for both. Each family has its own pair of networks, because one small network for two kinds of curve would do both worse.
- **The constants are solved, not looked up.** NACA printed them for five positions. Here they follow from their definition: the cubic ends where its curvature has faded to
  zero, it is level at the highest point, and the design lift fixes its size (thin-airfoil theory). So every position in between works too. A test compares them with NACA's table, and they agree within 0.4%.
- **Its own stall table.** Wind tunnels tested 23012 to 23024. Thinner sections of this family follow the 4-digit table, scaled so that both meet at 12%. That part is a guess, so
  23006 to 23011 carry the warning like every section without a test.
- The training data are 1,456 XFoil runs of 182 airfoils. In 90.7% of the points XFoil found a solution.

## 7. The whole wing

A section is a wing without ends. A real wing has tips, and there air slips from the high pressure below to the low pressure above. The whirl this
leaves behind bends the air downwards in front of the whole wing. So every part of the wing meets the air at a smaller angle than the pilot sees,
makes less lift, and its lift points a little backwards. That backwards part is the *induced drag*, and it exists without any friction.

[`docs/wing.js`](docs/wing.js) does this in two steps:

1. **Prandtl's lifting line** (1918) gives the angle the air is bent down by, for 24 strips from the tip to the middle. The lift along the span is written
   as a sum of sines, and each strip gives one equation. For a given wing the answer is a pattern: so many degrees at each strip per unit of lift.
2. **Each strip then behaves like its section** at the angle that is left, with the stall, the drag and the Reynolds number of that strip. The lift of the wing is
   the value for which all strips together give the lift that caused the bending. Halving an interval 22 times finds it.

The usual textbook version stops being true near the stall, because it takes lift as a straight line. This one does not, so it can say where the wing lets go first:
in the middle, where the ailerons keep working, or near the tips, where they do not. Washout (a tip turned nose down) moves the stall inwards.

What the aircraft adds is its weight and the drag of everything that is not wing. That is one number, the drag area `rest`: drag divided by dynamic pressure. The values
of the ready-made aircraft were chosen so that their cruise speed comes out right.

**Is it right?** A wing made of 300 horseshoe vortices, written separately in the tests, gives the same lift slope within 3%. Three Cessnas have a NACA 2412 wing and a handbook to compare with.
The 152 stalls at 46 knots here and at 48 in the handbook. A real wing has rivets, joints and a fuselage in the middle, so it stalls a little sooner. The 172 stalls at 54.2 (handbook 53) and the
182 at 59.5 (handbook 54). Later models of those two have a rounder leading edge, which delays the stall, and the page does not know about it.

## 8. The simulation

[`docs/flight.js`](docs/flight.js) moves an aircraft through time in steps of 0.01 s with the Runge-Kutta method. It knows five things: speed along and up, pitch, how fast
the pitch changes, and position. Lift, drag, weight and propeller pull give the acceleration (Newton), the wing table gives lift and drag.

- **The pilot holds an angle of attack,** not a stick position. The aircraft gets there in a damped swing, like a stable one does. Its frequency grows with speed and
  falls with size: 0.12 V / chord in rad/s, so one swing of a Cessna 172 in cruise takes 1.4 s. The 0.12 is a typical value, not a measured one.
- **The engine gives constant power.** 100% is what level flight at the start needs. The pull is power divided by speed.
- **Lift comes a little late.** When the angle jumps, the full lift needs the wing to fly about one chord. That stands for Wagner's (1925) and Küssner's (1936) curves.
- **A gust** is rising air that swells and fades once, (1 − cos), the shape in the certification rules for light aircraft.
- **In the wind tunnel** nothing moves by itself. The angle and the speed are what the scenario says, and the forces follow.

**Is it right?** Left alone, all example aircraft fly straight on for 20 s. A gust gives the load factor of the certification formula within 2%. After a push, height and speed swing slowly
up and down (the phugoid). One swing takes 24.7 s at 55 m/s, and Lanchester's formula of 1908, π√2 V/g, says 24.9 s. `python -m src.check_flight` repeats these checks.

**What it leaves out.** Rolling, yawing and spinning. The tail as a part of its own. The shaking of a stalled wing, and the extra lift a wing has for a moment when it is pulled
up very fast (dynamic stall). So it shows what happens and roughly how much, and it does not replace a flight test.

## 9. What did not work, and what changed because of it

The numbers in this table are from the time of each change. Most were measured on the first, narrower range, NACA 0006 to 6624.

| First attempt | What went wrong | Now |
| --- | --- | --- |
| Surface condition built in with (1 − s) | That factor has a cone-shaped kink at infinity, exactly where the number that sets the lift is read. The average error in the cylinder radius was 0.36% | (1 − s²) is smooth there: 0.03%. The training loss was *higher* than before, so a lower loss is not always a better answer |
| 13,000 weights, Adam then L-BFGS | Average lift error stuck near 0.0025 | 3,618 weights, Adam then Levenberg-Marquardt: 0.0005 |
| XFoil runs with a closed trailing edge | Real NACA sections end in a blunt edge, 0.25% of the chord for 12% thickness. Closing it cost 5% of the lift at 10 degrees (NACA 2412, Re = 1 million) | Blunt edge for XFoil, closed edge for ideal flow only |
| One XFoil run per polar | One stuck point held up the whole sweep for a minute | Two sweeps outwards from 0 degrees, each with its own time limit |
| Trusting the network everywhere | On thin sections it carried the lift curve on past the point where XFoil gives up | It also predicts whether XFoil has an answer |
| Stall where the computed lift peaks | 28% too much lift, more than 4 degrees too late | Stall from the wind tunnel, by thickness: 5% and 1 degree on sections left out |
| Training the PINN on every shape up to 9740 | The loss stopped falling after 30 steps. The worst 1% of the shapes held 93% of it: thick sections with the camber at 20%, whose lower surface folds or almost does | Those shapes are left out, and half of the rest comes from the core |
| 16,000 points in every Levenberg-Marquardt step | Late in training the loss fell on those points and rose on other airfoils: the network was memorising them | 12,000 points at first, 40,000 at the end, new ones every 5 steps |
| Stall where the computed lift reaches the measured maximum | Right lift, but 3 degrees too early on average, because the real curve bends over before it stalls | Angle and lift are calibrated separately |
| Whole wing worked out in every step of a simulation | 26 s of flight took 1.3 s to compute, too slow to follow a slider or a typed number | A table of the wing at 91 angles, filled for the speeds that come up. The same flight takes 0.04 s |
| Angles added up without a limit in the simulation | Past the top of a loop the angle of attack was a full turn off, and the forces with it | Angles are kept between −180 and 180, and a run stops when the aircraft flies sideways |

## 10. The web page

The layout follows XFLR5: polars in one view, one operating point in another, everything you can change in a column on the right. The table of
foils under the graphs comes from QBlade, the sliders with a field to type in from OpenVSP, one job per tab from JavaFoil. No code or pictures
were taken from any of them.

- **A new angle is nearly free.** The flow network is asked about 900 points around the airfoil and 199 on its surface, once per shape. Every angle
  of attack follows from those with the cylinder formula. That is why dragging the angle stays smooth on a phone.
- **Streamlines are contour lines.** The PINN gives the stream function, and a streamline is a line on which it keeps its value. So the page
  draws them like height lines on a map, with no particles to trace.
- **Rough while you drag, fine when you stop.** The picture uses fewer cells while a slider moves and is redrawn 0.14 seconds after it stops.
- **The map checks every airfoil.** For one job the search asks both networks about all 2,226 sections, 15 angles each, and colours them by drag. The best 30 are then worked out
  with their full curves.
- **A scenario is a short text.** The address holds the airfoil, the aircraft and the events, so a link brings all of it back without a server. Saved scenarios
  stay in the visitor's browser.
- **The datasheet is a PDF written by hand.** A PDF is a list of numbered objects, a text full of drawing commands, and a table that says where each object starts.
  [`docs/pdf.js`](docs/pdf.js) does that in about a hundred lines, so the page needs no library. The graphs in it come from the same function as those on the page.
- **The tour is one dark sheet with holes.** The holes are cut out of the sheet itself (`clip-path`), so the lit parts of the page can still be
  used. It looks before every frame whether something has moved, because a thicker airfoil pushes the sliders down.

## 11. Questions worth being ready for

**Is it a PINN if one network learns from data?** The flow network is a PINN: no data, only physics. The viscous network is an ordinary
data-driven surrogate that starts from it. Say it that way.

**Why not solve the full Navier-Stokes equations with a PINN?** At a Reynolds number of millions the boundary layer is a percent or two of the chord thick and
mostly turbulent. Resolving it without data is still an open research problem. Ideal flow outside plus a boundary-layer model inside is how XFoil
works too.

**Does the PINN make the viscous network better?** A little, and only with enough data. The same network was trained three times with the
PINN's ideal lift and three times without, for 5,000 steps each. With all 239 training airfoils the lift error was 3 to 6% lower with it, and
the drag error no clearer than chance. With 10 or 20 airfoils the lift was 20 to 55% worse. In the full training, ten times as long, one run of
each gave 8% less error in lift and 5% less in drag. That is the opposite of the usual claim that physics replaces data. A likely reason: the lift
of attached flow is easy to learn anyway, and ideal flow says nothing about the hard parts, friction and stall. The main use of the PINN
here is the flow around the airfoil and the pressure on it, which the viscous network does not give at all.
(`python -m src.learning_curve` repeats the experiment.)

![Error against the number of training airfoils](figures/07_learning_curve.png)

**Is the PINN faster than the classical method?** For ideal flow around one airfoil, not by a margin that matters: both take milliseconds. Its
advantage is one small differentiable model for the whole family, which runs in a browser. The large speed-up, 2,000 to 3,000 times, is
the viscous network against XFoil.

**How do you know it is right?** Four checks. The exact potential-flow solution (`src/exact_flow.py`), which was itself compared with
XFoil's frictionless mode on nine extreme shapes and agrees within 0.3% in lift. XFoil with friction, on airfoils kept out of
training. Wind-tunnel data. And tests such as "lift from pressure equals lift from circulation".

**Where does it fail?** Near and past stall, at high speed, on dirty surfaces, and for shapes outside the trained range. The README lists the limits.

**Why not a CFD simulation of the moving wing?** A stalling wing in CFD keeps a large computer busy for hours. Here a whole flight takes a tenth of a second in a
browser, because the hard part, the section, is already in the networks, and the rest is Prandtl and Newton. The price is that everything unsteady is simplified.

**Can I trust a number like 7430?** As a comparison between sections, with care. As a design value, no. It is what XFoil would say, and there is no
measurement here to check XFoil on a section that thick and that strongly curved. The page says so every time.

**Is the stall estimate physics?** No, it is a table of measurements with a rule for lower Reynolds numbers. It is separate from the networks on
purpose, so that it is clear which numbers are computed and which are measured. Under Display the page can show the lift as computed, before the correction.

**What would improve it most?** Better stall data. Wind-tunnel polars or RANS simulations could train a small correction on top of XFoil, the same
way the viscous network corrects the PINN.
