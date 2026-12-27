"""The whole wing and the simulation, which exist only in the web page. Needs Node.js (nodejs.org), skipped without it.

The page's lifting line is compared with one written here in another way, the flight with textbook formulas and with
src/check_flight.py, whose results the Accuracy page quotes.
"""
import json
import shutil

import numpy as np
import pytest

from src import check_flight, config
from test_web_engine import run_page_code

pytestmark = [pytest.mark.skipif(shutil.which("node") is None, reason="Node.js is not installed"),
              pytest.mark.skipif(not (config.WEB_DIR / "model.js").exists(), reason="run python -m src.export_web first")]

START = """
global.window = globalThis;
for (const name of ['model', 'engine', 'foil', 'air', 'wing', 'flight', 'scenarios', 'files']) require(`%(docs)s/${name}.js`);
const foilOf = number => new Foil({...readNumber(number), re: 3e6}), given = JSON.parse(process.argv[2]);
const craftOf = (name, more) => { const a = AIRCRAFT.find(a => a.name === name); return new Aircraft({...a, ...more}, foilOf(a.foil || '2412')); };
const tell = value => console.log(JSON.stringify(value));
"""


# ---------------------------------------------------------------- the wing
def horseshoes(span, chord, slope, panels=300):
    """Lift slope per radian and induced drag factor of an untwisted wing, from a row of horseshoe vortices."""
    edge = -span / 2 * np.cos(np.linspace(0, np.pi, panels + 1))
    y, width = (edge[1:] + edge[:-1]) / 2, np.diff(edge)
    downwash = (1 / (y[:, None] - edge[None, :-1]) - 1 / (y[:, None] - edge[None, 1:])) / (4 * np.pi)
    c = np.array([chord(2 * abs(v) / span) for v in y])
    circulation = np.linalg.solve(np.eye(panels) + 0.5 * c[:, None] * slope * downwash, 0.5 * c * slope)       # for one radian, V = 1
    area = np.sum(c * width)
    lift = 2 * np.sum(circulation * width) / area
    induced = 2 * np.sum(circulation * width * (downwash @ circulation)) / area
    return lift, lift ** 2 / (np.pi * span ** 2 / area) / induced


@pytest.mark.parametrize("root, tip, straight", [(1.0, 1.0, 0.0), (1.4, 0.6, 0.0), (1.2, 0.7, 0.4)])
def test_the_lifting_line_agrees_with_one_made_of_horseshoe_vortices(root, tip, straight, tmp_path):
    page = run_page_code(START + """
        const wing = new Wing({span: 7, root: given[0], tip: given[1], straight: given[2]}, foilOf('0012')), slope = (6 - 2) * Math.PI / 180;
        const section = (Sections.read('cl', wing.sections.between(3e6), 4) - Sections.read('cl', wing.sections.between(3e6), 0)) / slope;
        const [low, high] = [wing.at(2, 45), wing.at(6, 45)], share = high.CL ** 2 / (Math.PI * wing.aspect) / high.induced;
        tell({section, slope: (high.CL - low.CL) / slope, share});""", [root, tip, straight], tmp_path)
    lift, share = horseshoes(7, lambda y: root if y <= straight else root + (tip - root) * (y - straight) / (1 - straight), page["section"])
    assert page["slope"] == pytest.approx(lift, rel=0.03)
    assert page["share"] == pytest.approx(share, abs=0.015)


def test_the_quick_table_agrees_with_the_wing_itself(tmp_path):
    page = run_page_code(START + """
        const {wing} = craftOf('Cessna 172'), rows = [];
        for (const speed of [31, 47, 68]) for (let alpha = -6; alpha <= 26; alpha += 1.7) { const a = wing.at(alpha, speed), b = wing.quick(alpha, speed); rows.push([a.CL, b.CL, a.CD, b.CD]); }
        tell(rows);""", None, tmp_path)
    lift, quick_lift, drag, quick_drag = np.array(page).T
    np.testing.assert_allclose(quick_lift, lift, atol=0.015)
    np.testing.assert_allclose(quick_drag, drag, atol=0.004)


def test_level_flight_carries_the_weight_and_the_numbers_fit_together(tmp_path):
    page = run_page_code(START + """
        const craft = craftOf('Light aircraft'), now = craft.level(50), {wing} = craft, q = 0.5 * wing.air.density * 50 ** 2;
        tell({weight: craft.weight, lift: q * wing.area * wing.at(now.alpha, 50).CL, drag: now.drag, parts: now.induced + now.profile + now.rest, power: now.power,
              below: craft.level(0.98 * craft.stall.speed), stall: craft.stall, shares: wing.strips.reduce((sum, s) => sum + s.share, 0)});""", None, tmp_path)
    assert page["lift"] == pytest.approx(page["weight"], rel=0.01)
    assert page["drag"] == pytest.approx(page["parts"], rel=1e-6) and page["power"] == pytest.approx(50 * page["drag"], rel=1e-6)
    assert page["below"] is None
    assert page["shares"] == pytest.approx(1, abs=1e-9)
    assert 0.5 * 1.225 * page["stall"]["speed"] ** 2 * 15 * page["stall"]["CL"] == pytest.approx(page["weight"], rel=0.01)


def test_washout_moves_the_stall_inwards(tmp_path):
    first = run_page_code(START + "tell(given.map(washout => new Aircraft({mass: 900, span: 11, root: 1.8, tip: 0.8, straight: 0, washout, rest: 0.4, altitude: 0}, foilOf('2412')).stall.firstAt));", [0, 5], tmp_path)
    assert first[0] > 0.5 > first[1]                                      # a tapered wing without washout stalls near the tips first


