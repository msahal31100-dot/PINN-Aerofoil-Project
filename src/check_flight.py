"""Step 7: check the whole wing and the simulation of the web page. Needs Node.js.

    python -m src.check_flight        writes results/wing_and_flight.json and the table in README.md
    python -m src.export_web          brings the numbers into the page

The wing and the flight exist only in JavaScript (docs/wing.js and docs/flight.js), so this runs the page's own files.
It compares them with things that are known from elsewhere:

    stall speed     of three Cessnas, with their handbooks (flaps up, full weight, knots calibrated airspeed)
    gust            the load factor of a gust, with the formula of the certification rules (CS 23.341, after Pratt 1953)
    phugoid         the slow swing of height and speed that every aircraft has, with Lanchester's period (1908), pi sqrt(2) V / g
    glide           the glide after the engine stops, with the drag that level flight needs
"""
import json
import subprocess
import tempfile
from pathlib import Path

from src import config
from src.validate import write_readme

KNOT = 1852 / 3600                                               # m/s

# Weight in kg, wing area in m², span in m, washout in degrees, stall speed from the handbook in knots. All three have a wing
# with NACA 2412 that is straight up to 46% of the half span and then tapers. The chords follow from the area.
CESSNAS = {
    "Cessna 152": (757, 14.82, 10.16, 1, 48),
    "Cessna 172": (1157, 16.17, 11.00, 3, 53),
    "Cessna 182": (1406, 16.17, 11.00, 3, 54),
}
GUST = 7.62                                                      # m/s, one of the gusts of the certification rules (25 ft/s)

SCRIPT = """
global.window = globalThis;
for (const name of ['model', 'engine', 'foil', 'air', 'wing', 'flight']) require(`%(docs)s/${name}.js`);
const { cessnas, gust, knot } = JSON.parse(process.argv[2]), g = Air.GRAVITY;
const foil = new Foil({ ...readNumber('2412'), re: 3e6 });
const craftOf = ([mass, area, span, washout]) => {
  const root = area / span / (0.46 + 0.54 * (1 + 0.695) / 2);
  return new Aircraft({ mass, span, root, tip: 0.695 * root, straight: 0.46, washout, rest: 0.45, altitude: 0 }, foil);
};
const out = { stall: {}, gust: [] };
for (const [name, numbers] of Object.entries(cessnas)) out.stall[name] = craftOf(numbers).stall.speed / knot;

const craft = craftOf(cessnas['Cessna 172']), { wing, weight } = craft, density = wing.air.density;
for (const speed of [45, 55, 65]) {
  const over = 25 * wing.chord / speed;                          // a gust 25 chords long
  const { rows } = simulate({ mode: 'flight', speed, duration: 3, events: [{ at: 0.5, kind: 'gust', to: gust, over }] }, craft);
  const slope = (wing.quick(6, speed).CL - wing.quick(2, speed).CL) / 4 * 180 / Math.PI, loading = weight / wing.area;
  const mu = 2 * loading / (density * wing.chord * slope * g), relief = 0.88 * mu / (5.3 + mu);
  out.gust.push([speed, Math.max(...rows.map(r => r.load)), 1 + relief * density * gust * speed * slope / (2 * loading)]);
}

// A gentle push and then nothing: the swing goes on by itself.
const swing = simulate({ mode: 'flight', speed: 55, duration: 90, events: [{ at: 1, kind: 'gust', to: 3, over: 2 }] }, craft).rows.slice(150);
const mean = swing.reduce((sum, r) => sum + r.speed, 0) / swing.length, up = swing.filter((r, i) => i && swing[i - 1].speed < mean && r.speed >= mean).map(r => r.t);
out.phugoid = [(up.at(-1) - up[0]) / (up.length - 1), Math.PI * Math.SQRT2 * 55 / g];

const glide = simulate({ mode: 'flight', speed: 40, duration: 120, events: [{ at: 1, kind: 'engine', to: 0, over: 1 }] }, craft).rows.slice(-600);
out.glide = [(glide.at(-1).distance - glide[0].distance) / (glide[0].height - glide.at(-1).height), craft.level(40).glide];
console.log(JSON.stringify(out));
"""


def run():
    """Every check as numbers: the page first, what it is compared with second."""
    argument = {"cessnas": {name: values[:4] for name, values in CESSNAS.items()}, "gust": GUST, "knot": KNOT}
    with tempfile.TemporaryDirectory() as folder:
        script = Path(folder) / "check.js"
        script.write_text(SCRIPT % {"docs": config.WEB_DIR.as_posix()}, encoding="utf-8")
        result = subprocess.run(["node", str(script), json.dumps(argument)], capture_output=True, text=True, check=True, encoding="utf-8")
    page = json.loads(result.stdout)
    return {
        "stall_knots": {name: [round(page["stall"][name], 1), handbook] for name, (*_, handbook) in CESSNAS.items()},
        "gust_load": [[speed, round(simulated, 2), round(formula, 2)] for speed, simulated, formula in page["gust"]],
        "phugoid_s": [round(v, 1) for v in page["phugoid"]],
        "glide_ratio": [round(v, 2) for v in page["glide"]],
    }


def main():
    checks = run()
    (config.RESULTS_DIR / "wing_and_flight.json").write_text(json.dumps(checks, indent=2) + "\n", encoding="utf-8")
    for name, (page, handbook) in checks["stall_knots"].items():
        print(f"{name:12} stalls at {page:.1f} knots, handbook {handbook} ({100 * (page / handbook - 1):+.0f}%)")
    for speed, simulated, formula in checks["gust_load"]:
        print(f"gust of {GUST} m/s at {speed} m/s: {simulated:.2f} g, certification formula {formula:.2f} g")
    print("phugoid {:.1f} s, Lanchester {:.1f} s".format(*checks["phugoid_s"]))
    print("glide {:.2f} to 1, from the drag in level flight {:.2f}".format(*checks["glide_ratio"]))

    rows = ["| | This page | Compared with |", "| --- | ---: | ---: |"]
    rows += [f"| Stall speed, {name} | {page} knots | {handbook} knots, handbook |" for name, (page, handbook) in checks["stall_knots"].items()]
    rows += [f"| Gust of {GUST} m/s at {speed} m/s, load factor | {simulated:.2f} | {formula:.2f}, certification formula |" for speed, simulated, formula in checks["gust_load"]]
    rows.append("| Slow swing of height and speed at 55 m/s | {:.1f} s | {:.1f} s, Lanchester's formula |".format(*checks["phugoid_s"]))
    rows.append("| Glide with the engine off at 40 m/s | {:.1f} to 1 | {:.1f} to 1, from the drag in level flight |".format(*checks["glide_ratio"]))
    write_readme({"flight": "\n".join(rows)})


if __name__ == "__main__":
    main()
