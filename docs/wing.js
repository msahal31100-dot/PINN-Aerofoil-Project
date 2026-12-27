/* A whole wing, and the aircraft that hangs on it. Nothing here touches the page.
 *
 *   const craft = new Aircraft({ mass: 1157, span: 11, root: 1.63, tip: 1.13, straight: 0.46, washout: 3, rest: 0.45, altitude: 0 }, foil);
 *   craft.stall             { speed, alpha, CL, firstAt }   the slowest speed at which the wing still carries the weight
 *   craft.level(50)         everything about level flight at 50 m/s, or null if that is too slow
 *   craft.wing.at(8, 50)    lift, drag and the load along the span at 8 degrees and 50 m/s
 *
 * Masses in kg, lengths in m, speeds in m/s, angles in degrees, forces in N.
 *
 *   straight  share of the half span over which the chord stays the same before the wing tapers
 *   washout   by how many degrees the wing tip is turned nose down
 *   rest      drag area of everything except the wing: drag / dynamic pressure, in m²
 *
 * How it works. A wing leaves whirling air behind its tips, and that bends the air down in front of it. Prandtl's lifting
 * line (1918) gives this downwash angle along the span, in proportion to the lift. Each strip of the wing then behaves
 * like its airfoil at the angle that is left, with the stall where it belongs. So the wing stalls strip by strip.
 */
