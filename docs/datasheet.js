/* The datasheet: one airfoil on one page of A4, as a PDF to put into a report or an email.
 *
 *   datasheet({ foil, words, specs, warning, air, aircraft, notes, date, portfolio, hash }).blob()
 *
 * words      the sentence that describes the shape
 * specs      what the four graphs show, from polarSpecs() in app.js
 * warning    the sentence for sections without test data, or ''
 * air        what the Reynolds number means, as a sentence
 * aircraft   what the airfoil does on the aircraft of the Wing tab, as a sentence, or ''
 * notes      how close the numbers are and what they leave out, from src/export_web.py
 * date       today, as text
 * portfolio  where the links at the bottom go, and hash = the settings of the page, to open it again as it was
 */
(function (root) {
  'use strict';
  const { fixed, degrees, reText } = root.Page;
  const INK = '#24313a', SOFT = '#56646e', LINE = '#c9d2d7', GRID = '#e2e7ea', ACCENT = '#277a78', CURVE = '#2f6fb0', BODY = '#e9edef';
  const LEFT = 42, RIGHT = 595.28 - 42, WIDE = RIGHT - LEFT;

  function datasheet({ foil, words, specs, warning, air, aircraft, notes, date, portfolio, hash }) {
    const pdf = new root.Pdf({ title: `NACA ${foil.name} datasheet`, author: 'Mohammed Sahal Shaikh' }), { key, polar } = foil;
    let y = 64;

    // ---- name, shape, conditions
    pdf.text(`NACA ${foil.name}`, LEFT, y, { size: 26, bold: true, colour: INK });
    pdf.text(words, LEFT, y + 19, { size: 10, colour: SOFT });
    drawOutline(pdf, foil, RIGHT - 216, 216, 88);
    y += 48;
    pdf.text(`Reynolds number ${reText(foil.re)}`, LEFT, y, { size: 10.5, bold: true, colour: INK });
    y = pdf.paragraph(air, LEFT, y + 14, 262, { size: 9, colour: SOFT }) + 8;

    if (warning) {
      pdf.box(LEFT, y, WIDE, 20, { fill: '#fbf1da', stroke: '#c98a1b', width: 0.75 });
      pdf.text(warning, LEFT + 8, y + 13, { size: 9, bold: true, colour: '#6b4e12' });
      y += 32;
    }

    // ---- the numbers people look for first
    const facts = key ? [
      ['Best lift/drag', fixed(key.glide, 0), `at ${degrees(key.glideAlpha)}, Cl ${fixed(key.glideCl, 2)}`],
      ['Lowest drag', fixed(key.cd, 4), `at Cl ${fixed(key.cdCl, 2)}`],
      key.stall ? ['Stall', degrees(key.stall.alpha), `at Cl ${fixed(key.stall.cl, 2)}`] : ['Answers end', degrees(polar.last), 'before any stall'],
      ['Zero lift', key.zeroLift === null ? '–' : degrees(key.zeroLift), 'angle of attack'],
      ['Moment', key.moment === null ? '–' : fixed(key.moment, 3), 'Cm at zero lift'],
    ] : [];
    pdf.line([[LEFT, y], [RIGHT, y]], { colour: LINE });
    facts.forEach(([name, value, where], i) => {
      const x = LEFT + i * WIDE / facts.length;
      pdf.text(name, x, y + 15, { size: 9, colour: SOFT });
      pdf.text(value, x, y + 33, { size: 16, bold: true, colour: INK });
      pdf.text(where, x, y + 46, { size: 8.5, colour: SOFT });
    });
    y += 58;
    pdf.line([[LEFT, y], [RIGHT, y]], { colour: LINE });
    if (aircraft) { y = pdf.paragraph(aircraft, LEFT, y + 14, WIDE, { size: 9, colour: INK }) - 4; pdf.line([[LEFT, y], [RIGHT, y]], { colour: LINE }); }

    // ---- four graphs
    y += 10;
    const gap = 18, w = (WIDE - gap) / 2, h = warning || aircraft ? 142 : 152, at = (column, row) => ({ x: LEFT + column * (w + gap), y: y + row * (h + 8), w, h });
    drawGraph(pdf, specs.lift(), at(0, 0), 'Lift', 'angle of attack, degrees', 'Cl');
    drawGraph(pdf, specs.drag(), at(1, 0), 'Drag polar', 'Cd', 'Cl');
    drawGraph(pdf, specs.glide(), at(0, 1), 'Lift / drag', 'angle of attack, degrees', 'Cl/Cd');
    drawGraph(pdf, specs.moment(), at(1, 1), 'Moment about the quarter chord', 'angle of attack, degrees', 'Cm');
    y += 2 * h + 18;
    const signs = [...(specs.tunnel.length ? [`Open circles: wind tunnel at Reynolds ${foil.name === '0012' ? 6 : 9} million.`] : []), ...(polar.stall.known ? ['Grey: where the stall is expected. Dotted: after it, a rough guide.'] : [])];
    if (signs.length) { pdf.text(signs.join(' '), LEFT, y, { size: 8, colour: SOFT }); y += 8; }

    // ---- a table
    y += 8;
    const columns = ['Angle', 'Cl', 'Cd', 'Cl/Cd', 'Cm', 'Turbulent from, top', 'bottom', 'Flow'], ends = [34, 86, 138, 182, 232, 338, 392].map(x => LEFT + x);
    const row = (cells, look) => cells.forEach((text, i) => i < ends.length ? pdf.text(text, ends[i], y, { size: 8.5, align: 'right', ...look }) : pdf.text(text, LEFT + 410, y, { size: 8.5, ...look }));
    row(columns, { colour: SOFT });
    for (let angle = -4; angle <= 16; angle += 2) {
      y += 12.5;
      pdf.line([[LEFT, y - 9], [RIGHT, y - 9]], { colour: GRID });
      const state = foil.condition(angle), r = foil.at(angle), known = state !== 'unknown';
      row(known ? [degrees(angle), fixed(r.cl, 2), fixed(r.cd, 4), fixed(Math.abs(r.cl) < 0.005 ? 0 : r.cl / r.cd, 0), fixed(r.cm, 3), `${Math.round(100 * r.xtrTop)}%`, `${Math.round(100 * r.xtrBottom)}%`,
        { good: 'attached', close: 'close to stall', stalled: 'stalled, rough guide' }[state]] : [degrees(angle), '–', '–', '–', '–', '–', '–', 'no answer'], { colour: state === 'good' ? INK : SOFT });
    }

    // ---- what it rests on, and who made it
    y = pdf.paragraph(notes, LEFT, y + 20, WIDE, { size: 8, colour: SOFT });
    const foot = pdf.height - 38, lab = `${portfolio}airfoil-lab/${hash}`;
    pdf.line([[LEFT, foot - 14], [RIGHT, foot - 14]], { colour: LINE });
    const name = pdf.text('Mohammed Sahal Shaikh', LEFT, foot, { size: 9.5, bold: true, colour: INK });
    pdf.shape(stroke(LEFT, foot + 2.5, name), { fill: ACCENT });
    pdf.text(`NACA airfoil lab, ${date}`, LEFT + name + 14, foot, { size: 8, colour: SOFT });
    let x = RIGHT;
    for (const [text, address] of [['My portfolio', portfolio], ['Open this airfoil in the lab', lab]]) {
      const wide = pdf.text(text, x, foot, { size: 9.5, colour: ACCENT, align: 'right' });
      pdf.line([[x - wide, foot + 1.8], [x, foot + 1.8]], { colour: ACCENT, width: 0.6 });
      pdf.link(x - wide - 3, foot - 11, wide + 6, 17, address);
      x -= wide + 18;
    }
    pdf.end = y;                                                // where the text ends, for the test that nothing overlaps
    return pdf;
  }

  /** The section, `wide` long and with `middle` halfway between its highest and its lowest point, with its chord and its camber line. */
  function drawOutline(pdf, foil, x, wide, middle) {
    const corners = root.AirfoilEngine.coordinates(foil.shape, 80, true), heights = corners.map(c => c[1]), centre = (Math.max(...heights) + Math.min(...heights)) / 2;
    const put = ([a, b]) => [x + a * wide, middle - (b - centre) * wide], line = Array.from({ length: 41 }, (_, i) => i / 40);
    pdf.shape(corners.map(put), { fill: BODY, stroke: CURVE, width: 1.2 });
    pdf.line([put([0, 0]), put([1, 0])], { colour: LINE, width: 0.6 });
    if (foil.camber) pdf.line(line.map(v => put([v, foil.shape.line(v).y])), { colour: SOFT, width: 0.6, dash: [3, 2] });
  }

  /** The pen stroke of the signature: a very thin airfoil. */
  function stroke(x, y, wide) {
    const { makeShape, coordinates } = root.AirfoilEngine;
    return coordinates(makeShape(0.04, 0.4, 0.02), 30).map(([a, b]) => [x + a * wide, y + 5.5 - b * wide * 0.9]);
  }

  /** The same graph as on the page: grid, names, zones, lines and measured points. */
  function drawGraph(pdf, { x, y, lines, dots = [], zones = [] }, box, title, xName, yName) {
    const left = box.x + 27, right = box.x + box.w - 4, top = box.y + 18, bottom = box.y + box.h - 24;
    const px = v => left + (v - x.min) / (x.max - x.min) * (right - left), py = v => bottom - (v - y.min) / (y.max - y.min) * (bottom - top);
    const label = (axis, v) => String(axis.format ? axis.format(v) : v);
    pdf.text(title, box.x, box.y + 8, { size: 9.5, bold: true, colour: INK });
    for (const v of root.Graph.ticks(x)) {
      pdf.line([[px(v), top], [px(v), bottom]], { colour: v === 0 && x.min < 0 ? LINE : GRID });
      pdf.text(label(x, v), px(v), bottom + 10, { size: 7.5, colour: SOFT, align: 'middle' });
    }
    for (const v of root.Graph.ticks(y)) {
      pdf.line([[left, py(v)], [right, py(v)]], { colour: v === 0 ? LINE : GRID });
      pdf.text(label(y, v), left - 5, py(v) + 2.6, { size: 7.5, colour: SOFT, align: 'right' });
    }
    pdf.text(xName, right, bottom + 20, { size: 7.5, colour: SOFT, align: 'right' });
    pdf.text(yName, left + 4, top + 8, { size: 7.5, colour: SOFT });
    pdf.inside(left, top - 3, right - left + 3, bottom - top + 6, () => {
      for (const z of zones) pdf.box(px(z.left), py(z.top), px(z.right) - px(z.left), py(z.bottom) - py(z.top), { fill: '#dfe3e6' });
      for (const l of lines) {
        pdf.line(l.points.map(([a, b]) => [px(a), py(b)]), { colour: CURVE, width: 1.3, round: l.dotted, dash: l.dotted ? [0.01, 3] : l.dashed ? [4, 2.5] : [] });
      }
      for (const { points } of dots) for (const [a, b] of points) if (a >= x.min && a <= x.max && b >= y.min && b <= y.max) pdf.circle(px(a), py(b), 2, { fill: '#ffffff', stroke: CURVE, width: 0.8 });
    });
  }

  root.datasheet = datasheet;
})(window);
