/* The page itself: the foils, the controls, the polars, the flow, the search and the exports.
 *
 * How it fits together
 *   state        what the user has chosen: the foils, which one is selected, the angle, the view
 *   changed()    asks for a redraw on the next animation frame
 *   refresh()    draws what is on screen, and nothing else, so the sliders stay smooth
 *
 * The maths is in engine.js, foil.js and air.js, the graphs in graph.js, the flow picture in flowview.js,
 * the export formats in files.js, small helpers in page.js and the tour in tour.js. Settings you may want
 * to edit are right below.
 */
(function () {
  'use strict';
  const MODEL = window.AIRFOIL_MODEL, E = window.AirfoilEngine;
  const { $, clip, minus, fixed, short, degrees, reText, figures, plain, span, node, drawing, path, outlinePath, numberField, copy, save } = window.Page;

  // ================================================================ settings
  const RE_STEPS = [2e5, 3e5, 5e5, 7e5, 1e6, 1.5e6, 2e6, 3e6, 4e6, 5e6, 6e6, 7e6, 8e6, 9e6, 1e7];
  const START = { re: 3e6, alpha: 4 };                        // for the first foil. The page itself opens blank
  const TOUR_FOIL = '2412';                                   // what the tour borrows if nobody has picked a foil yet
  const NEXT_FOILS = ['4412', '0012', '2415', '4415', '6412', '0009', '4424'];      // "Add a foil" offers them in this order
  const NOTES = {                                             // shown behind the number in the list of examples
    2412: 'Cessna 150 and 172 wing root', 4412: 'Aeronca Champion wing',
    '0012': 'symmetric, the most tested', '0009': 'thin and symmetric, tails',
  };
  const BEYOND_EXAMPLES = ['6409', '6412', '6424', '4430', '7415', '8318', '9312'];
  const MOST_FOILS = 6;                                       // one per colour in style.css
  const WARNING = 'calculated / extrapolated numbers, not actual test data';

  // ================================================================ state
  const state = {
    foils: [], selected: 0, alpha: START.alpha,               // no foils: a blank page
    view: 'polars',                                           // polars, point, find or accuracy
    graph: 'lift',                                            // the one a phone shows
    air: { chord: 1, altitude: 0 },                           // what turns a Reynolds number into a speed
    show: { tunnel: true, stall: true, ideal: false, computed: false, colour: 'pressure', lines: true, arrows: false, transition: true },
  };
  let lastId = 0;

  function addFoil(shape, select = true) {
    const taken = state.foils.map(f => f.colour), colour = [0, 1, 2, 3, 4, 5].find(c => !taken.includes(c));
    const entry = { id: ++lastId, colour, visible: true, data: new Foil(shape) };
    state.foils.push(entry);
    if (select) state.selected = entry.id;
  }

  function removeFoil(entry) {
    state.foils = state.foils.filter(f => f !== entry);
    if (entry.id === state.selected && state.foils.length) state.selected = state.foils[0].id;
    changed();
  }

  const selected = () => state.foils.find(f => f.id === state.selected) || state.foils[0];
  const isShown = entry => entry.visible || entry === selected();
  const shownFoils = () => state.foils.filter(isShown);
  /** The same with the selected foil last, so that it is drawn on top. */
  const inDrawingOrder = () => [...shownFoils().filter(f => f !== selected()), selected()];

  /** Change the shape or the Reynolds number of the selected foil. On a blank page a number brings the first foil. */
  function reshape(part) {
    if (!state.foils.length) { addFoil({ re: START.re, ...part }); changed(); return; }
    const { five, camber, position, thickness, re } = selected().data;
    const shape = { five, camber, position, thickness, re, ...part };
    shape.thickness = Math.min(shape.thickness, thickest(shape.camber, shape.position, shape.five));
    selected().data = new Foil(shape);
    changed();
  }

  function setAlpha(angle) {
    const next = clip(Math.round(angle / ALPHA.step) * ALPHA.step, ALPHA.min, ALPHA.max);
    if (next !== state.alpha) { state.alpha = next; changed(); }
  }

  // ---- the address keeps everything, so a link or a reload brings it back: #2412@3000,6412@1000&a=4&v=point
  function readAddress() {
    const parts = location.hash.slice(1).split('&'), extra = Object.fromEntries(parts.map(text => text.split('=')));
    const foils = parts[0].split(',').map(text => {
      const [name, re] = text.split('@');
      return { ...readNumber(name || ''), re: clip(1000 * re || START.re, RE_STEPS[0], RE_STEPS.at(-1)) };
    }).filter(shape => !shape.error);
    const hasView = ['polars', 'point', 'find', 'accuracy'].includes(extra.v);

    if (foils.length) {
      state.foils = [];
      foils.slice(0, MOST_FOILS).forEach(shape => addFoil(shape, false));
      state.selected = (state.foils[+extra.s || 0] || state.foils[0]).id;
    }
    if (Number.isFinite(+extra.a)) state.alpha = clip(+extra.a, ALPHA.min, ALPHA.max);
    if (+extra.c > 0) state.air.chord = clip(+extra.c, 0.02, 20);
    if (+extra.h > 0) state.air.altitude = clip(+extra.h, 0, Air.HIGHEST);
    if (hasView) state.view = extra.v;
    return foils.length > 0 || hasView;
  }

  let addressTimer;
  function writeAddress() {
    clearTimeout(addressTimer);
    if (state.borrowed) return;                               // the tour's own foil is not the visitor's choice
    addressTimer = setTimeout(() => {
      const list = state.foils.map(f => `${f.data.name}@${Math.round(f.data.re / 1000)}`).join(',');
      const at = state.foils.indexOf(selected()), view = state.view === 'polars' ? '' : `v=${state.view}`;
      const { chord, altitude } = state.air, air = [chord === 1 ? '' : `c=${+chord.toFixed(3)}`, altitude ? `h=${Math.round(altitude)}` : ''];
      const parts = list ? [list, `a=${state.alpha}`, view, at ? `s=${at}` : '', ...air] : [view];
      const hash = parts.filter(Boolean).map((text, i) => (i ? '&' : '#') + text).join('');
      if (hash !== location.hash) replaceAddress(hash || location.pathname + location.search);
    }, 500);
  }
  function replaceAddress(address) {
    try { history.replaceState(null, '', address); } catch (_) { /* some frames do not allow it */ }
  }

  // ================================================================ words and numbers
  const glide = r => Math.abs(r.cl) < 0.005 ? 0 : r.cl / r.cd;

  function describe(f) {
    const shape = f.camber ? `${f.camber}% camber at ${f.position * 10}% chord, ${f.thickness}% thick.` : `Symmetric, ${f.thickness}% thick.`;
    if (f.tunnel) return `${shape} Has wind-tunnel data.`;
    if (f.thickness === thickest(f.camber, f.position) && f.thickness < MODEL.range.thickness[1]) return `${shape} No thicker with this camber.`;
    if (f.camber && f.position !== 4 && !f.beyond) return `${shape} The tested sections have it at 40%.`;
    return shape;
  }

  const colourOf = entry => `var(--curve-${entry.colour + 1})`;
  const cssColour = entry => getComputedStyle(document.documentElement).getPropertyValue(`--curve-${entry.colour + 1}`).trim();
  /** A short piece of the foil's line, dashed when the section is beyond the tested ones. */
  function sampleOf(entry) {
    const dash = entry.data.beyond ? ' stroke-dasharray="5 3.5"' : '';
    return drawing('0 0 24 10', 'sample', `<line x1="1" x2="23" y1="5" y2="5" stroke="${colourOf(entry)}"${dash}/>`);
  }
  // ================================================================ the four polar graphs
  const isPhone = matchMedia('(max-width: 759px)');
  /** Rows for the readout under the mouse: one per foil. */
  const readAtAngle = text => angle => [{ name: 'at', value: degrees(angle) },
    ...shownFoils().map(f => ({ colour: f.colour, name: f.data.name, value: f.data.hasAnswer(angle) ? text(f.data.at(angle)) : '–' }))];
  const nearestLift = (f, cl) => f.polar.rows.reduce((best, r) => !best || Math.abs(r.cl - cl) < Math.abs(best.cl - cl) ? r : best, null);

  const angleGraph = (host, title, y, text) => new Graph($(host), { title, x: 'angle of attack, degrees', y, pick: setAlpha, read: readAtAngle(text) });
  const graphs = {
    lift: angleGraph('graph-lift', 'Lift', 'Cl', r => fixed(r.cl, 2)),
    glide: angleGraph('graph-glide', 'Lift / drag', 'Cl/Cd', r => fixed(glide(r), 0)),
    moment: angleGraph('graph-moment', 'Moment', 'Cm', r => fixed(r.cm, 3)),
    drag: new Graph($('graph-drag'), {
      title: 'Drag polar', x: 'Cd', y: 'Cl', along: 'y',
      pick: cl => { const r = nearestLift(selected().data, cl); if (r) setAlpha(r.alpha); },
      read: cl => [{ name: 'at Cl', value: fixed(cl, 2) }, ...shownFoils().map(f => {
        const r = nearestLift(f.data, cl);
        return { colour: f.colour, name: f.data.name, value: r ? `Cd ${fixed(r.cd, 4)}` : '–' };
      })],
    }),
  };

  /** Measured lift, as [angle, Cl]. NACA 0012 has a whole curve, the others three points of it. */
  function tunnelLift(f) {
    if (!f.tunnel) return [];
    if (f.name === '0012') return MODEL.windTunnel.lift0012;
    const { zeroLift, linearEnd, slope, stall, clmax } = f.tunnel;
    return [[zeroLift, 0], [linearEnd, (linearEnd - zeroLift) * slope], [stall, clmax]];
  }

  const angleAxis = { min: ALPHA.min, max: ALPHA.max, step: 4, format: minus };

  /** Before the first number: the same graphs with nothing in them, and a hint where to start. */
  function drawBlank() {
    const lift = { min: -1, max: 2, step: 0.5, format: short(1) };
    graphs.lift.draw({ x: angleAxis, y: lift });
    graphs.drag.draw({ x: { min: 0, max: 0.02, step: 0.005, format: short(4) }, y: lift });
    graphs.glide.draw({ x: angleAxis, y: { min: 0, max: 150, step: 50 } });
    graphs.moment.draw({ x: angleAxis, y: { min: -0.1, max: 0.05, step: 0.05, format: short(2) } });
    graphs.pressure.draw({ x: { min: 0, max: 100, step: 20 }, y: { min: -1.5, max: 1, step: 0.5, flip: true, format: short(1) } });
    $('rows').replaceChildren();
    $('legend').textContent = '\u00a0';                       // holds its line, so that nothing jumps when the first curve comes
    if (document.activeElement !== field) field.value = '';
    if (!field.hasAttribute('aria-invalid')) $('naca-note').textContent = 'Type four digits, or pick one from Examples.';
  }

  function drawPolars() {
    const { alpha, show } = state, main = selected(), order = inDrawingOrder();
    const onScreen = name => !isPhone.matches || state.graph === name;
    const look = f => ({ colour: f.colour, dashed: f.data.beyond, strong: f === main });
    const [angleOf, cl, cd, cm] = ['alpha', 'cl', 'cd', 'cm'].map(key => r => r[key]);
    /** The rows of a foil up to its stall, and the stall itself at the end. */
    const upToStall = f => f.polar.stall.known ? [...f.polar.rows, f.at(f.polar.stall.alpha)] : f.polar.rows;
    /** One line per foil, and a dot on it at the current angle. */
    const lines = (x, y) => order.map(f => ({ ...look(f), points: upToStall(f.data).map(r => [x(r), y(r)]) }));
    const marks = (x, y, conditions = ['good', 'close']) => order.filter(f => conditions.includes(f.data.condition(alpha)))
      .map(f => ({ ...look(f), x: x(f.data.at(alpha)), y: y(f.data.at(alpha)) }));
    const all = value => order.flatMap(f => f.data.polar.rows.map(value));

    const tunnel = show.tunnel
      ? order.map(f => ({ colour: f.colour, name: f.data.name, points: tunnelLift(f.data) })).filter(d => d.points.length) : [];
    const measured = tunnel.flatMap(d => d.points).filter(([a]) => a >= ALPHA.min && a <= ALPHA.max).map(([, lift]) => lift);
    const liftAxis = { ...Graph.axis([...all(cl), ...measured], 0.5, { min: -0.5, max: 1.5, most: 7 }), format: short(1) };

    if (onScreen('lift')) {
      const { stall, after } = main.data.polar, { rows: computed } = main.data.curve;
      const zone = { left: stall.from, right: stall.to, bottom: 0.95 * stall.cl, top: 1.05 * stall.cl };
      const within = r => r.alpha >= ALPHA.min && r.alpha <= ALPHA.max;
      const ideal = { colour: 'quiet', points: computed.filter(within).map(r => [r.alpha, r.ideal]) };
      const before = { colour: 'quiet', dashed: true, points: computed.filter(r => within(r) && r.known > 0.5).map(r => [r.alpha, r.cl]) };
      const fallen = { colour: main.colour, dotted: true, points: [[stall.alpha, stall.cl], ...after.map(r => [r.alpha, r.cl])] };
      const tags = [];
      if (show.ideal) tags.push({ x: 0, y: main.data.flow.lift(0), dx: -8, dy: -6, anchor: 'end', text: 'no friction' });
      if (show.computed) tags.push({ x: ALPHA.max, y: before.points.at(-1)[1], dx: -4, dy: -8, anchor: 'end', text: 'as computed' });
      graphs.lift.draw({
        x: angleAxis, y: liftAxis,
        lines: [...(show.ideal ? [ideal] : []), ...(show.computed ? [before] : []), ...(stall.known ? [fallen] : []), ...lines(angleOf, cl)],
        marks: marks(angleOf, cl, ['good', 'close', 'stalled']), dots: tunnel, zones: show.stall && stall.known ? [zone] : [], tags,
      });
    }
    if (onScreen('drag')) {
      const most = Math.min(0.05, Math.max(0, ...all(cd)));
      const measuredDrag = tunnel.filter(d => d.name === '0012')
        .map(d => ({ colour: d.colour, points: MODEL.windTunnel.drag0012.map(([lift, drag]) => [drag, lift]) }));
      graphs.drag.draw({
        x: { ...Graph.axis([most], 0.005, { min: 0, max: 0.015, most: 5 }), format: short(4) }, y: liftAxis,
        lines: lines(cd, cl), marks: marks(cd, cl), dots: measuredDrag,
      });
    }
    if (onScreen('glide')) graphs.glide.draw({
      x: angleAxis, y: { ...Graph.axis(all(glide), 25, { min: 0, max: 50, most: 6 }), min: 0 },
      lines: lines(angleOf, glide), marks: marks(angleOf, glide),
    });
    if (onScreen('moment')) graphs.moment.draw({
      x: angleAxis, y: { ...Graph.axis(all(cm), 0.05, { min: -0.05, max: 0.05, most: 6 }), format: short(2) },
      lines: lines(angleOf, cm), marks: marks(angleOf, cm),
    });
    drawLegend(tunnel.map(d => d.name));
    drawKey();
  }

  /** What people look for first, for the selected foil. */
  function drawKey() {
    const { key, polar } = selected().data, item = (name, value, where) => node('div', {}, node('dt', {}, name), node('dd', {}, node('b', {}, value), ` ${where}`));
    $('key').hidden = !key;
    document.body.classList.toggle('keyed', Boolean(key));    // style.css makes room for it
    if (!key) return;
    $('key').replaceChildren(
      item('Best lift/drag', fixed(key.glide, 0), `at ${degrees(key.glideAlpha)}`),
      item('Lowest drag', fixed(key.cd, 4), `at Cl ${fixed(key.cdCl, 1)}`),
      key.stall ? item('Stall', degrees(key.stall.alpha), `at Cl ${fixed(key.stall.cl, 2)}`) : item('Answers end', degrees(polar.last), 'before any stall'),
      item('Zero lift', key.zeroLift === null ? `below ${degrees(ALPHA.min)}` : degrees(key.zeroLift), key.moment === null ? '' : `with Cm ${fixed(key.moment, 3)}`));
  }

  function drawLegend(measured) {
    const only = isPhone.matches ? state.graph : 'all', items = [];
    if (only === 'drag') measured = measured.filter(name => name === '0012');
    if (only === 'glide' || only === 'moment') measured = [];
    if (measured.length) {
      const own = measured.filter(name => name === '0012').length;               // tested at 6 million, the others at 9
      const re = !own ? '9' : own < measured.length ? '6 to 9' : '6';
      items.push(['ring', `wind tunnel, Reynolds ${re} million`]);
    }
    if (shownFoils().some(f => f.data.beyond)) items.push(['dashes', 'calculated only, no test data']);
    if (['all', 'lift'].includes(only) && state.show.stall && selected().data.polar.stall.known) items.push(['box', 'where stall is expected'], ['points', 'after it, a rough guide']);
    $('legend').replaceChildren(...items.map(([sign, text]) => node('span', {}, node('i', { class: sign }), text)));
  }

  // ================================================================ the operating point: picture and surface pressure
  const picture = new FlowView($('flow-picture'));
  graphs.pressure = new Graph($('graph-pressure'), { x: 'distance from the nose, percent of the chord', y: 'Cp', hover: true });

  /** Cp on one side of the foil at one distance from the nose. */
  function sideCp({ x, cp }, share, top) {
    const half = (x.length - 1) / 2, from = top ? 0 : half;
    let best = from;
    for (let i = from; i <= from + half; i++) if (Math.abs(x[i] - share) < Math.abs(x[best] - share)) best = i;
    return cp[best];
  }

  function drawPoint() {
    const { alpha, show } = state, main = selected(), f = main.data, now = f.at(alpha), upper = now.cl >= 0;
    const rough = ['stalled', 'unknown'].includes(f.condition(alpha));
    picture.draw(f.flow, {
      angle: alpha, tilt: alpha, colour: show.colour, lines: show.lines, arrows: show.arrows, fade: rough,
      wake: f.condition(alpha) === 'unknown' ? null : { from: now.attached, upper },
      transition: show.transition && !rough ? [now.xtrTop, now.xtrBottom] : null, line: cssColour(main),
    });
    const signs = { pressure: [['suction', 'low pressure'], ['push', 'high pressure']], speed: [['fast', 'fast air']], none: [] }[show.colour];
    $('colour-key').replaceChildren(...signs.map(([name, text]) => node('span', {}, node('i', { style: `background: var(--${name})` }), text)));

    const order = inDrawingOrder().map(o => ({ entry: o, surface: o.data.flow.surfacePressure(o.data.pressureAngle(alpha)) }));
    const lowest = Math.max(-10, Math.min(...order.flatMap(o => [...o.surface.cp])));
    const mine = order.at(-1).surface;
    graphs.pressure.options.read = x => [{ name: 'at', value: `${Math.round(x)}%` }, ...order.map(({ entry, surface }) => ({
      colour: entry.colour, name: entry.data.name,
      value: `${fixed(sideCp(surface, x / 100, true), 2)} top, ${fixed(sideCp(surface, x / 100, false), 2)} bottom`,
    }))];
    graphs.pressure.draw({
      x: { min: 0, max: 100, step: 20 },
      y: { ...Graph.axis([lowest], 0.5, { min: -1, max: 1, most: 5 }), max: 1, flip: true, format: short(1) },
      lines: order.map(({ entry, surface }) => ({
        colour: entry.colour, dashed: entry.data.beyond, strong: entry === main,
        points: Array.from(surface.x, (x, i) => [100 * x, surface.cp[i]]),
      })),
      tags: order.length > 1 ? [] : [
        { x: 45, y: sideCp(mine, 0.45, upper), dy: -8, text: upper ? 'top' : 'bottom' },
        { x: 45, y: sideCp(mine, 0.45, !upper), dy: 17, text: upper ? 'bottom' : 'top' }],
    });
  }

  // ================================================================ the foil table, the status line, the warning
  const CONDITIONS = {                                        // sign and word for each answer of foil.condition()
    good: ['good', 'attached'], close: ['warn', 'close to stall'],
    stalled: ['bad', 'stalled'], unknown: ['bad', 'no answer'],
  };

  function foilRow(entry) {
    const f = entry.data, now = f.at(state.alpha), sure = f.hasAnswer(state.alpha), [sign, word] = CONDITIONS[f.condition(state.alpha)];
    const current = entry === selected(), shown = isShown(entry);
    const cell = text => node('td', {}, sure ? text : '–');
    const pick = node('button', { type: 'button', class: 'pick', 'aria-pressed': String(current), title: f.beyond ? `NACA ${f.name}: ${WARNING}` : describe(f) },
      sampleOf(entry), f.name, f.beyond ? node('i', { class: 'warn' }) : '');
    const show = node('input', {
      type: 'checkbox', checked: shown, disabled: current, 'aria-label': `Show ${f.name}`,
      title: current ? 'The selected foil is always shown' : 'Show in the graphs', onchange: () => { entry.visible = !entry.visible; changed(); },
    });
    const drop = node('button', { type: 'button', class: 'drop', 'aria-label': `Remove ${f.name}`, title: 'Remove', onclick: () => removeFoil(entry) }, '×');
    const row = node('tr', { class: (current ? 'selected' : '') + (shown ? '' : ' off') },
      node('th', { class: 'name', scope: 'row' }, pick),
      node('td', { class: 'wide' }, reText(f.re)),
      cell(fixed(now.cl, 2)), cell(fixed(now.cd, 4)), cell(fixed(glide(now), 0)), node('td', { class: 'moment' }, sure ? fixed(now.cm, 3) : '–'),
      node('td', { class: 'wide' }, sure ? `${Math.round(100 * now.xtrTop)}, ${Math.round(100 * now.xtrBottom)}%` : '–'),
      node('td', { class: 'wide flow' }, node('i', { class: sign }), sign === 'good' && now.attached < 0.9 ? `separates at ${Math.round(100 * now.attached)}%` : word),
      node('td', { class: 'end' }, show, drop));
    row.addEventListener('click', e => {
      if (e.target.closest('.end') || current) return;
      state.selected = entry.id; entry.visible = true;
      changed();
    });
    return row;
  }

  /** One sentence about stall for the selected foil. */
  function statusText(f, condition) {
    const { stall, last, rows } = f.polar;
    const where = stall.known ? `near ${degrees(Math.round(stall.alpha))}, at a lift coefficient of about ${fixed(stall.cl, 1)}` : '';
    if (!rows.length) return `XFoil finds no steady flow for ${f.name} at this Reynolds number. Try a higher one.`;
    switch (condition) {
      case 'close': return `Close to stall. Real sections like ${f.name} stall ${where}.`;
      case 'stalled': return `Stalled. The air breaks away ${Math.round(100 * f.at(state.alpha).attached)}% of the way back. From here on the numbers are a rough guide.`;
      case 'unknown': return 'No answer at this angle. XFoil finds no steady flow here, so the network has nothing to go by.';
    }
    if (stall.known) return `NACA ${f.name} ${f.beyond ? 'might' : 'should'} stall ${where}.`;
    return `XFoil finds no steady flow for ${f.name} above ${degrees(last)}, so there is no stall estimate.`;
  }

  // The rows are rebuilt after every change. While one is held down it has to stay, or the click on it gets lost.
  let pressing = false;
  $('rows').addEventListener('pointerdown', () => { pressing = true; });
  for (const end of ['pointerup', 'pointercancel']) window.addEventListener(end, () => setTimeout(() => {
    if (pressing) { pressing = false; changed(); }
  }));

  function drawTable() {
    const full = state.foils.length >= MOST_FOILS, f = selected().data, condition = f.condition(state.alpha);
    if (!pressing) $('rows').replaceChildren(...state.foils.map(foilRow));
    $('foils').classList.toggle('only', state.foils.length === 1);
    $('add').disabled = $('copy-foil').disabled = full;
    $('add').title = full ? 'Six at most. Remove one first.' : '';
    $('status').replaceChildren(node('i', { class: CONDITIONS[condition][0] }), statusText(f, condition));
  }

  function drawWarning() {
    const names = [...new Set(shownFoils().filter(f => f.data.beyond).map(f => f.data.name))];
    $('warning').hidden = !names.length;
    if (names.length) $('warning').replaceChildren(node('i', { class: 'warn' }),
      node('span', {}, node('b', {}, `NACA ${names.join(', ')}: ${WARNING}.`), ` Test data here ends at ${MODEL.tested.last}.`));
  }

  $('add').addEventListener('click', () => {
    const taken = state.foils.map(f => f.data.name), next = NEXT_FOILS.find(name => !taken.includes(name)) || NEXT_FOILS[0];
    addFoil({ ...readNumber(next), re: selected().data.re });
    refresh();
    $('naca').focus(); $('naca').select();                    // ready to type another number over it
  });
  $('copy-foil').addEventListener('click', () => {
    const f = selected().data, lower = RE_STEPS.filter(re => re <= f.re / 2).at(-1), higher = RE_STEPS.find(re => re >= f.re * 2);
    addFoil({ five: f.five, camber: f.camber, position: f.position, thickness: f.thickness, re: lower || higher });
    changed();
  });

  // ================================================================ controls
  /** A slider with its value next to it, which can also be typed. Returns a function that brings both up to date. */
  function slider(range, value, { steps, get, set, show, read }) {
    const nearest = v => steps.reduce((best, x, i) => Math.abs(x - v) < Math.abs(steps[best] - v) ? i : best, 0);
    Object.assign(range, { min: 0, max: steps.length - 1, step: 1 });
    range.addEventListener('input', () => set(steps[+range.value]));
    value.addEventListener('focus', () => value.select());
    value.addEventListener('change', () => {
      const typed = read(value.value);
      if (Number.isFinite(typed)) set(clip(typed, steps[0], steps.at(-1)));
      value.value = show(get());
    });
    value.addEventListener('keydown', e => { if (e.key === 'Enter') value.blur(); });
    return () => {
      const i = nearest(get()), text = show(get());
      range.value = i;
      range.style.setProperty('--part', i / (steps.length - 1));
      range.setAttribute('aria-valuetext', text);
      if (document.activeElement !== value) value.value = text;
    };
  }
  function placeTick(tick, share, text) { tick.textContent = text; tick.style.setProperty('--at', share); }

  const updates = [slider($('alpha'), $('alpha-value'),
    { steps: span(ALPHA.min, ALPHA.max, ALPHA.step), get: () => state.alpha, set: setAlpha, show: degrees, read: plain })];

  /** One row of the shape settings. `tested` marks where the wind-tunnel data ends. */
  function lever(key, label, { steps, show, read }, tested) {
    const range = node('input', { type: 'range', id: `lever-${key}` });
    const value = node('input', { class: 'value', type: 'text', inputmode: 'decimal', 'aria-label': `${label}, typed` });
    const tick = node('span', { class: 'tick' }), track = node('div', { class: 'track' }, range, tick);
    const row = node('div', { class: 'lever', id: `row-${key}` }, node('label', { for: range.id }, label), value, track);
    if (tested) {
      const share = steps.indexOf(tested) / (steps.length - 1);
      placeTick(tick, share, `tested to ${tested}%`);
      track.style.setProperty('--tested', share);
      track.classList.add('limited');
    }
    $('levers').append(row);
    const update = slider(range, value, { steps, show, read, get: () => selected().data[key], set: v => { $('air-note').textContent = ''; reshape({ [key]: v }); } });
    updates.push(() => {
      update();
      const off = key === 'position' && !selected().data.camber;                 // no camber, no position
      range.disabled = value.disabled = off;
      row.classList.toggle('off', off);
      if (off) value.value = '–';
    });
  }
  const { camber, position, thickness } = MODEL.range, percent = v => `${v}%`, whole = text => Math.round(plain(text));
  lever('camber', 'Camber', { steps: span(...camber, 1), show: percent, read: whole }, Math.floor(MODEL.tested.last / 1000));
  lever('position', 'Camber position', { steps: span(...position, 1), show: v => `${10 * v}%`, read: text => Math.round(plain(text) / 10) });
  lever('thickness', 'Thickness', { steps: span(...thickness, 1), show: percent, read: whole }, MODEL.tested.thickness[1]);
  lever('re', 'Reynolds number', {
    steps: RE_STEPS, show: reText,
    read: text => {                                           // 3, 3m, 3 million, 500k and 500000 all work
      const v = plain(text);
      if (/m/i.test(text) || v < 100) return v * 1e6;
      return /k/i.test(text) ? v * 1e3 : v;
    },
  });

  // ---- the number field and the list of examples
  const field = $('naca'), hasMouse = matchMedia('(pointer: fine)');
  field.addEventListener('focus', () => field.select());
  field.addEventListener('input', () => {
    field.value = field.value.replace(/\D/g, '').slice(0, 5);
    const shape = field.value.length < 4 ? null : readNumber(field.value), wrong = Boolean(shape && shape.error);
    field.toggleAttribute('aria-invalid', wrong);
    if (wrong) $('naca-note').textContent = shape.error;
    else if (shape) {
      reshape(shape);
      if (!hasMouse.matches) field.blur();                    // closes the keyboard of a phone, so that the curves can be seen
    }
  });
  field.addEventListener('keydown', e => { if (e.key === 'Enter') field.blur(); });
  field.addEventListener('blur', () => { field.removeAttribute('aria-invalid'); changed(); });

  const example = name => node('option', { value: name }, NOTES[name] ? `${name}, ${NOTES[name]}` : name);
  const testedNames = [...new Set([...Object.keys(MODEL.windTunnel.summary), '0012'])].sort();
  $('known').append(node('option', { value: '' }, 'Examples'),
    node('optgroup', { label: 'With wind-tunnel data' }, ...testedNames.map(example)),
    node('optgroup', { label: `Beyond ${MODEL.tested.last}, calculated only` }, ...BEYOND_EXAMPLES.map(example)));
  $('known').addEventListener('change', () => { reshape(readNumber($('known').value)); $('known').value = ''; });

  function drawSettings() {
    const entry = selected(), f = entry.data, now = f.at(state.alpha), { stall } = f.polar;
    for (const update of updates) update();
    if (document.activeElement !== field) field.value = f.name;
    if (!field.hasAttribute('aria-invalid')) $('naca-note').textContent = describe(f);
    $('number-sample').replaceChildren(sampleOf(entry));

    // The shape with its camber line, 300 units wide and stretched to the column.
    const size = 292, height = Math.round(Math.max(44, (f.shape.t + 0.6 * f.shape.m) * size + 14)), middle = height / 2 + 0.55 * f.shape.m * size;
    const line = path(span(0, 1, 0.05).map(x => [4 + x * size, middle - f.shape.line(x).y * size]));
    $('outline').setAttribute('viewBox', `0 0 300 ${height}`);
    $('outline').innerHTML = `<path class="body" d="${outlinePath(f.shape, size, 4, middle)}" stroke="${colourOf(entry)}"/><path class="camber" d="${line}"/>`;

    $('alpha-tick').hidden = !stall.known;
    if (stall.known) placeTick($('alpha-tick'), (stall.alpha - ALPHA.min) / (ALPHA.max - ALPHA.min), 'stall');

    // What the coefficients mean for a metre of wing with this chord.
    const { chord, altitude } = state.air, air = Air.at(altitude), speed = Air.speed(f.re, chord, altitude);
    const force = 0.5 * air.density * speed ** 2 * chord, lift = force * now.cl / Air.GRAVITY, mach = speed / air.sound;
    const parts = [`Mach ${fixed(mach, 2)}${mach > 0.3 ? ', too fast for these numbers' : ''}.`];
    if (f.hasAnswer(state.alpha)) parts.push(`At ${degrees(state.alpha)} a metre of this wing ${lift < 0 ? 'is pushed down by' : 'lifts'} ${figures(Math.abs(lift))} kg and drags with ${figures(force * now.cd)} N.`);
    $('meaning').textContent = parts.join(' ');
  }

  // ---- speed, chord and altitude: another way to say what the Reynolds number is
  function setAir(part, speed = Air.speed(selected().data.re, state.air.chord, state.air.altitude)) {
    Object.assign(state.air, part);
    const re = Air.reynolds(speed, state.air.chord, state.air.altitude), low = RE_STEPS[0], high = RE_STEPS.at(-1);
    $('air-note').textContent = re < 0.995 * low || re > 1.005 * high
      ? `That would be Reynolds ${reText(re)}. The networks know ${reText(low)} to ${reText(high)}, so the speed was changed.` : '';
    reshape({ re: Math.round(clip(re, low, high) / 1000) * 1000 });
  }
  const airFields = [
    numberField($('air-speed'), { get: () => 3.6 * Air.speed(selected().data.re, state.air.chord, state.air.altitude), set: v => setAir({}, v / 3.6), show: figures, low: 0 }),
    numberField($('air-chord'), { get: () => state.air.chord, set: v => setAir({ chord: v }), show: v => minus(+v.toFixed(3)), low: 0.02, high: 20 }),
    numberField($('air-altitude'), { get: () => state.air.altitude, set: v => setAir({ altitude: v }), show: v => minus(Math.round(v)), low: 0, high: Air.HIGHEST }),
  ];
  updates.push(...airFields);

  // ---- what the graphs and the picture show
  const DISPLAY = {
    polars: [['tunnel', 'Wind-tunnel data'], ['stall', 'Expected stall'], ['computed', 'Lift as computed, before the stall correction'], ['ideal', 'Lift without friction']],
    point: [['lines', 'Streamlines'], ['arrows', 'Pressure arrows'], ['transition', 'Where the air turns turbulent']],
  };
  function drawDisplay() {
    const { show, view } = state, choose = (key, value) => { show[key] = value; changed(); };
    const parts = (DISPLAY[view] || []).map(([key, label]) => node('label', { class: 'check' },
      node('input', { type: 'checkbox', checked: show[key], onchange: e => choose(key, e.target.checked) }), label));
    if (view === 'point') {
      const options = { pressure: 'pressure', speed: 'speed', none: 'nothing' };
      parts.unshift(node('label', { class: 'check' }, 'Colour shows', node('select', { onchange: e => choose('colour', e.target.value) },
        ...Object.entries(options).map(([value, text]) => node('option', { value, selected: value === show.colour }, text)))));
    }
    $('display').replaceChildren($('display').querySelector('legend'), ...parts);
  }

  // ================================================================ views and drawing
  function openView(view) {
    state.view = document.body.dataset.view = view;
    for (const b of $('views').children) b.setAttribute('aria-pressed', String(b.dataset.view === view));
    for (const part of document.querySelectorAll('[data-in]')) part.hidden = !part.dataset.in.split(' ').includes(view);
    $('stage').hidden = !DISPLAY[view];
    drawDisplay();
    if (view === 'accuracy') drawAccuracy();
    refresh();
  }
  for (const b of $('views').children) b.addEventListener('click', () => { openView(b.dataset.view); scrollTo(0, 0); });

  function openGraph(name) {                                  // phones show one graph at a time
    state.graph = $('graphs').dataset.graph = name;
    for (const b of $('picker').children) b.setAttribute('aria-pressed', String(b.dataset.graph === name));
    changed();
  }
  for (const b of $('picker').children) b.addEventListener('click', () => openGraph(b.dataset.graph));

  let waiting = false;
  function changed() {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => { waiting = false; refresh(); });
  }
  function refresh() {
    const blank = !state.foils.length;
    document.body.classList.toggle('blank', blank);           // style.css hides the table and the sliders
    $('open-export').disabled = blank;
    if (blank || state.view !== 'polars') document.body.classList.remove('keyed');
    writeAddress();
    if (!DISPLAY[state.view]) return;                         // the search and the accuracy page do not depend on the foils
    drawWarning();
    if (blank) { drawBlank(); return; }
    if (state.view === 'polars') drawPolars(); else drawPoint();
    drawTable(); drawSettings();
  }

  // ================================================================ find a foil
  const kinds = [$('by-wing'), $('by-lift')];
  kinds.forEach((button, i) => button.addEventListener('click', () => {
    kinds.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    $('fields-wing').hidden = i === 1; $('fields-lift').hidden = i === 0;
  }));

  /** Every section in the thickness range that gives the lift with room to spare, least drag first. */
  async function search({ cl, re, thin, thick, room, beyond }) {
    const found = [], [p0, p1] = MODEL.range.position, shapes = [];
    for (let c = MODEL.range.camber[0]; c <= MODEL.range.camber[1]; c++) {
      for (let p = c ? p0 : 4; p <= (c ? p1 : 4); p++) {
        for (let t = thin; t <= Math.min(thick, thickest(c, p)); t++) shapes.push({ camber: c, position: p, thickness: t, re });
      }
    }
    let pause = performance.now();
    for (const shape of shapes) {
      if (performance.now() - pause > 30) {                   // let the page breathe
        await new Promise(done => setTimeout(done));
        pause = performance.now();
      }
      const f = new Foil(shape);
      if (f.beyond && !beyond) continue;
      const { rows, stall, last } = f.polar, k = rows.findIndex((r, i) => i > 0 && rows[i - 1].cl <= cl && r.cl >= cl);
      if (k < 1) continue;                                    // a real section does not reach this lift
      const a = rows[k - 1], b = rows[k], alpha = a.alpha + (cl - a.cl) / (b.cl - a.cl) * (b.alpha - a.alpha);
      const left = Math.min(stall.alpha, last) - alpha;       // degrees up to stall, or up to where the answers end
      if (left >= room) found.push({ f, alpha, now: f.at(alpha), room: left });
    }
    return found.sort((a, b) => a.now.cd - b.now.cd);
  }

  /** What the form asks for, or a sentence about what is wrong with it. */
  function readForm() {
    const n = id => parseFloat($(id).value), [low, high] = MODEL.range.thickness, byLift = $('fields-wing').hidden, speed = n('f-speed') / 3.6;
    const job = {
      cl: byLift ? n('f-cl') : 2 * n('f-mass') * Air.GRAVITY / (Air.at(0).density * speed ** 2 * n('f-area')),
      re: byLift ? n('f-re') * 1e6 : Air.reynolds(speed, n('f-chord'), 0),
      thin: Math.round(clip(n('f-thin'), low, high)), thick: Math.round(clip(n('f-thick'), low, high)),
      room: Math.max(0, n('f-room')), beyond: $('f-beyond').checked,
    };
    if (![job.cl, job.re, job.thin, job.thick, job.room].every(Number.isFinite)) return 'Fill in every field with a number.';
    if (job.thin > job.thick) return 'The thinnest has to be smaller than the thickest.';
    if (job.re < 0.8 * RE_STEPS[0] || job.re > 1.1 * RE_STEPS.at(-1)) {
      return `That is a Reynolds number of ${reText(job.re)}. The networks know 200 000 to 10 million, so change the speed or the chord.`;
    }
    return job;
  }

  let searches = 0;
  $('find-form').addEventListener('submit', async e => {
    e.preventDefault();
    const job = readForm(), table = document.querySelector('#find table'), mine = ++searches;
    table.hidden = true;
    if (typeof job === 'string') { $('find-note').textContent = job; return; }
    $('find-note').textContent = 'Checking every number …';
    const found = await search(job);
    if (mine !== searches) return;                            // a newer search has started

    const need = `The wing needs a lift coefficient of ${fixed(job.cl, 2)} at Reynolds number ${reText(job.re)}.`;
    if (!found.length) {
      $('find-note').textContent = `${need} No section between ${job.thin}% and ${job.thick}% does that with ${job.room}° to spare. `
        + 'Try less room before stall, more wing area or more speed.';
      return;
    }
    $('find-note').textContent = `${need} ${found.length} ${found.length === 1 ? 'section' : 'sections'} can do it. Least drag first.`;
    const best = found.slice(0, 10), tested = found.find(m => m.f.tunnel);
    if (tested && !best.includes(tested)) best.push(tested);  // always one with wind-tunnel data, if any fits
    $('matches').replaceChildren(...best.map(m => matchRow(m, job)));
    table.hidden = false;
  });

  function matchRow({ f, alpha, now, room }, job) {
    const thumb = drawing('0 0 64 26', '', `<path d="${outlinePath(f.shape, 60, 2, 15)}"/>`);
    const tag = f.tunnel ? node('small', {}, 'wind-tunnel data') : f.beyond ? node('small', { class: 'amber', title: WARNING }, 'calculated only') : '';
    const row = node('tr', {},
      node('th', { class: 'name', scope: 'row' }, thumb, f.name, tag),
      ...[degrees(alpha), fixed(now.cd, 4), fixed(job.cl / now.cd, 0)].map(text => node('td', {}, text)),
      node('td', { class: 'wide' }, fixed(now.cm, 3)), node('td', {}, `${Math.floor(room)}°`),
      node('td', { class: 'end' }, node('button', { type: 'button' }, 'Open')));
    row.addEventListener('click', () => {
      const re = clip(Math.round(job.re / 1e4) * 1e4, RE_STEPS[0], RE_STEPS.at(-1));
      const shape = { five: f.five, camber: f.camber, position: f.position, thickness: f.thickness, re };
      if (state.foils.length < MOST_FOILS) addFoil(shape); else reshape(shape);
      setAlpha(alpha);
      openView('polars'); scrollTo(0, 0);
    });
    return row;
  }

  // ================================================================ export
  $('open-export').addEventListener('click', () => {
    const f = selected().data, foils = shownFoils().map(o => o.data), name = `naca${f.name}`;
    const chord = node('input', { type: 'number', min: '1', value: '1000', 'aria-label': 'Chord in millimetres' });
    const mm = () => Math.max(1, parseFloat(chord.value) || 1000);
    const item = (title, text, buttons) => node('li', {},
      node('div', {}, node('b', {}, title), node('p', {}, ...text)),
      node('div', { class: 'buttons' }, ...Object.entries(buttons).map(([label, job]) => node('button', { type: 'button', onclick: job }, label))));

    $('export-title').textContent = `Export NACA ${f.name}`;
    $('export-note').replaceChildren(...(f.beyond ? [node('i', { class: 'warn' }), node('span', {}, `NACA ${f.name}: ${WARNING}. The polar, the table and the picture say so too.`)] : []));
    $('exports').replaceChildren(
      item('Outline for XFLR5 and XFOIL', ['The .dat file. Open this one first.'],
        { Save: () => save(Files.outline(f), `${name}.dat`), Copy: () => copy(Files.outline(f)) }),
      item('Polar for XFLR5', [`At Reynolds ${reText(f.re)}. In XFLR5: Polars, Import XFoil Polar.`],
        { Save: () => save(Files.polar(f), `${name}_Re${(f.re / 1e6).toFixed(3)}.txt`) }),
      item('Points for CAD', ['One x y z per line, chord ', chord, ' mm. In SolidWorks: Curve Through XYZ Points.'],
        { Save: () => save(Files.points(f, mm()), `${name}_${Math.round(mm())}mm.txt`), Copy: () => copy(Files.points(f, mm())) }),
      item('Table', [`Every angle, ${foils.length === 1 ? 'this foil' : `the ${foils.length} foils in the graphs`}. For Excel or Python.`],
        { Save: () => save(Files.table(foils), `naca${foils.map(o => o.name).join('_')}.csv`), Copy: () => copy(Files.table(foils, '\t')) }),
      item('Picture of the flow', [`At ${degrees(state.alpha)}, as a PNG.`], { Save: savePicture }));
    $('export').showModal();
  });
  $('export').addEventListener('click', e => { if (e.target === $('export')) $('export').close(); });

  function savePicture() {
    const main = selected(), f = main.data, now = f.at(state.alpha), { colour, arrows } = state.show;
    const options = { angle: state.alpha, tilt: state.alpha, wake: { from: now.attached, upper: now.cl >= 0 }, colour: colour === 'none' ? 'pressure' : colour, lines: true, arrows, line: cssColour(main) };
    const numbers = f.hasAnswer(state.alpha) ? `, Cl ${fixed(now.cl, 2)}, Cd ${fixed(now.cd, 4)}, Cm ${fixed(now.cm, 3)}` : '';
    const notes = [`${degrees(state.alpha)}, Reynolds number ${reText(f.re)}${numbers}`];
    if (f.beyond) notes.push(`${WARNING[0].toUpperCase()}${WARNING.slice(1)}.`);
    picture.snapshot(f.flow, options, `NACA ${f.name}`, notes).toBlob(blob => save(blob, `naca${f.name}_${state.alpha}deg.png`), 'image/png');
  }

  // ================================================================ accuracy (its words and numbers come from src/export_web.py)
  let accuracyDrawn = false;
  function drawAccuracy() {
    if (accuracyDrawn) return;
    accuracyDrawn = true;
    const { trust, windTunnel } = MODEL;
    $('trust-intro').textContent = trust.intro; $('trust-beyond').textContent = trust.beyond;
    $('cap-measured').textContent = trust.pressureCaption; $('cap-clmax').textContent = trust.clmaxCaption;
    $('facts').replaceChildren(...trust.facts.map(([value, text]) => node('div', {}, node('dt', {}, value), node('dd', {}, text))));
    $('limits').replaceChildren(...trust.limits.map(text => node('li', {}, text)));

    const foil = new Foil({ camber: 0, position: 4, thickness: 12, re: 2.88e6 }), { x, cp } = foil.flow.surfacePressure(foil.pressureAngle(10));
    const top = Array.from(x, (v, i) => [100 * v, cp[i]]).slice(0, (x.length + 1) / 2), tenth = v => v.toFixed(1);
    new Graph($('graph-measured'), { title: 'Good: surface pressure', x: 'distance from the nose, percent of the chord', y: 'Cp' }).draw({
      x: { min: 0, max: 100, step: 20 }, y: { min: -6, max: 1, step: 1, flip: true, format: minus },
      lines: [{ colour: 0, strong: true, points: top }], dots: [{ colour: 'quiet', points: windTunnel.pressure0012.map(([a, b]) => [100 * a, b]) }],
    });
    new Graph($('graph-clmax'), { title: 'Maximum lift, before and after the correction', x: 'measured', y: 'this page' }).draw({
      x: { min: 0.8, max: 2, step: 0.2, format: tenth }, y: { min: 0.8, max: 2.2, step: 0.2, format: tenth },
      lines: [{ colour: 'quiet', points: [[0.8, 0.8], [2, 2]] }], dots: [{ colour: 'quiet', points: trust.clmax.map(([, tunnel, computed]) => [tunnel, computed]) }, { colour: 0, points: trust.clmax.map(([, tunnel, , corrected]) => [tunnel, corrected]) }],
      tags: [{ x: 1.8, y: 1.8, dx: 6, dy: 14, text: 'equal' }],
    });
  }

  // ================================================================ start
  const root = document.documentElement, darkSystem = matchMedia('(prefers-color-scheme: dark)');
  $('theme').addEventListener('click', () => {
    const now = root.dataset.theme || (darkSystem.matches ? 'dark' : 'light');
    root.dataset.theme = now === 'dark' ? 'light' : 'dark';
  });
  const recolour = () => { picture.colours(); changed(); };
  darkSystem.addEventListener('change', recolour);
  new MutationObserver(recolour).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  isPhone.addEventListener('change', changed);
  window.addEventListener('hashchange', () => { if (readAddress()) openView(state.view); });

  // If this page is open inside Claude and gets an update, carry the settings over.
  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(() => ({ hash: location.hash }));
  if (hot && hot.data && hot.data.hash && !location.hash) replaceAddress(hot.data.hash);

  readAddress();                                              // a shared link brings its foils, any other page is blank
  openGraph(state.graph);
  openView(state.view);

  // First-time visitors are greeted with a picture of the real thing: NACA 4412 at 8 degrees.
  function drawPicture(host) {
    const { flow } = new Foil({ camber: 4, position: 4, thickness: 12, re: START.re });
    new FlowView(host).draw(flow, { angle: 8, tilt: 8, colour: 'pressure', lines: true, line: cssColour({ colour: 0 }) });
  }
  // On a blank page the tour has nothing to show. It borrows a foil after the first step and gives it back at the end.
  function borrowFoil() {
    if (state.foils.length) return;
    addFoil({ ...readNumber(TOUR_FOIL), re: START.re });
    state.borrowed = true;
    refresh();
  }
  function giveBackFoil() {
    if (!state.borrowed) return;
    state.borrowed = false;
    if (state.foils.length === 1) { state.foils = []; state.alpha = START.alpha; }          // unless the visitor added some
    refresh();
  }
  /** On a blank page the cursor waits in the number field. Not on touch screens, where that opens the keyboard. */
  function startTyping() {
    if (!state.foils.length && DISPLAY[state.view] && hasMouse.matches) field.focus({ preventScroll: true });
  }
  const tour = new Tour({ view: () => state.view, openView, drawPicture, borrowFoil, giveBackFoil, closed: startTyping });
  if (!tour.greet()) startTyping();
})();
