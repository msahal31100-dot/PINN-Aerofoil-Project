"""The web page has its own copy of the maths in JavaScript. Both must agree.

Needs Node.js (nodejs.org). Skipped when it is not installed.
"""
import json
import shutil
import subprocess

import numpy as np
import pytest

from src import config
from src.families import FIVE
from src.naca import beyond_tests, family_of, parse_naca
from src.predict import Airfoil
from src.stall import RealSection, estimate_stall

CASES = [("0012", 0, 3e6), ("2412", 4, 3e6), ("4415", 10, 1e6), ("6409", -3, 3e5), ("2424", 14, 9e6), ("1610", 7, 5e5), ("0006", 3, 5e5),
         ("7430", 6, 3e6), ("9740", 2, 6e6), ("0040", -5, 1e6), ("9306", 1, 2e5),
         ("23012", 4, 3e6), ("23024", 12, 9e6), ("43015", 6, 1e6), ("12006", 2, 5e5), ("45030", 8, 6e6)]
pytestmark = [pytest.mark.skipif(shutil.which("node") is None, reason="Node.js is not installed"),
              pytest.mark.skipif(not (config.WEB_DIR / "model.js").exists(), reason="run python -m src.export_web first")]

SCRIPT = """
global.window = globalThis;
require('%(docs)s/model.js');
const E = require('%(docs)s/engine.js'), M = window.AIRFOIL_MODEL;
const pairs = [M, M.five].map(part => ({flow: new E.Network(part.flow), viscous: new E.Network(part.viscous), stall: part.stall}));
const out = JSON.parse(process.argv[2]).map(([m, p, t, alpha, re, five]) => {
  const {flow: flowNet, viscous: viscousNet, stall} = pairs[five], shape = E.makeShape(m, p, t, Boolean(five)), flow = new E.AirfoilFlow(flowNet, shape);
  flow.buildField(38, 144);
  const computed = E.viscous(viscousNet, shape, alpha, re, flow.lift(alpha));
  const stream = flow.freeStream(alpha), sweep = [];
  for (let a = -10; a <= 20; a += 0.5) sweep.push({alpha: a, ...E.viscous(viscousNet, shape, a, re, flow.lift(a))});
  const stalls = [1, -1].map(way => E.stall(sweep, t, stall, way)), curve = new E.RealCurve(sweep, stalls, shape, M.stall.bendFrom);
  return {ideal: flow.lift(alpha), ...computed, stall: stalls, real: sweep.map(r => curve.at(r.alpha, r)), cp: [...flow.surfacePressure(alpha).cp],
          velocity: [[-0.5, 0.1], [0.3, 0.3], [0.7, -0.25], [1.5, 0.05]].map(q => flow.velocityAt(...q, stream))};
});
console.log(JSON.stringify(out));
"""


def run_page_code(script, argument, tmp_path):
    """Run a script with Node.js and give back the JSON it prints."""
    path = tmp_path / "run.js"
    path.write_text(script % {"docs": config.WEB_DIR.as_posix()}, encoding="utf-8")
    run = subprocess.run(["node", str(path), json.dumps(argument)], capture_output=True, text=True, check=True, encoding="utf-8")
    return json.loads(run.stdout)


def test_page_and_python_give_the_same_answers(tmp_path):
    airfoils = [Airfoil(naca) for naca, _, _ in CASES]
    arguments = [[a.m, a.p, a.t, alpha, re, int(a.family is FIVE)] for a, (_, alpha, re) in zip(airfoils, CASES)]
    for airfoil, (naca, alpha, re), web in zip(airfoils, CASES, run_page_code(SCRIPT, arguments, tmp_path)):
        python = airfoil.solve(alpha, re)
        assert web["ideal"] == pytest.approx(airfoil.flow.lift(alpha), abs=1e-5), naca
        assert web["cl"] == pytest.approx(float(python["cl"]), abs=1e-4), naca
        assert web["cd"] == pytest.approx(float(python["cd"]), rel=1e-4), naca
        assert web["cm"] == pytest.approx(float(python["cm"]), abs=1e-5), naca
        for way, stall in zip((1, -1), web["stall"]):                      # JSON writes NaN as null
            expected = estimate_stall(airfoil, re, way)
            assert (stall["alpha"] is None) == bool(np.isnan(expected["alpha"])), naca
            if stall["alpha"] is not None:
                assert [stall["alpha"], stall["cl"]] == pytest.approx([expected["alpha"], expected["cl"]], abs=0.02), naca
        angles = np.arange(-10, 20.25, 0.5)
        section = RealSection(airfoil, re).at(angles)
        np.testing.assert_allclose([r["cl"] for r in web["real"]], section["cl"], atol=5e-3, err_msg=naca)
        np.testing.assert_allclose([r["cd"] for r in web["real"]], section["cd"], rtol=2e-2, err_msg=naca)
        assert [r["stalled"] for r in web["real"]] == list(section["stalled"]), naca
        np.testing.assert_allclose(web["cp"], airfoil.flow.surface_pressure(alpha)[1], atol=1e-4)
        points = np.array([[-0.5, 0.1], [0.3, 0.3], [0.7, -0.25], [1.5, 0.05]])
        np.testing.assert_allclose(web["velocity"], np.column_stack(airfoil.flow.velocity(*points.T, alpha)), atol=2e-3)


FOILS = """
global.window = globalThis;
for (const name of ['model', 'engine', 'foil', 'files']) require(`%(docs)s/${name}.js`);
console.log(JSON.stringify(JSON.parse(process.argv[2]).map(number => {
  const shape = readNumber(number);
  if (shape.error) return shape;
  const foil = new Foil({...shape, re: 3e6});
  return {beyond: foil.beyond, polar: Files.polar(foil), table: Files.table([foil]), outline: Files.outline(foil)};
})));
"""


def test_sections_beyond_4424_are_marked_on_the_page_and_in_its_files(tmp_path):
    numbers = ["0006", "0012", "2412", "4424", "4425", "2430", "6412", "9226", "9740", "23012", "23024", "23009", "23030", "24012"]
    for naca, page in zip(numbers, run_page_code(FOILS, numbers, tmp_path)):
        assert page["beyond"] == beyond_tests(*parse_naca(naca), family_of(naca)), naca
        for file in ("polar", "table"):
            assert ("not actual test data" in page[file]) == page["beyond"], naca


def test_numbers_the_page_cannot_do_get_an_explanation(tmp_path):
    numbers = ["241", "2912", "4004", "2404", "2441", "9227", "63012", "23112", "26012", "23005", "42030"]
    for naca, page in zip(numbers, run_page_code(FOILS, numbers, tmp_path)):
        assert page["error"].endswith("."), naca


def test_xflr5_can_read_the_exported_polar(tmp_path):
    # XFLR5 skips empty lines and then counts characters: QXDirect::OnImportXFoilPolar in its source code.
    page = run_page_code(FOILS, ["2412"], tmp_path)[0]
    lines = [line for line in page["polar"].splitlines() if line.strip()]
    assert lines[1][22:].strip() == "NACA 2412" == page["outline"].splitlines()[0]
    assert (int(lines[2][0:2]), int(lines[2][2:4])) == (1, 1)
    assert float(lines[3][9:15]) == float(lines[3][28:34]) == 1
    assert (float(lines[4][8:14]), float(lines[4][24:34]), float(lines[4][52:60])) == (0, 3, 9)
    assert len(lines) > 40 and all(len(line.split()) == 7 for line in lines[7:])
