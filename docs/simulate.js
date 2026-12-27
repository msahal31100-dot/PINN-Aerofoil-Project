/* The Simulate tab: pick or build a scenario, play it, and read what happened. The maths is in flight.js.
 *
 *   const tab = new FlyTab(lab, hangar);
 *   tab.draw()                  brings the whole tab up to date, called after every change
 *   tab.open(scenario)          one of SCENARIOS, or one the visitor has saved
 *   FlyTab.write(state), FlyTab.read(text, ...)    the scenario as a short text for the address, and back
 *
 * state.fly is the open scenario: { name, text, mode: 'flight' or 'tunnel', duration, rate, events, graphs } and in a tunnel
 * also { speed, altitude, chord, alpha }. In flight those come from the aircraft. Speeds are in km/h here, in m/s in flight.js.
 */
(function (root) {
  'use strict';
  const { $, node, clip, minus, fixed, figures, thousands, degrees, plain: read, numberField, toast, copy } = root.Page;
  const plain = digits => v => minus(+v.toFixed(digits));

  // What can happen. phrase and link make a sentence: At 2 s [the engine goes to] 0 % [within] 1 s.
  const KINDS = {
    angle: { letter: 'a', in: ['flight', 'tunnel'], phrase: 'the angle of attack goes to', unit: '°', link: 'within', low: -12, high: 30, fresh: { to: 10, over: 2 } },
    engine: { letter: 'e', in: ['flight'], phrase: 'the engine goes to', unit: '%', link: 'within', low: 0, high: 400, fresh: { to: 0, over: 1 } },
    gust: { letter: 'g', in: ['flight', 'tunnel'], phrase: 'a gust rises with', unit: 'm/s', link: 'and lasts', low: -40, high: 40, fresh: { to: 10, over: 1 } },
    wind: { letter: 'w', in: ['flight'], phrase: 'the headwind goes to', unit: 'm/s', link: 'within', low: -40, high: 40, fresh: { to: 10, over: 3 } },
    drop: { letter: 'd', in: ['flight'], phrase: 'the aircraft drops', unit: 'kg', link: '', low: 0, high: 400000, fresh: { to: 0, over: 0 } },
    speed: { letter: 's', in: ['tunnel'], phrase: 'the wind goes to', unit: 'km/h', link: 'within', low: 5, high: 400, fresh: { to: 100, over: 2 } },
  };

  // What the graphs can show, with a short name for phones. `limit` draws a grey line, for example where the stall is.
  const CHANNELS = {
    alpha: { title: 'Angle of attack, °', short: 'Angle', value: r => r.alpha, digits: 1, limit: tab => ['stall', tab.stallAngle], least: 4 },
    speed: { title: 'Speed, km/h', short: 'Speed', value: r => 3.6 * r.speed, digits: 0, limit: tab => tab.flying ? ['stall speed', 3.6 * tab.hangar.craft().stall.speed] : null, least: 20 },
    height: { title: 'Height gained, m', short: 'Height', value: r => r.height, digits: 1, flight: true, least: 5 },
    load: { title: 'Load factor, g', short: 'Load', value: r => r.load, digits: 2, flight: true, least: 0.5 },
    CL: { title: 'Lift coefficient', short: 'Cl', value: r => r.CL, digits: 2, least: 0.2 },
    CD: { title: 'Drag coefficient', short: 'Cd', value: r => r.CD, digits: 4, least: 0.01 },
    glide: { title: 'Lift / drag', short: 'Cl/Cd', value: r => r.glide, digits: 1, least: 5 },
    lift: { title: 'Lift, N', short: 'Lift', value: r => r.lift, digits: 0, least: 1 },
    drag: { title: 'Drag, N', short: 'Drag', value: r => r.drag, digits: 1, least: 0.5 },
    stalled: { title: 'Stalled part of the wing, %', short: 'Stall', value: r => 100 * r.stalled, digits: 0, flight: true, least: 100 },
    climb: { title: 'Climb, m/s', short: 'Climb', value: r => r.climb, digits: 1, flight: true, least: 2 },
    pitch: { title: 'Nose above the horizon, °', short: 'Nose', value: r => r.pitch, digits: 1, flight: true, least: 4 },
    path: { title: 'Path above the horizon, °', short: 'Slope', value: r => r.path, digits: 1, flight: true, least: 4 },
    distance: { title: 'Distance, m', short: 'Way', value: r => r.distance, digits: 0, flight: true, least: 10 },
    thrust: { title: 'Propeller pull, N', short: 'Pull', value: r => r.thrust, digits: 0, flight: true, least: 1 },
    power: { title: 'Power, kW', short: 'Power', value: r => r.power / 1000, digits: 2, flight: true, least: 0.1 },
    gust: { title: 'Gust, m/s', short: 'Gust', value: r => r.gust, digits: 1, least: 2 },
  };
  const GRAPHS = { flight: ['alpha', 'speed', 'height', 'load'], tunnel: ['alpha', 'CL', 'CD', 'lift'] };
  const STORE = 'naca-airfoil-lab scenarios';

  /** A round axis around some values, at least `least` high. */
  function axisFor(values, least) {
    let low = Math.min(...values), high = Math.max(...values);
    if (high - low < least) { const middle = (low + high) / 2; low = middle - least / 2; high = middle + least / 2; }
    const rough = (high - low) / 3.2, size = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 5, 10].map(n => n * size).find(s => s >= rough);
    const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    return { min: Math.floor(low / step + 1e-6) * step, max: Math.ceil(high / step - 1e-6) * step, step, format: v => Math.abs(v) >= 1000 ? thousands(v) : minus(+v.toFixed(digits)) };
  }

  class FlyTab {
    constructor(lab, hangar) {
      Object.assign(this, { lab, hangar, time: 0, playing: false });
      this.picture = new root.FlowView($('fly-picture'));
      this.path = new root.Graph($('fly-path'), { title: ' ', hover: true, read: () => null });
      this.glyph = this.path.plot.appendChild(node('div', { id: 'glyph', hidden: true }));
      this.strips = [...document.querySelectorAll('#fly .strip')].map((host, i) => {
        const pick = node('select', { 'aria-label': 'What this graph shows', onchange: () => { this.fly.graphs[i] = pick.value; this.change(); } });
        const graph = new root.Graph(host, { title: 'Graph over time', head: pick, x: '', y: '', pick: t => { this.pause(); this.go(t); }, read: t => this.readAt(t, i) });
        return { pick, graph };
      });
      this.openGraph('path');
      $('scenario-offers').append(
        ...root.SCENARIOS.map(s => this.offer(s.name, s.text, () => this.open(s))),
        this.offer('Start from scratch', 'Your aircraft in level flight. Add what should happen to it.', () => this.open({ name: '', text: '', mode: 'flight', duration: 15, rate: 1, events: [] })));

      // ---- the player
      $('play').addEventListener('click', () => this.playing ? this.pause() : this.play());
      $('fly-slider').addEventListener('input', () => { this.pause(); this.go(+$('fly-slider').value); });
      $('fly-rate').addEventListener('change', () => { this.fly.rate = +$('fly-rate').value; });
      document.addEventListener('keydown', e => {
        if (e.key !== ' ' || lab.state.view !== 'fly' || !this.fly || e.target.closest('button, input, select, dialog, summary, a')) return;
        e.preventDefault();
        $('play').click();
      });

      // ---- the scenario
      $('scenario-pick').addEventListener('change', () => {
        const [kind, i] = $('scenario-pick').value.split(' ');
        if (kind === 'ready') this.open(root.SCENARIOS[i]); else if (kind === 'own') this.open(this.saved()[i]);
      });
      $('scenario-save').addEventListener('click', () => { $('scenario-name').value = this.fly.name; $('naming').showModal(); $('scenario-name').select(); });
      $('scenario-keep').addEventListener('click', () => this.keep());
      $('scenario-name').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); this.keep(); } });
      $('naming').addEventListener('click', e => { if (e.target === $('naming')) $('naming').close(); });
      $('scenario-link').addEventListener('click', () => copy(lab.link(), 'Copied a link to this scenario.'));
      $('scenario-delete').addEventListener('click', () => {
        const name = this.fly.name;
        this.store(this.saved().filter(s => s.name !== name));
        this.fly.name = ''; this.change(); toast(`Deleted ${name}.`);
      });
      $('in-flight').addEventListener('click', () => this.setMode('flight'));
      $('in-tunnel').addEventListener('click', () => this.setMode('tunnel'));
      $('event-add').addEventListener('change', () => { this.add($('event-add').value); $('event-add').value = ''; });
      this.updates = [
        numberField($('fly-duration'), { low: 1, high: 300, get: () => this.fly ? this.fly.duration : 0, set: v => { this.fly.duration = v; this.change(); }, show: plain(1) }),
        ...[['speed', 'Wind speed', 'km/h', 5, 400, 0], ['chord', 'Chord', 'm', 0.03, 20, 3], ['alpha', 'Angle at the start', '°', -12, 30, 1], ['altitude', 'Altitude', 'm', 0, 11000, 0]].map(([key, label, unit, low, high, digits]) => {
          const input = node('input', { type: 'text', inputmode: 'decimal' });
          $('tunnel-fields').append(node('label', {}, `${label} `, node('span', {}, input, unit)));
          return numberField(input, { low, high, get: () => this.fly && this.fly.mode === 'tunnel' ? this.fly[key] : 0, set: v => { this.fly[key] = v; this.change(); }, show: plain(digits) });
        })];
    }

    get fly() { return this.lab.state.fly; }
    get flying() { return this.fly.mode === 'flight'; }
    /** Phones show one graph at a time: the path, or one of the four over time. */
    openGraph(name) { $('fly').dataset.graph = name; this.drawPicker(); }
    drawPicker() {
      if (!this.fly) return;
      const names = [['path', this.flying ? 'Path' : 'Curve'], ...this.fly.graphs.map((key, i) => [String(i), CHANNELS[key].short])];
      $('fly-picker').replaceChildren(...names.map(([name, text]) => node('button', { type: 'button', 'aria-pressed': String($('fly').dataset.graph === name), onclick: () => this.openGraph(name) }, text)));
    }

    offer(name, text, onclick) { return node('button', { type: 'button', onclick }, node('b', {}, name), node('span', {}, text)); }

    // ================================================================ scenarios
    open(scenario) {
      const { state } = this.lab, { aircraft, foil, speed, altitude, ...rest } = structuredClone(scenario);
      state.borrowed = false;                                  // picked during the tour, so it is the visitor's own now
      const base = typeof aircraft === 'string' ? root.AIRCRAFT.find(a => a.name === aircraft) : aircraft;
      if (base) this.hangar.load({ ...base, ...(speed && { speed }), ...(altitude !== undefined && { altitude }) });
      if (foil) this.lab.reshape(root.readNumber(foil));
      if (!state.foils.length) this.lab.reshape(root.readNumber('2412'));
      state.fly = { rate: 1, graphs: [...GRAPHS[rest.mode]], ...rest, ...(rest.mode === 'tunnel' && { speed, altitude }) };
      this.time = 0;
      this.lab.openView('fly');
      if (state.fly.events.length && !matchMedia('(prefers-reduced-motion: reduce)').matches) this.play();
    }

    /** Something in the scenario was changed by hand. */
    change() { this.lab.changed(); }

    setMode(mode) {
      const { fly } = this, { aircraft } = this.lab.state;
      if (fly.mode === mode) return;
      const own = mode === 'tunnel' ? { speed: Math.min(400, aircraft.speed), altitude: aircraft.altitude, chord: +this.hangar.craft().wing.chord.toFixed(2), alpha: 0 } : {};
      this.lab.state.fly = { name: '', text: '', mode, duration: fly.duration, rate: fly.rate, events: fly.events.filter(e => KINDS[e.kind].in.includes(mode)), graphs: [...GRAPHS[mode]], ...own };
      this.pause(); this.time = 0;
      this.change();
    }

    /** A new event of a kind, with numbers to start from. */
    fresh(kind) {
      const event = { at: 0, kind, ...KINDS[kind].fresh };
      if (kind === 'drop') event.to = +(this.lab.state.aircraft.mass / 5).toPrecision(2);
      return event;
    }
    add(kind) {
      if (!kind) return;
      const { fly } = this, last = Math.max(0, ...fly.events.map(e => e.at + (e.over || 0))), at = Math.min(fly.duration - 1, Math.max(1, Math.round(last + 1)));
      const event = { ...this.fresh(kind), at: Math.max(0, at) };
      fly.events.push(event);
      if (event.at + event.over + 3 > fly.duration) fly.duration = Math.ceil(event.at + event.over + 5);
      this.change();
    }

    // ---- the visitor's own scenarios stay in this browser
    saved() { try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch (_) { return this.memory || []; } }
    store(list) { this.memory = list; try { localStorage.setItem(STORE, JSON.stringify(list)); return true; } catch (_) { return false; } }
    keep() {
      const name = $('scenario-name').value.trim();
      if (!name) { $('scenario-name').focus(); return; }
      if (root.SCENARIOS.some(s => s.name === name)) { toast('That name belongs to a ready-made scenario. Choose another one.'); return; }
      this.fly.name = name;
      const { speed, altitude, ...aircraft } = this.lab.state.aircraft;
      const own = this.flying ? { aircraft, speed, altitude } : {};
      const stays = this.store([...this.saved().filter(s => s.name !== name), structuredClone({ ...this.fly, text: '', ...own, foil: this.lab.selected().data.name })]);
      $('naming').close();
      toast(stays ? `Saved ${name} in this browser.` : `Kept ${name} until you close this page. This browser does not let the page save it.`);
      this.change();
    }

    // ================================================================ the short text for the address
    static write({ fly }) {
      if (!fly) return [];
      const n = v => String(+(+v).toFixed(3)), start = [`${fly.mode[0]}${n(fly.duration)}`, n(fly.rate), ...(fly.mode === 'tunnel' ? [fly.speed, fly.altitude, fly.chord, fly.alpha].map(n) : [])].join('_');
      const parts = [`f=${[start, ...fly.events.map(e => `${n(e.at)}${KINDS[e.kind].letter}${n(e.to)}_${n(e.over || 0)}`)].join(';')}`];
      if (fly.name) parts.push(`n=${encodeURIComponent(fly.name)}`);
      if (fly.graphs.join() !== GRAPHS[fly.mode].join()) parts.push(`g=${fly.graphs.join('.')}`);
      return parts;
    }

    static read({ f, n, g }) {
      if (!f) return null;
      const [start, ...events] = f.split(';'), mode = { f: 'flight', t: 'tunnel' }[start[0]], [duration, rate, speed, altitude, chord, alpha] = start.slice(1).split('_').map(Number);
      const ok = (v, low, high, other) => Number.isFinite(v) ? clip(v, low, high) : other;
      if (!mode || !Number.isFinite(duration)) return null;
      const known = Object.entries(KINDS), list = events.slice(0, 60).map(text => {
        const [, at, letter, to, over] = /^([\d.]+)([a-z])(-?[\d.]+)_([\d.]+)$/.exec(text) || [], found = known.find(([, k]) => k.letter === letter);
        return found && found[1].in.includes(mode) && { at: ok(+at, 0, 300, 0), kind: found[0], to: ok(+to, found[1].low, found[1].high, 0), over: ok(+over, 0, 300, 0) };
      }).filter(Boolean);
      let name = '';
      try { name = decodeURIComponent(n || '').slice(0, 60); } catch (_) { /* a broken link */ }
      const graphs = (g || '').split('.'), right = graphs.length === 4 && graphs.every(key => key in CHANNELS && (mode === 'flight' || !CHANNELS[key].flight));
      const ready = root.SCENARIOS.find(s => s.name === name);
      return {
        name, text: ready ? ready.text : '', mode, duration: ok(duration, 1, 300, 15), rate: [0.25, 1, 2, 5].includes(rate) ? rate : 1, events: list, graphs: right ? graphs : [...GRAPHS[mode]],
        ...(mode === 'tunnel' && { speed: ok(speed, 5, 400, 180), altitude: ok(altitude, 0, 11000, 0), chord: ok(chord, 0.03, 20, 1), alpha: ok(alpha, -12, 30, 0) }),
      };
    }

    // ================================================================ working it out
    work() {
      const { state } = this.lab, { fly } = this, foil = this.lab.selected().data, key = JSON.stringify([fly.mode, fly.duration, fly.events, foil.name, fly.speed, fly.altitude, fly.chord, fly.alpha, this.flying && state.aircraft]);
      if (key === this.key) return;
      this.key = key;
      const events = fly.events.map(e => e.kind === 'speed' ? { ...e, to: e.to / 3.6 } : e), speed = (this.flying ? state.aircraft.speed : fly.speed) / 3.6;
      if (this.flying) {
        const craft = this.hangar.craft();
        this.run = root.simulate({ mode: 'flight', speed, duration: fly.duration, events }, craft);
        this.stallAngle = craft.stall.alpha;
      } else {
        const sections = root.Sections.of(foil);
        this.run = root.simulate({ mode: 'tunnel', speed, alpha: fly.alpha, duration: fly.duration, events }, { sections, chord: fly.chord, altitude: fly.altitude });
        this.stallAngle = root.Sections.blend('stall', sections.between(speed * fly.chord / root.Air.at(fly.altitude).viscosity));
      }
      this.time = clip(this.time, 0, this.end);
    }

    get end() { return this.run.rows.length ? this.run.rows.at(-1).t : 0; }
    rowAt(t) { return this.run.rows[clip(Math.round(t * 20), 0, this.run.rows.length - 1)]; }

    // ================================================================ playing
    play() {
      if (!this.run || !this.run.rows.length) this.work();
      if (!this.run.rows.length) return;
      if (this.time >= this.end - 0.01) this.time = 0;
      this.playing = true; this.last = null;
      $('play').textContent = 'Pause';
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(now => this.step(now));
    }

    step(now) {
      if (!this.playing || this.lab.state.view !== 'fly') { this.pause(); return; }
      if (this.last !== null) this.time += Math.min(0.1, (now - this.last) / 1000) * this.fly.rate;       // a hidden page does not jump ahead
      this.last = now;
      if (this.time >= this.end) { this.time = this.end; this.pause(); }
      this.show();
      if (this.playing) this.frame = requestAnimationFrame(next => this.step(next));
    }

    pause() {
      this.playing = false;
      cancelAnimationFrame(this.frame);
      $('play').textContent = this.run && this.end && this.time >= this.end - 0.01 ? 'Play again' : 'Play';
    }

    go(t) { this.time = clip(t, 0, this.end); this.show(); if (!this.playing) this.pause(); }

    // ================================================================ drawing
    draw() {
      const { fly } = this;
      document.body.classList.toggle('no-scenario', !fly);
      if (!fly) { this.pause(); return; }
      this.work();
      for (const update of this.updates) update();
      this.drawScenario(); this.drawEvents(); this.drawGraphs();
      if (!this.playing) this.pause();
      this.show();
    }

    drawScenario() {
      const { fly } = this, own = this.saved(), ready = root.SCENARIOS.findIndex(s => s.name === fly.name), mine = own.findIndex(s => s.name === fly.name), changed = ready >= 0 && !this.same(root.SCENARIOS[ready]);
      const name = changed ? `${fly.name}, changed` : fly.name || 'Your own scenario', option = (value, text, selected) => node('option', { value, selected }, text);
      $('scenario-pick').replaceChildren(
        ...(ready < 0 && mine < 0 || changed ? [option('', name, true)] : []),
        ...(own.length ? [node('optgroup', { label: 'Yours' }, ...own.map((s, i) => option(`own ${i}`, s.name, i === mine)))] : []),
        node('optgroup', { label: 'Ready-made' }, ...root.SCENARIOS.map((s, i) => option(`ready ${i}`, s.name, i === ready && !changed))));
      $('scenario-text').textContent = changed ? '' : fly.text;
      $('scenario-delete').hidden = mine < 0;
      for (const [id, mode] of [['in-flight', 'flight'], ['in-tunnel', 'tunnel']]) $(id).setAttribute('aria-pressed', String(fly.mode === mode));
      document.body.classList.toggle('windy', !this.flying);                    // in the wind tunnel
      $('fly-rate').value = String(fly.rate);
    }

    /** Is the open scenario still the way it was when it was picked? */
    same(s) {
      const { fly } = this, { aircraft } = this.lab.state, one = JSON.stringify;
      if (one(s.events) !== one(fly.events) || s.duration !== fly.duration || s.mode !== fly.mode) return false;
      if (s.foil && s.foil !== this.lab.selected().data.name) return false;
      const parts = this.flying ? aircraft : fly;
      return s.speed === parts.speed && s.altitude === parts.altitude && (this.flying ? aircraft.name === s.aircraft : s.chord === fly.chord && s.alpha === fly.alpha);
    }

    drawEvents() {
      const { fly, run } = this, first = run.rows[0], kinds = Object.entries(KINDS).filter(([, k]) => k.in.includes(fly.mode));
      $('fly-start').textContent = !this.flying ? `One metre of the section, held at ${degrees(fly.alpha)} in ${Math.round(fly.speed)} km/h.`
        : first ? `Starts in level flight at ${Math.round(3.6 * first.speed)} km/h, ${degrees(first.alpha)}, ${Math.round(this.lab.state.aircraft.altitude)} m up.` : '';
      $('event-add').replaceChildren(node('option', { value: '' }, 'Add an event'), ...kinds.map(([key, k]) => node('option', { value: key }, k.phrase.replace(/^the |^a /, '').replace(/ goes to| rises with/, '').replace('aircraft drops', 'drop some weight'))));
      if (this.eventsKey !== this.keyOfEvents()) {               // not after a new number: its field shows it already, and stays in use
        this.eventsKey = this.keyOfEvents();
        $('event-list').replaceChildren(...fly.events.map(e => this.eventRow(e, kinds)));
        if (this.focusNext) (this.focusNext() || $('event-add')).focus({ preventScroll: true });
      }
      this.focusNext = null;
      $('event-list').classList.toggle('empty-list', !fly.events.length);
      const track = $('fly-slider').parentNode;
      for (const cue of track.querySelectorAll('.cue')) cue.remove();
      track.append(...fly.events.filter(e => e.at <= fly.duration).map(e => node('i', { class: 'cue', style: `--at: ${e.at / fly.duration}` })));
      const problem = this.flying ? this.hangar.problem(this.hangar.craft(), this.lab.state.aircraft.speed / 3.6) : '';
      $('fly-status').textContent = problem || (run.stop ? `The run ends at ${fixed(this.end, 1)} s: the aircraft flies almost sideways, and nothing here knows what happens then.` : this.summary());
    }

    keyOfEvents() { return JSON.stringify([this.fly.mode, this.fly.events]); }

    /** One event as a sentence with fields in it. */
    eventRow(event, kinds) {
      const kind = KINDS[event.kind], at = this.fly.events.indexOf(event);
      /** After a rebuild, where the keyboard goes: to the same part of the row that is now in this place. */
      const stay = part => { this.focusNext = () => { const rows = $('event-list').children; return rows.length && rows[Math.min(at, rows.length - 1)].querySelector(part); }; };
      const field = (key, label, low, high) => {
        const input = node('input', { type: 'text', inputmode: 'decimal', 'aria-label': label });
        numberField(input, { low, high, get: () => event[key], set: v => { event[key] = v; this.eventsKey = this.keyOfEvents(); this.change(); }, show: plain(2) })();
        return input;
      };
      const pick = node('select', { 'aria-label': 'What happens', onchange: () => { this.fly.events[at] = { ...this.fresh(pick.value), at: event.at }; stay('select'); this.change(); } },
        ...kinds.map(([key, k]) => node('option', { value: key, selected: key === event.kind }, k.phrase)));
      return node('li', { class: 'sentence' },
        node('span', {}, 'At ', field('at', 'Time in seconds', 0, 300), ' s'), pick, node('span', {}, field('to', `Value in ${kind.unit}`, kind.low, kind.high), ` ${kind.unit}`),
        kind.link ? node('span', {}, `${kind.link} `, field('over', 'Seconds it takes', event.kind === 'gust' ? 0.05 : 0, 300), ' s') : '',
        node('button', { type: 'button', class: 'drop', 'aria-label': 'Remove this event', title: 'Remove', onclick: () => { this.fly.events = this.fly.events.filter(e => e !== event); stay('.drop'); this.change(); } }, '×'));
    }

    /** What came of it, in one sentence. */
    summary() {
      const { rows } = this.run, most = (value, way = 1) => rows.reduce((a, b) => way * value(b) > way * value(a) ? b : a);
      if (!rows.length) return '';
      if (!this.flying) { const top = most(r => r.CL); return `Highest lift coefficient ${fixed(top.CL, 2)} at ${degrees(top.alpha)}, after ${fixed(top.t, 1)} s.`; }
      const load = most(r => r.load), stall = rows.find(r => r.stalled > 0.3), end = rows.at(-1).height, parts = [];
      if (stall) parts.push(`The wing stalls at ${fixed(stall.t, 1)} s, at ${Math.round(3.6 * stall.speed)} km/h.`);
      parts.push(`Up to ${fixed(load.load, 2)} g.`, Math.abs(end) < 0.5 ? 'No height gained or lost.' : `${figures(Math.abs(end))} m ${end < 0 ? 'lost' : 'gained'} by the end.`);
      return parts.join(' ');
    }

    drawGraphs() {
      const { run, fly } = this, { rows } = run, colour = this.lab.selected().colour;
      this.strips.forEach(({ pick, graph }, i) => {
        const key = fly.graphs[i], channel = CHANNELS[key], allowed = Object.entries(CHANNELS).filter(([, c]) => this.flying || !c.flight);
        pick.replaceChildren(...allowed.map(([name, c]) => node('option', { value: name, selected: name === key }, c.title)));
        const values = rows.map(channel.value), limit = channel.limit && channel.limit(this), step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].find(s => fly.duration / s <= 5.5);
        const x = { min: 0, max: fly.duration, step, format: v => plain(1)(v) + (v + step > fly.duration + 1e-6 ? ' s' : '') };                 // the last number says what they are
        const near = limit && Number.isFinite(limit[1]) && rows.length && limit[1] < Math.max(...values) + 0.8 * Math.max(channel.least, Math.max(...values) - Math.min(...values)) && limit[1] > Math.min(...values) - 0.8 * Math.max(channel.least, Math.max(...values) - Math.min(...values));
        const y = axisFor(rows.length ? [...values, ...(near ? [limit[1]] : [])] : [0, channel.least], channel.least);
        graph.draw({
          x, y, lines: [...(near ? [{ colour: 'quiet', dashed: true, points: [[0, limit[1]], [fly.duration, limit[1]]] }] : []), { colour, strong: true, points: rows.map((r, k) => [r.t, values[k]]) }],
          tags: near ? [{ x: fly.duration, y: limit[1], text: limit[0], dx: -2, dy: limit[1] > (y.min + y.max) / 2 ? 14 : -6, anchor: 'end' }] : [],
        });
      });
      this.drawPath(colour);
      this.drawPicker();
    }

    /** In flight the path, seen from the side. In the tunnel lift against angle, next to what the section does when nothing moves. */
    drawPath(colour) {
      const { run, fly, path } = this, { rows } = run, title = this.flying ? 'Flight path: height over distance, in m' : 'Lift against angle, dashed when nothing moves';
      let head = path.host.querySelector('h3');
      if (!head) { head = node('h3'); path.host.prepend(head); }
      head.textContent = title;
      Object.assign(path.options, this.flying ? { x: '', y: '', title } : { x: 'angle of attack, degrees', y: 'Cl', title });
      if (!rows.length) { path.draw({ x: axisFor([0, 1000], 1), y: axisFor([-50, 50], 1) }); return; }
      if (this.flying) {
        const far = rows.map(r => r.distance), high = rows.map(r => r.height), x = axisFor(far, 20);
        path.draw({ x: { ...x, min: Math.min(-0.07 * x.max, x.min) }, y: axisFor([...high, 0], Math.max(4, 0.02 * Math.max(...far))), lines: [{ colour, strong: true, points: rows.map(r => [r.distance, r.height]) }] });
        this.glyph.innerHTML = this.sideView();
      } else {
        // The dashed line lies under the coloured one wherever the lift keeps up with the angle.
        const sections = root.Sections.of(this.lab.selected().data), between = sections.between(fly.speed / 3.6 * fly.chord / root.Air.at(fly.altitude).viscosity);
        const low = Math.floor(Math.min(...rows.map(r => r.alpha)) - 1), top = Math.ceil(Math.max(...rows.map(r => r.alpha)) + 1), still = [];
        for (let a = low; a <= top; a += 0.5) still.push([a, root.Sections.read('cl', between, a)]);
        path.draw({
          x: axisFor([low, top], 4), y: axisFor([...rows.map(r => r.CL), ...still.map(p => p[1])], 0.4),
          lines: [{ colour: 'quiet', dashed: true, points: still }, { colour, strong: true, points: rows.map(r => [r.alpha, r.CL]) }],
        });
      }
    }

    /** A small aircraft for the path, with the real section as its wing. */
    sideView() {
      const colour = this.lab.colourOf(this.lab.selected()), wing = root.Page.outlinePath(this.lab.selected().data.shape, 26, -8, -7);
      return `<svg viewBox="-42 -22 84 40" aria-hidden="true"><path class="craft" d="M-36 0C-30-9-12-10 0-9L34-4C38-3 38 1 34 2L4 7C-14 9-32 8-36 0Z"/><path class="craft" d="M26-4L36-18H40L37-2Z"/><path d="${wing}" fill="${colour}"/></svg>`;
    }

    /** The moment `this.time`: picture, marks and numbers. Runs on every frame, so it touches only what moves. */
    show() {
      const { fly, run, time } = this, r = run.rows.length ? this.rowAt(time) : null, colour = this.lab.selected().colour;
      const slider = $('fly-slider');
      Object.assign(slider, { min: 0, max: fly.duration, step: 0.05, value: time });
      slider.style.setProperty('--part', time / fly.duration);
      slider.setAttribute('aria-valuetext', `${fixed(time, 1)} seconds`);
      $('fly-time').textContent = `${fixed(time, 1)} s`;
      $('play').disabled = slider.disabled = !r;
      this.strips.forEach(({ graph }, i) => graph.follow(r ? time : -1, r ? [[CHANNELS[fly.graphs[i]].value(r), colour]] : []));
      this.glyph.hidden = !this.flying || !r;
      $('fly-picture').classList.toggle('idle', !r);
      if (!r) { $('fly-now').textContent = 'No flight at this speed'; this.path.follow(-1e9); return; }

      const stalled = r.stalled > 0.5;
      this.picture.draw(this.lab.selected().data.flow, {
        angle: r.alpha, tilt: r.alpha, colour: 'pressure', lines: true, fade: stalled, wake: { from: r.attached, upper: r.CL >= 0 }, line: this.lab.cssColour(this.lab.selected()),
      });
      const now = [`${fixed(r.alpha, 1)}° angle of attack`, `Cl ${fixed(r.CL, 2)}`];
      if (this.flying) now.push(`${Math.round(3.6 * r.speed)} km/h`, r.stalled > 0.02 ? `${Math.round(100 * r.stalled)}% of the wing stalled` : `${fixed(r.load, 2)} g`); else now.push(stalled ? 'stalled' : `${figures(r.lift)} N`);
      $('fly-now').replaceChildren(...now.map((text, i) => node('span', { class: i === 3 && r.stalled > 0.02 ? 'bad-word' : '' }, text)));
      if (this.flying && this.path.px) {
        this.glyph.style.transform = `translate(${this.path.px(r.distance).toFixed(1)}px, ${this.path.py(r.height).toFixed(1)}px) rotate(${(-r.pitch).toFixed(1)}deg)`;
        this.path.follow(-1e9);
      } else this.path.follow(r.alpha, [[r.CL, colour]]);
    }

    readAt(t, i) {
      if (!this.run.rows.length) return null;
      const r = this.rowAt(t), channel = CHANNELS[this.fly.graphs[i]];
      return [{ name: 'at', value: `${fixed(r.t, 1)} s` }, { colour: this.lab.selected().colour, name: '', value: fixed(channel.value(r), channel.digits) }];
    }
  }

  root.FlyTab = FlyTab;
})(window);
