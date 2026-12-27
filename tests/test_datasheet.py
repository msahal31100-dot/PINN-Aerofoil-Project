"""The PDF datasheet of the web page. Needs Node.js (nodejs.org), skipped without it."""
import re
import shutil

import pytest

from src import config
from test_web_engine import run_page_code

pytestmark = [pytest.mark.skipif(shutil.which("node") is None, reason="Node.js is not installed"),
              pytest.mark.skipif(not (config.WEB_DIR / "model.js").exists(), reason="run python -m src.export_web first")]

SCRIPT = """
global.window = globalThis;
for (const name of ['model', 'engine', 'foil', 'page', 'graph', 'pdf', 'datasheet']) require(`%(docs)s/${name}.js`);
const [number, re, extra] = JSON.parse(process.argv[2]), foil = new Foil({...readNumber(number), re});
const axis = {min: -8, max: 18, step: 4}, line = key => ({points: foil.polar.rows.map(r => [r.alpha, r[key]]), colour: 0});
const spec = key => () => ({x: axis, y: {min: -1, max: 2, step: 0.5}, lines: [line(key)]});
const pdf = datasheet({foil, words: 'Some (words) with a \\\\ in them', specs: {tunnel: [], lift: spec('cl'), drag: spec('cl'), glide: spec('cl'), moment: spec('cm')}, warning: extra, air: 'Air',
  aircraft: extra, notes: AIRFOIL_MODEL.trust.sheet[foil.five ? 'five' : 'four'], date: '1 January 2027', portfolio: 'https://example.org/', hash: '#2412@3000&n=A%%20(test)'});
pdf.blob().arrayBuffer().then(bytes => console.log(JSON.stringify({file: Buffer.from(bytes).toString('latin1'), end: pdf.end, height: pdf.height})));
"""


@pytest.mark.parametrize("number, reynolds, extra", [("2412", 3e6, ""), ("9306", 2e5, "calculated / extrapolated"), ("0040", 1e6, "calculated / extrapolated"), ("23012", 9e6, "")])
def test_the_datasheet_is_a_valid_one_page_pdf(number, reynolds, extra, tmp_path):
    page = run_page_code(SCRIPT, [number, reynolds, extra], tmp_path)
    file = page["file"]
    assert page["end"] < page["height"] - 52                                  # the text ends above the signature
    # Every object starts where the table at the end says, and the table is where the last line says.
    table = int(re.search(r"startxref\n(\d+)\n%%EOF\n$", file)[1])
    assert file[table:].startswith("xref\n")
    starts = [int(at) for at in re.findall(r"^(\d{10}) 00000 n ", file[table:], flags=re.M)]
    assert len(starts) == 7 and all(file[at:].startswith(f"{i + 1} 0 obj\n") for i, at in enumerate(starts))
    length, drawing = re.search(r"/Length (\d+) >>\nstream\n(.*?)\nendstream", file, flags=re.S).groups()
    assert int(length) == len(drawing)
    assert drawing.count("q ") >= 4 and len(re.findall(r"^Q$", drawing, flags=re.M)) == 4      # four graphs, each cut off at its edges
    assert f"(NACA {number})" in file and r"Some \(words\) with a \\ in them" in file
    assert "NaN" not in file and "Infinity" not in file and "undefined" not in file
    assert r"https://example.org/airfoil-lab/#2412@3000&n=A%20\(test\)" in file and "Mohammed Sahal Shaikh" in file
