/* What happens over time: an aircraft in the air, or a section in a wind tunnel, while things are done to it.
 * Nothing here touches the page.
 *
 *   const run = simulate({ mode: 'flight', speed: 55, duration: 20, events: [{ at: 2, kind: 'engine', to: 0, over: 1 }] }, craft);
 *   run.rows      one row every 1/20 s: t, alpha, speed, climb, height, distance, load, CL, CD, lift, drag, thrust, stalled ...
 *   run.stop      why it ended early, or ''
 *
 * Events: { at: start in s, kind, to: value, over: how long it takes in s }
 *   angle   angle of attack to a value in degrees            gust   air that rises (or sinks) with up to this many m/s, once
 *   engine  power to a share of what level flight needs, in %      wind   headwind to a value in m/s, tailwind is negative
 *   drop    lose this many kg at once                        speed  wind-tunnel speed to a value in m/s
 *
 * In flight the aircraft is a mass that moves up and down and along, and that pitches (three degrees of freedom).
 *   - The pilot holds an angle of attack. The aircraft gets there like a stable aircraft does: a damped swing, quicker for
 *     small and fast aircraft. A gust changes the angle at once, and the same swing turns the nose back into the wind.
 *   - The engine gives constant power, so its pull falls with speed. 100% is what level flight at the start needs.
 *   - Lift follows a change of the angle with a short delay, until the wing has flown one chord (a section in a tunnel: 2.5).
 *     That stands for the build-up of lift that Wagner (1925) and Küssner (1936) worked out.
 * In the wind tunnel nothing moves: the angle and the speed are set, and the forces follow.
 */