# ---------------------------------------------------------------- the flight
def test_nothing_happens_when_nothing_is_done(tmp_path):
    page = run_page_code(START + """
        tell(AIRCRAFT.map(a => { const r = simulate({mode: 'flight', speed: a.speed / 3.6, duration: 20, events: []}, craftOf(a.name)).rows.at(-1); return [r.height, 3.6 * r.speed - a.speed, r.load - 1]; }));""", None, tmp_path)
    np.testing.assert_allclose(page, 0, atol=0.05)


def test_a_dropped_load_and_a_gust_do_what_mechanics_says(tmp_path):
    page = run_page_code(START + """
        const drone = craftOf('Survey drone'), speed = 75 / 3.6, after = events => simulate({mode: 'flight', speed, duration: 4, events}, drone).rows;
        const drop = after([{at: 1, kind: 'drop', to: 3, over: 0}]), wind = after([{at: 1, kind: 'wind', to: 4, over: 0}]);
        tell({load: drop.find(r => r.t > 0.999).load, wind: wind.find(r => r.t > 1.001).speed - speed, gust: after([{at: 1, kind: 'gust', to: 5, over: 1}]).find(r => r.t > 1.499).gust});""", None, tmp_path)
    assert page["load"] == pytest.approx(9 / 6, abs=0.03)                 # the same lift for two thirds of the weight
    assert page["wind"] == pytest.approx(4, abs=0.15)
    assert page["gust"] == pytest.approx(5, abs=0.05)                     # highest in the middle


def test_an_event_that_is_cut_short_goes_on_from_where_it_was(tmp_path):
    page = run_page_code(START + """
        const {rows} = simulate({mode: 'tunnel', speed: 50, alpha: 0, duration: 4, events: [{at: 1, kind: 'angle', to: 10, over: 2}, {at: 2, kind: 'angle', to: 0, over: 1}]},
          {sections: Sections.of(foilOf('0012')), chord: 1});
        tell([1, 1.5, 2, 2.5, 3, 4].map(t => rows[Math.round(20 * t)].alpha));""", None, tmp_path)
    assert page == pytest.approx([0, 2.5, 5, 2.5, 0, 0], abs=1e-9)


def test_lift_in_the_tunnel_settles_on_the_curve_of_the_section(tmp_path):
    page = run_page_code(START + """
        const {rows} = simulate({mode: 'tunnel', speed: 50, alpha: 6, duration: 3, events: [{at: 0.5, kind: 'angle', to: 10, over: 0.1}]}, {sections: Sections.of(foilOf('4412')), chord: 1});
        const foil = new Foil({...readNumber('4412'), re: rows.at(-1).reynolds});
        tell([rows[0].CL, foil.at(6).cl, rows.at(-1).CL, foil.at(10).cl, rows[13].CL]);""", None, tmp_path)
    assert [page[0], page[2]] == pytest.approx([page[1], page[3]], abs=0.01)
    assert page[0] < page[4] < page[2]                                    # it takes a moment


def test_every_ready_made_scenario_runs_to_its_end(tmp_path):
    page = run_page_code(START + """
        tell(SCENARIOS.map(s => {
          const run = s.mode === 'flight' ? simulate({...s, speed: s.speed / 3.6}, craftOf(s.aircraft, {altitude: s.altitude}))
            : simulate({...s, speed: s.speed / 3.6}, {sections: Sections.of(foilOf(s.foil)), chord: s.chord, altitude: s.altitude});
          return {name: s.name, stop: run.stop, end: run.rows.at(-1).t, duration: s.duration, stalled: Math.max(...run.rows.map(r => r.stalled)), load: Math.max(...run.rows.map(r => r.load || 0)),
                  finite: run.rows.every(r => Object.values(r).every(Number.isFinite)), table: Files.run(run.rows, s.mode === 'flight').trim().split('\\\\n').map(line => line.split(',').length)};
        }));""".replace("\\\\n", "\\n"), None, tmp_path)
    runs = {run["name"]: run for run in page}
    for name, run in runs.items():
        assert run["stop"] == "" and run["end"] == pytest.approx(run["duration"]) and run["finite"], name
        assert len(run["table"]) == 20 * run["duration"] + 2 and len(set(run["table"])) == 1, name
    assert runs["Stall and recovery"]["stalled"] > 0.5 > runs["Engine failure"]["stalled"]
    assert 2.5 < runs["Gust in cruise"]["load"] < 3.8                     # these aircraft are built for 3.8 g


def test_the_accuracy_page_quotes_what_the_code_does_now():
    kept = json.loads((config.RESULTS_DIR / "wing_and_flight.json").read_text())
    now = check_flight.run()
    for name, (page, handbook) in now["stall_knots"].items():
        assert page == pytest.approx(kept["stall_knots"][name][0], abs=0.3), "run python -m src.check_flight again"
        assert page == pytest.approx(handbook, rel=0.12)
    for (_, page, formula), (_, old, _) in zip(now["gust_load"], kept["gust_load"]):
        assert page == pytest.approx(formula, rel=0.05) and page == pytest.approx(old, abs=0.02)
    for key, tolerance in (("phugoid_s", 0.03), ("glide_ratio", 0.03)):
        assert now[key][0] == pytest.approx(now[key][1], rel=tolerance)