(function (root) {
  'use strict';
  const DEG = Math.PI / 180, STRIPS = 24, SLOPE = 2 * Math.PI * 0.95;             // lift slope per radian for the downwash pattern
  const ANGLES = Array.from({ length: 91 }, (_, i) => -13 + i / 2), FASTER = 1.25;           // the wing's own table: angles, and the step between speeds
  const GRID = { min: -14, max: 34, step: 0.5 }, REYNOLDS = Array.from({ length: 8 }, (_, i) => 2e5 * 50 ** (i / 7));

  /** Solve A x = b by elimination. */
  function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
      for (let r = i + 1; r < n; r++) {
        const m = A[r][i] / A[i][i];
        for (let c = i; c < n; c++) A[r][c] -= m * A[i][c];
        b[r] -= m * b[i];
      }
    }
    for (let i = n - 1; i >= 0; i--) {
      for (let c = i + 1; c < n; c++) b[i] -= A[i][c] * b[c];
      b[i] /= A[i][i];
    }
    return b;
  }

  const kept = new Map();
  /** One airfoil at every angle and Reynolds number a wing may need, as tables that are filled when asked for. */
  class Sections {
    constructor(foil) { this.foil = foil; this.rows = []; }

    /** Tables are kept, so a new span or weight does not ask the networks again. */
    static of(foil) {
      if (!kept.has(foil.name)) kept.set(foil.name, new Sections(foil));
      return kept.get(foil.name);
    }

    row(i) {
      if (this.rows[i]) return this.rows[i];
      const { five, camber, position, thickness } = this.foil, f = new root.Foil({ five, camber, position, thickness, re: REYNOLDS[i] });
      const n = Math.round((GRID.max - GRID.min) / GRID.step) + 1, cl = new Float64Array(n), cd = new Float64Array(n), attached = new Float64Array(n);
      for (let k = 0; k < n; k++) { const r = f.at(GRID.min + k * GRID.step); cl[k] = r.cl; cd[k] = r.cd; attached[k] = r.attached; }
      const { stall, last } = f.polar;
      return this.rows[i] = { cl, cd, attached, stall: stall.known ? stall.alpha : last, clmax: stall.known ? stall.cl : f.at(last).cl };
    }

    /** The two rows around a Reynolds number and how far between them. Beyond the ends the last row counts. */
    between(re) {
      const at = Math.max(0, Math.min(REYNOLDS.length - 1, 7 * Math.log(re / 2e5) / Math.log(50))), i = Math.min(REYNOLDS.length - 2, Math.floor(at)), f = at - i;
      const a = this.row(f > 0.999 ? i + 1 : i);
      return { a, b: f < 0.001 || f > 0.999 ? a : this.row(i + 1), f: f < 0.001 || f > 0.999 ? 0 : f };
    }

    static read(table, { a, b, f }, alpha) {
      const at = Math.max(0, Math.min(a[table].length - 1.0001, (alpha - GRID.min) / GRID.step)), k = Math.floor(at), w = at - k;
      const one = row => row[table][k] + w * (row[table][k + 1] - row[table][k]);
      return f ? (1 - f) * one(a) + f * one(b) : one(a);
    }
    static blend(name, { a, b, f }) { return (1 - f) * a[name] + f * b[name]; }
  }

  class Wing {
    constructor(plan, foil, altitude = 0) {
      Object.assign(this, plan);
      const { span, root: c0, tip, straight = 0, washout = 0 } = plan;
      this.sections = Sections.of(foil);
      this.air = root.Air.at(altitude);
      this.chordAt = y => y <= straight ? c0 : c0 + (tip - c0) * (y - straight) / (1 - straight);
      this.area = span * (straight * c0 + (1 - straight) * (c0 + tip) / 2);
      this.aspect = span ** 2 / this.area;
      this.chord = this.area / span;                             // mean chord

      // Strips from near the tip to the middle. The wing is the same on both sides, so half of it is enough.
      this.strips = Array.from({ length: STRIPS }, (_, i) => {
        const angle = (i + 1) * Math.PI / 2 / STRIPS, y = Math.cos(angle);
        return { angle, y, chord: this.chordAt(y), twist: -washout * y, width: Math.sin(angle) * (i === STRIPS - 1 ? 0.5 : 1) };
      });
      const total = this.strips.reduce((sum, s) => sum + s.width * s.chord, 0);
      for (const s of this.strips) s.share = s.width * s.chord / total;           // of the wing area, so the shares add up to 1

      // The downwash of this wing: k per unit of lift coefficient, and k0 that the twist adds.
      const flat = this.downwash(() => 1), twisted = this.downwash(s => s.twist * DEG);
      this.strips.forEach((s, i) => {
        s.k = flat.angle[i] / flat.CL / DEG;
        s.k0 = twisted.angle[i] / DEG - s.k * twisted.CL;
      });
    }

    /** Prandtl's lifting line for a wing whose strips meet the air at the given angles (radians). */
    downwash(angleOf) {
      const { span, strips } = this, odd = strips.map((_, k) => 2 * k + 1), mu = strips.map(s => SLOPE * s.chord / (4 * span));
      const a = solve(strips.map((s, i) => odd.map(n => Math.sin(n * s.angle) * (mu[i] * n / Math.sin(s.angle) + 1))), strips.map((s, i) => mu[i] * angleOf(s)));
      return { CL: Math.PI * this.aspect * a[0], angle: strips.map(s => odd.reduce((sum, n, k) => sum + n * a[k] * Math.sin(n * s.angle), 0) / Math.sin(s.angle)) };
    }

    /** Lift coefficient of the wing at an angle and a speed: the value for which the strips, at the angle the downwash leaves them, add up to it. */
    lift(alpha, speed) {
      const rows = this.rowsAt(speed), sum = CL => this.strips.reduce((total, s, i) => total + s.share * Sections.read('cl', rows[i], alpha + s.twist - s.k0 - s.k * CL), 0);
      let low = -2, high = 3;
      for (let i = 0; i < 22; i++) { const middle = (low + high) / 2; if (sum(middle) > middle) low = middle; else high = middle; }
      return (low + high) / 2;
    }

    rowsAt(speed) {
      if (this.cached !== speed) { this.cached = speed; this.cachedRows = this.strips.map(s => this.sections.between(speed * s.chord / this.air.viscosity)); }
      return this.cachedRows;
    }

    /** Everything about the wing at one angle and speed. `strips` goes from the tip to the middle. */
    at(alpha, speed) {
      const CL = this.lift(alpha, speed), rows = this.rowsAt(speed);
      let induced = 0, profile = 0, stalled = 0, attached = 0;
      const strips = this.strips.map((s, i) => {
        const down = s.k0 + s.k * CL, angle = alpha + s.twist - down, cl = Sections.read('cl', rows[i], angle), limit = Sections.blend('clmax', rows[i]), stall = Sections.blend('stall', rows[i]);
        induced += s.share * cl * down * DEG;
        profile += s.share * Sections.read('cd', rows[i], angle);
        attached += s.share * Sections.read('attached', rows[i], angle);
        if (angle > stall) stalled += s.share;
        return { y: s.y, chord: s.chord, angle, cl, limit, room: stall - angle };
      });
      return { alpha, speed, CL, CD: induced + profile, induced, profile, stalled, attached, strips };
    }

    // ---- the same as a table, for everything that has to be quick: speeds in steps of 25%, angles in steps of half a degree
    row(i) {
      this.table = this.table || new Map();
      if (!this.table.has(i)) {
        const rows = ANGLES.map(alpha => this.at(alpha, FASTER ** i)), pick = name => Float64Array.from(rows, r => r[name]);
        this.table.set(i, { CL: pick('CL'), induced: pick('induced'), profile: pick('profile'), stalled: pick('stalled'), attached: pick('attached') });
      }
      return this.table.get(i);
    }

    /** Lift and drag at an angle and a speed, read from the table. */
    quick(alpha, speed) {
      const at = Math.log(Math.max(0.5, speed)) / Math.log(FASTER), i = Math.floor(at), f = at - i, a = this.row(i), b = this.row(i + 1);
      const where = Math.max(0, Math.min(ANGLES.length - 1.0001, (alpha - ANGLES[0]) * 2)), k = Math.floor(where), w = where - k;
      const read = name => (1 - f) * ((1 - w) * a[name][k] + w * a[name][k + 1]) + f * ((1 - w) * b[name][k] + w * b[name][k + 1]);
      const induced = read('induced'), profile = read('profile');
      return { CL: read('CL'), CD: induced + profile, induced, profile, stalled: read('stalled'), attached: read('attached') };
    }

    /** Highest lift coefficient at a speed and the angle of it. */
    peak(speed) {
      const lift = ANGLES.map(alpha => this.quick(alpha, speed).CL);
      let k = ANGLES.indexOf(0);
      while (k < lift.length - 2 && lift[k + 1] > lift[k]) k++;
      const [a, b, c] = [lift[k - 1], lift[k], lift[k + 1]], shift = Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / (a - 2 * b + c) || 0));      // a parabola through the three highest
      return { alpha: ANGLES[k] + shift / 2, CL: b - 0.25 * (a - c) * shift };
    }

    /** The angle at which the wing has this lift coefficient, below the stall, or NaN. */
    angleFor(CL, speed, top = this.peak(speed)) {
      if (CL > top.CL) return NaN;
      let low = ANGLES[0], high = top.alpha;
      for (let i = 0; i < 24; i++) { const middle = (low + high) / 2; if (this.quick(middle, speed).CL < CL) low = middle; else high = middle; }
      return (low + high) / 2;
    }
  }

  class Aircraft {
    constructor(plan, foil) {
      Object.assign(this, plan);
      this.wing = new Wing(plan, foil, plan.altitude);
      this.weight = plan.mass * root.Air.GRAVITY;
    }

    pressure(speed) { return 0.5 * this.wing.air.density * speed ** 2; }

    /** The slowest level flight: lift = weight at the highest lift coefficient. That depends on the speed too, so go around a few times.
     *  `firstAt` is where along the half span the stall begins, 0 = in the middle, 1 = at the tip. */
    get stall() {
      if (this._stall) return this._stall;
      let speed = Math.sqrt(this.weight / (this.pressure(1) * this.wing.area * 1.4)), top;
      for (let i = 0; i < 5; i++) {
        top = this.wing.peak(speed);
        speed = Math.sqrt(this.weight / (this.pressure(1) * this.wing.area * top.CL));
      }
      const { strips } = this.wing.at(top.alpha, speed);
      return this._stall = { speed, ...top, firstAt: strips.reduce((a, b) => b.room < a.room ? b : a).y };
    }

    /** Level flight at a speed: angle, drag and its parts, power, and how many times its weight the wing could carry. Null below the stall speed. */
    level(speed) {
      if (speed < this.stall.speed * 0.9999) return null;
      const q = this.pressure(speed), force = q * this.wing.area, top = this.wing.peak(speed), CL = Math.min(top.CL, this.weight / force);
      const alpha = this.wing.angleFor(CL, speed, top), now = this.wing.quick(alpha, speed), rest = q * this.rest, drag = force * now.CD + rest;
      return { speed, alpha, ...now, CL, drag, induced: force * now.induced, profile: force * now.profile, rest, power: drag * speed, glide: this.weight / drag, most: top.CL / CL };
    }

    /** Level flight from the stall speed up, for the graph, and the speeds of least drag and least power. */
    get sweep() {
      if (this._sweep) return this._sweep;
      const from = this.stall.speed, rows = [];
      for (let i = 0; i <= 60; i++) rows.push(this.level(from * (1 + 2.2 * (i / 60) ** 1.4)));
      const least = value => rows.reduce((a, b) => value(b) < value(a) ? b : a);
      return this._sweep = { rows, glide: least(r => r.drag), sink: least(r => r.power) };
    }
  }

  Object.assign(root, { Sections, Wing, Aircraft });
})(typeof window !== 'undefined' ? window : globalThis);