(function (root) {
  'use strict';
  const DEG = Math.PI / 180, STEP = 0.01, EVERY = 5;               // s, and how many steps make one row
  const SWING = 0.12, DAMPING = 0.7;                             // pitch frequency in rad/s = SWING x speed / chord. A Cessna 172 in cruise: one swing in 1.4 s
  const DELAY = { flight: 1, tunnel: 2.5 };                      // chords

  /** The value of one control over time: each event takes it in a straight line from where it is to a new value. */
  function schedule(events, kind, start) {
    const own = events.filter(e => e.kind === kind).sort((a, b) => a.at - b.at), parts = [];
    let value = start;
    own.forEach((e, i) => {
      const until = i + 1 < own.length ? own[i + 1].at : Infinity, end = e.at + Math.max(0, e.over || 0);
      const reached = until < end ? value + (e.to - value) * (until - e.at) / (end - e.at) : e.to;
      parts.push({ from: value, at: e.at, end, to: e.to });
      value = reached;
    });
    return t => {
      let now = start;
      for (const p of parts) if (t >= p.at) now = t >= p.end ? p.to : p.from + (p.to - p.from) * (t - p.at) / (p.end - p.at);
      return now;
    };
  }

  /** Gusts add up. Each rises and falls once, like the gusts aircraft are certified for: w / 2 (1 - cos). */
  function gusts(events) {
    const own = events.filter(e => e.kind === 'gust' && e.over > 0);
    return t => own.reduce((sum, e) => sum + (t > e.at && t < e.at + e.over ? e.to / 2 * (1 - Math.cos(2 * Math.PI * (t - e.at) / e.over)) : 0), 0);
  }

  /** The same direction as an angle between -180 and 180 degrees. */
  const turned = angle => angle - 360 * Math.round(angle / 360);

  function simulate(plan, craft) { return plan.mode === 'tunnel' ? inTunnel(plan, craft) : inFlight(plan, craft); }

  // ================================================================ in flight
  function inFlight({ speed, duration, events }, craft) {
    const { wing, rest } = craft, g = root.Air.GRAVITY, start = craft.level(speed);
    if (!start) return { rows: [], stop: 'too slow', start: null };
    const area = wing.area, chord = wing.chord, density = wing.air.density;
    const angle = schedule(events, 'angle', start.alpha), engine = schedule(events, 'engine', 100), headwind = schedule(events, 'wind', 0), gust = gusts(events);
    const drops = events.filter(e => e.kind === 'drop'), massAt = t => Math.max(0.1 * craft.mass, drops.reduce((m, e) => t >= e.at ? m - e.to : m, craft.mass));

    /** Forces and angles in one state: [speed over ground, climb, pitch, pitch rate, distance, height, delayed angle]. */
    function look(t, [vx, vz, pitch, , , , felt]) {
      const ax = vx + headwind(t), az = vz - gust(t), V = Math.max(1, Math.hypot(ax, az)), path = Math.atan2(az, ax);
      const alpha = turned(pitch - path / DEG);                  // also right in a loop
      const now = wing.quick(felt, V), q = 0.5 * density * V * V, mass = massAt(t);
      const lift = q * area * now.CL, drag = q * (area * now.CD + rest), thrust = engine(t) / 100 * start.power / Math.max(V, 0.5 * speed);
      return { V, path, alpha, now, q, mass, lift, drag, thrust };
    }
    function rate(t, state) {
      const [vx, vz, , turn, , , felt] = state, { V, path, alpha, q, mass, lift, drag, thrust } = look(t, state);
      const c = Math.cos(path), s = Math.sin(path), wanted = angle(t), swing = SWING * V / chord;
      const curve = (q * area * wing.quick(wanted, V).CL / mass - g * Math.cos(Math.atan2(vz, vx))) / V / DEG;       // how fast the path will turn at that angle, degrees per s
      return [
        ((thrust - drag) * c - lift * s) / mass, ((thrust - drag) * s + lift * c) / mass - g,
        turn, swing ** 2 * (wanted - alpha) - 2 * DAMPING * swing * (turn - curve),
        vx, vz, (alpha - felt) * V / (DELAY.flight * chord),
      ];
    }

    let state = [speed, 0, start.alpha, 0, 0, 0, start.alpha], stop = '';
    const rows = [];
    for (let i = 0; ; i++) {
      const t = i * STEP;
      if (i % EVERY === 0) {
        const { V, path, alpha, now, mass, lift, drag, thrust } = look(t, state), [vx, vz, pitch, , x, z] = state;
        rows.push({
          t, alpha, pitch, path: pitch - alpha, speed: V, climb: vz, height: z, distance: x, load: lift / (mass * g), CL: now.CL, CD: drag / (0.5 * density * V * V * area),
          lift, drag, thrust, power: thrust * V, glide: lift / drag, stalled: now.stalled, attached: now.attached, mass, ground: vx, gust: gust(t), reynolds: V * chord / wing.air.viscosity,
        });
      }
      if (t >= duration - 1e-9) break;
      // Runge-Kutta, fourth order
      const add = (a, k, h) => a.map((v, j) => v + h * k[j]);
      const a = rate(t, state), b = rate(t + STEP / 2, add(state, a, STEP / 2)), c = rate(t + STEP / 2, add(state, b, STEP / 2)), d = rate(t + STEP, add(state, c, STEP));
      state = state.map((v, j) => v + STEP / 6 * (a[j] + 2 * b[j] + 2 * c[j] + d[j]));
      if (Math.abs(state[6]) > 45) { stop = 'out of control'; break; }               // flying sideways or backwards: the sections know nothing about that
    }
    return { rows, stop, start };
  }

  // ================================================================ in the wind tunnel: one metre of the section
  function inTunnel({ speed, alpha = 0, duration, events }, { sections, chord, altitude = 0 }) {
    const air = root.Air.at(altitude), angle = schedule(events, 'angle', alpha), wind = schedule(events, 'speed', speed), gust = gusts(events), rows = [];
    const seen = t => angle(t) + Math.atan2(gust(t), Math.max(1, wind(t))) / DEG;
    let felt = seen(0);
    for (let i = 0; i * STEP <= duration + 1e-9; i++) {
      const t = i * STEP, V = Math.max(0.5, wind(t)), now = seen(t);
      if (i % EVERY === 0) {
        const re = V * chord / air.viscosity, between = sections.between(re), read = name => root.Sections.read(name, between, felt), q = 0.5 * air.density * V * V;
        const CL = read('cl'), CD = read('cd');
        rows.push({ t, alpha: now, speed: V, CL, CD, lift: q * chord * CL, drag: q * chord * CD, glide: CL / CD, attached: read('attached'), stalled: felt > root.Sections.blend('stall', between) ? 1 : 0, gust: gust(t), reynolds: re });
      }
      felt += (now - felt) * (1 - Math.exp(-STEP * V / (DELAY.tunnel * chord)));
    }
    return { rows, stop: '' };
  }

  Object.assign(root, { simulate });
})(typeof window !== 'undefined' ? window : globalThis);
