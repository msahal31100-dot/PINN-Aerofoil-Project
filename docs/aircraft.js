/* The aircraft and its wing: the fields that describe it, which the search, the wing and the simulation share, and the Wing tab.
 *
 *   const hangar = new Hangar(lab);
 *   hangar.craft()         the Aircraft of wing.js for the current numbers and the selected foil, worked out once per change
 *   hangar.fields(host, names)    puts fields for these numbers into the page, and keeps them up to date
 *   new WingTab(lab, hangar).draw()
 *
 * lab holds what app.js shares: state, selected(), changed(), reshape() and so on.
 */
(function (root) {
  'use strict';
  const { $, node, clip, minus, fixed, figures, thousands, degrees, numberField } = root.Page;
  const KNOT = 1.852;                                          // km/h

  const plain = digits => v => minus(+v.toFixed(digits));
  /** Every number of an aircraft: its label, unit, limits and how it is written. `get` and `set` where it is not stored as it is shown. */
  const NUMBERS = {
    mass: { label: 'Weight', unit: 'kg', low: 0.1, high: 500000, show: figures },
    speed: { label: 'Speed', unit: 'km/h', low: 5, high: 700, show: plain(0) },
    altitude: { label: 'Altitude', unit: 'm', low: 0, high: 11000, show: plain(0) },
    span: { label: 'Span', unit: 'm', low: 0.2, high: 100, show: plain(2) },
    root: { label: 'Chord', unit: 'm', low: 0.03, high: 20, show: plain(3) },
    tip: { label: 'Chord at the tip', unit: 'm', low: 0.02, high: 20, show: plain(3) },
    mean: {
      label: 'Chord', unit: 'm', low: 0.03, high: 20, show: plain(3),
      get: a => a.straight * a.root + (1 - a.straight) * (a.root + a.tip) / 2,
      set: (a, v) => { const scale = v / NUMBERS.mean.get(a); a.root *= scale; a.tip *= scale; },
    },
    straight: { label: 'Straight part', unit: '%', low: 0, high: 95, show: plain(0), get: a => 100 * a.straight, set: (a, v) => { a.straight = v / 100; }, title: 'Share of the half span over which the chord stays the same, before the wing tapers' },
    washout: { label: 'Washout', unit: '°', low: -5, high: 10, show: plain(1), title: 'How far the wing tip is turned nose down' },
    rest: { label: 'Drag of the rest', unit: 'm²', low: 0, high: 50, show: plain(3), title: 'Drag area of the fuselage, tail and wheels: drag divided by dynamic pressure. A light aircraft has 0.3 to 0.6 m²' },
  };

  class Hangar {
    constructor(lab) {
      this.lab = lab;
      this.updates = [];
      this.fields($('aircraft-fields'), ['mass', 'speed', 'span', 'altitude', 'root', 'tip']);
      this.fields($('aircraft-details'), ['straight', 'washout', 'rest']);
      this.fields($('fields-wing'), ['mass', 'speed', 'span', 'mean', 'altitude']);
      const pick = $('aircraft-pick');
      pick.append(node('option', { value: '' }, 'Your own aircraft'), node('optgroup', { label: 'Examples' }, ...root.AIRCRAFT.map((a, i) => node('option', { value: i }, a.name))));
      pick.addEventListener('change', () => { if (pick.value) this.load(root.AIRCRAFT[pick.value]); });
    }

    fields(host, names) {
      for (const name of names) {
        const { label, unit, low, high, show, title, get = a => a[name], set = (a, v) => { a[name] = v; } } = NUMBERS[name];
        const input = node('input', { type: 'text', inputmode: 'decimal' });
        host.append(node('label', { title }, `${label} `, node('span', {}, input, unit)));
        this.updates.push(numberField(input, {
          low, high, show, get: () => get(this.lab.state.aircraft),
          set: v => { const a = { ...this.lab.state.aircraft }; set(a, v); this.change(a); },
        }));
      }
    }

    /** New numbers. A name stays only as long as they are those of the example. */
    change(aircraft) {
      const example = root.AIRCRAFT.find(a => a.name === aircraft.name);
      if (example && Object.keys(NUMBERS).some(key => key in example && key !== 'speed' && key !== 'altitude' && example[key] !== aircraft[key])) aircraft.name = '';
      this.lab.state.aircraft = aircraft;
      this.lab.changed();
    }

    /** Take an example, with its airfoil. */
    load({ note, foil, ...aircraft }) {
      this.lab.state.aircraft = aircraft;
      if (foil || !this.lab.state.foils.length) this.lab.reshape(root.readNumber(foil || '2412'));
      this.lab.changed();
    }

    update() {
      for (const update of this.updates) update();
      const at = root.AIRCRAFT.findIndex(a => a.name === this.lab.state.aircraft.name);
      $('aircraft-pick').value = at < 0 ? '' : String(at);
    }

    craft() {
      const { name, speed, ...plan } = this.lab.state.aircraft, foil = this.lab.selected().data, key = JSON.stringify([plan, foil.name]);
      if (this.key !== key) { this.key = key; this.kept = new root.Aircraft(plan, foil); }
      return this.kept;
    }

    /** What is wrong with these numbers, as a sentence, or ''. */
    problem(craft, speed) {
      const { stall, wing } = craft, reynolds = v => v * wing.chord / wing.air.viscosity;
      if (speed < stall.speed) return `Too slow. At ${Math.round(3.6 * speed)} km/h this wing cannot carry ${figures(craft.mass)} kg. It stalls at ${Math.ceil(3.6 * stall.speed)} km/h.`;
      if (speed / wing.air.sound > 0.3) return `Mach ${fixed(speed / wing.air.sound, 2)}. These numbers leave out compressibility, so stay below Mach 0.3.`;
      if (reynolds(speed) < 1.9e5) return `Reynolds number ${thousands(1000 * Math.round(reynolds(speed) / 1000))}. The networks start at 200\u00a0000, so the numbers are a rough guide for so small a wing.`;
      if (reynolds(speed) > 1.05e7) return `Reynolds number ${fixed(reynolds(speed) / 1e6, 0)} million. The networks end at 10 million, and the numbers from there are used.`;
      return '';
    }
  }

  // ================================================================ the Wing tab
  class WingTab {
    constructor(lab, hangar) {
      Object.assign(this, { lab, hangar });
      $('aircraft-offers').append(...root.AIRCRAFT.map(a => node('button', { type: 'button', onclick: () => hangar.load(a) }, node('b', {}, a.name), node('span', {}, a.note))));
      new ResizeObserver(() => { if (this.craft) this.drawPlan(...this.planned); }).observe($('plan'));
      this.span = new root.Graph($('graph-span'), { title: 'Lift along the span', x: 'from the middle to the tip, percent of the half span', y: 'Cl', hover: true });
      this.drag = new root.Graph($('graph-speed'), {
        title: 'Drag in level flight', x: 'speed, km/h', y: 'N', pick: v => { hangar.change({ ...lab.state.aircraft, speed: Math.round(v) }); }, read: v => this.readDrag(v),
      });
    }

    draw() {
      const { state } = this.lab, craft = this.hangar.craft(), speed = state.aircraft.speed / 3.6, level = craft.level(speed), { stall, wing } = craft;
      const now = level && wing.at(level.alpha, speed), atStall = wing.at(stall.alpha, stall.speed);
      this.craft = craft;
      $('aircraft-note').textContent = this.hangar.problem(craft, speed);
      this.planned = [craft, now || atStall];
      this.drawPlan(...this.planned);
      this.drawFacts(craft, level, speed);
      this.drawSpan(now, atStall);
      this.drawDrag(craft, level);
    }

    /** The wing from above, to scale, with the lift of every strip over it. */
    drawPlan({ wing, stall }, now) {
      const svg = $('plan').querySelector('svg'), W = svg.clientWidth, H = svg.clientHeight, FOOT = 44;
      if (!W || !H) return;
      const hump = Math.min(70, 0.36 * H), room = H - hump - FOOT, reach = Math.min(W / 2 - 16, room / wing.root * wing.span / 2), scale = 2 * reach / wing.span;
      const X = y => W / 2 + y * reach, depth = wing.root * scale, top = hump + Math.max(0, (room - depth) / 2), quarter = top + 10 + depth / 4, chord = y => wing.chordAt(Math.abs(y)) * scale;
      const strips = [...now.strips].sort((a, b) => a.y - b.y), load = strips.map(s => [s.y, s.cl * s.chord]), most = Math.max(...load.map(l => l[1]));
      const curve = [[-1, 0], ...load.map(([y, l]) => [-y, l]).reverse(), ...load, [1, 0]].map(([y, l]) => `${X(y).toFixed(1)} ${(top - Math.max(0, l) / most * (hump - 6)).toFixed(1)}`).join('L');
      const edges = [-1, -wing.straight, wing.straight, 1], front = edges.map(y => `${X(y).toFixed(1)} ${(quarter - chord(y) / 4).toFixed(1)}`), back = edges.map(y => `${X(y).toFixed(1)} ${(quarter + 0.75 * chord(y)).toFixed(1)}`).reverse();
      const from = Math.max(0, stall.firstAt - 0.13), to = Math.min(1, stall.firstAt + 0.13);
      const patch = side => { const at = [from, to].map(y => side * y); return `<path class="gives" d="M${at.map(y => `${X(y).toFixed(1)} ${(quarter - chord(y) / 4).toFixed(1)}`).join('L')}L${[...at].reverse().map(y => `${X(y).toFixed(1)} ${(quarter + 0.75 * chord(y)).toFixed(1)}`).join('L')}Z"/>`; };
      const words = (text, x, y, anchor = 'middle') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}">${text}</text>`, metres = v => `${plain(2)(v)} m`;
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.innerHTML = `<path class="load" d="M${curve}Z"/><path class="load-line" d="M${curve}"/><path class="body" d="M${[...front, ...back].join('L')}Z" stroke="${this.lab.colourOf(this.lab.selected())}"/>${patch(1)}${patch(-1)}`
        + words(`chord ${metres(wing.root)}, tip ${metres(wing.tip)}, span ${metres(wing.span)}`, W / 2, Math.min(H - 5, quarter + 0.75 * depth + 22));
      const where = stall.firstAt < 0.3 ? 'in the middle' : stall.firstAt < 0.6 ? 'halfway out' : 'near the tips';
      $('plan-note').textContent = `${plain(1)(wing.area)} m², aspect ratio ${plain(1)(wing.aspect)}, ${figures(this.lab.state.aircraft.mass / wing.area)} kg/m². The stall begins ${where} (amber)`
        + `${stall.firstAt < 0.6 ? ', so the ailerons keep working for longer.' : ', where the ailerons are. More washout or a wider tip moves it inwards.'}`;
    }

    drawFacts(craft, level, speed) {
      const { stall, sweep, weight } = craft, kmh = v => `${Math.round(3.6 * v)} km/h`, knots = v => `${Math.round(3.6 * v / KNOT)} knots`;
      const row = (name, value, more) => node('div', {}, node('dt', {}, name), node('dd', {}, node('b', {}, value), more ? ` ${more}` : ''));
      const share = part => `${Math.round(100 * part / level.drag)}%`;
      const rows = [row('Stall speed', kmh(stall.speed), `or ${knots(stall.speed)}, at ${degrees(stall.alpha)}`)];
      if (level) rows.push(
        row(`At ${kmh(speed)}`, degrees(level.alpha), `angle of attack, Cl ${fixed(level.CL, 2)}`),
        row('Drag', `${figures(level.drag)} N`, `${share(level.induced)} from making lift, ${share(level.profile)} wing surface, ${share(level.rest)} the rest`),
        row('Power needed', level.power < 1000 ? `${figures(level.power)} W` : `${figures(level.power / 1000)} kW`, 'in the air, without propeller losses'),
        row('Pull until it stalls', `${fixed(level.most, 1)} g`, 'at this speed'));
      rows.push(
        row('Best glide', `${fixed(sweep.glide.glide, 1)} to 1`, `at ${kmh(sweep.glide.speed)} and ${degrees(sweep.glide.alpha)}`),
        row('Slowest sinking', `${fixed(sweep.sink.power / weight, 2)} m/s`, `at ${kmh(sweep.sink.speed)}, engine off`));
      $('wing-facts').replaceChildren(...rows);
    }

    drawSpan(now, atStall) {
      const line = strips => [...strips].sort((a, b) => a.y - b.y).map(s => [100 * s.y, s.cl]), limit = [...(now || atStall).strips].sort((a, b) => a.y - b.y).map(s => [100 * s.y, s.limit]);
      const lines = [{ points: limit, colour: 'quiet' }, { points: line(atStall.strips), colour: 0, dashed: true }], tags = [{ x: 50, y: limit[Math.floor(limit.length / 2)][1], text: 'most the airfoil can give', dy: -7, anchor: 'middle' }];
      const middle = points => points.reduce((a, b) => Math.abs(b[0] - 22) < Math.abs(a[0] - 22) ? b : a);
      tags.push({ x: 22, y: middle(lines[1].points)[1], text: 'at the stall', dy: 18, anchor: 'middle' });
      if (now) { lines.push({ points: line(now.strips), colour: 0, strong: true }); tags.push({ x: 22, y: middle(lines[2].points)[1], text: 'in level flight', dy: -9, anchor: 'middle' }); }
      this.span.options.read = v => [{ name: 'at', value: `${Math.round(v)}% of the half span` }, ...(now ? [['level flight', now]] : []).concat([['stall', atStall]]).map(([name, w]) => {
        const s = w.strips.reduce((a, b) => Math.abs(b.y - v / 100) < Math.abs(a.y - v / 100) ? b : a);
        return { colour: 0, name, value: `Cl ${fixed(s.cl, 2)} of ${fixed(s.limit, 2)}` };
      })];
      this.span.draw({ x: { min: 0, max: 100, step: 20 }, y: { ...root.Graph.axis(limit.map(p => p[1]), 0.5, { min: 0, max: 1.5, most: 4 }), min: 0, format: plain(1) }, lines, tags });
    }

    drawDrag(craft, level) {
      const { rows, glide } = craft.sweep, part = value => rows.map(r => [3.6 * r.speed, value(r)]), last = rows.at(-1), end = 3.6 * last.speed;
      const top = Math.max(...rows.map(r => r.drag)), tags = [], ends = [['all of it', r => r.drag], ['from making lift', r => r.induced], ['wing surface', r => r.profile], ['the rest', r => r.rest]];
      const y = root.Graph.axis([top], 10 ** Math.floor(Math.log10(top)) / 2, { min: 0, max: 0, most: 5 });
      tags.push({ x: 3.6 * glide.speed, y: glide.drag, text: 'best glide', dy: 20, anchor: 'middle' });
      const x = root.Graph.axis([end], 50, { min: Math.floor(3.6 * rows[0].speed / 25) * 25, max: end, most: 6 });
      this.drag.draw({
        x: { ...x, max: end, format: v => minus(Math.round(v)) }, y: { ...y, format: v => v >= 1000 ? thousands(v) : plain(3)(v) },
        lines: ends.map(([, value], i) => ({ points: part(value), colour: i ? [0, 1, 2, 'quiet'][i] : 0, strong: !i, dashed: false })),
        marks: [{ x: 3.6 * glide.speed, y: glide.drag, colour: 'quiet' }, ...(level ? [{ x: 3.6 * level.speed, y: level.drag, colour: 0, strong: true }] : [])],
        // The rest of the drag climbs so steeply that its name stands under the line, further left.
        tags: [...tags, ...ends.slice(1, 3).map(([text, value]) => ({ x: end, y: value(last), text, dx: -4, dy: -6, anchor: 'end' })), { x: 3.6 * rows[46].speed, y: rows[46].rest, text: 'the rest', dx: 8, dy: 12, anchor: 'start' }],
      });
    }

    readDrag(v) {
      const r = this.craft.level(v / 3.6);
      if (!r) return [{ name: 'at', value: `${Math.round(v)} km/h` }, { name: 'below the', value: 'stall speed' }];
      return [{ name: 'at', value: `${Math.round(v)} km/h` }, { colour: 0, name: 'drag', value: `${figures(r.drag)} N` }, { colour: 1, name: 'from making lift', value: `${figures(r.induced)} N` },
        { colour: 2, name: 'wing surface', value: `${figures(r.profile)} N` }, { colour: 'quiet', name: 'the rest', value: `${figures(r.rest)} N` }, { name: 'glide', value: `${fixed(r.glide, 1)} to 1` }];
    }
  }

  Object.assign(root, { Hangar, WingTab });
})(window);
