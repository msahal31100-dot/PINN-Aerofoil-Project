/* One line in the foil table: a NACA section at one Reynolds number, and everything the page knows
 * about it. Nothing here touches the page.
 *
 *   const foil = new Foil({ camber: 2, position: 4, thickness: 12, re: 3e6 });      // NACA 2412
 *   foil.at(4)        lift, drag, moment and transition at 4 degrees
 *   foil.polar        the same at every angle up to the stall, and where that is
 *   foil.key          the numbers people look for first: best lift/drag, lowest drag, stall, zero lift
 *   foil.beyond       true where this project has no test data, for example past NACA 4424
 *
 * camber, position and thickness are the digits of the number. A 5-digit section has five: true, and its
 * first digit stands for the design lift: { five: true, camber: 2, position: 3, thickness: 12 } is 23012.
 */
(function (root) {
  'use strict';
  const E = root.AirfoilEngine, MODEL = root.AIRFOIL_MODEL;
  const networks = part => part && { flow: new E.Network(part.flow), viscous: new E.Network(part.viscous) };
  const FOUR = networks(MODEL), FIVE = networks(MODEL.five);            // one pair for each family
  const rangeOf = five => five ? MODEL.five.range : MODEL.range;        // four digits: camber 0 to 9, position 2 to 7, thickness 6 to 40

  // Angles are worked out from -10 to 20 degrees and shown from -8 to 18.
  const ALPHA = { min: -8, max: 18, step: 0.5 };
  const REAL_SLOPE = 0.94;                       // measured lift grows this much of the computed way (15 sections, results/wind_tunnel_family.csv)

  /** The section behind the digits: maximum camber and its position, thickness, camber line. */
  function shapeOf(five, camber, position, thickness) {
    const p = position / (five ? 20 : 10);
    return E.makeShape(five ? E.camberForDesignLift(0.15 * camber, p) : camber / 100, p, thickness / 100, five);
  }

  /** The thickest section for this camber, in percent. Thicker ones come close to folding on the inside of the bend (fold() in src/families.py). */
  function thickest(camber, position, five = false) {
    const { thickness, fold } = rangeOf(five), bend = camber ? Math.abs(shapeOf(five, camber, position, 12).line(0).curve) : 0;
    return Math.min(thickness[1], bend ? Math.floor(200 * fold / bend + 1e-6) : Infinity);
  }

  /** '2412' -> {five, camber, position, thickness}, or {error} with a sentence for the user. */
  function readNumber(text) {
    const wrong = error => ({ error }), two = n => String(n).padStart(2, '0');
    if (text.length > 4 && !FIVE) return wrong('That is a 5-digit section. Only 4-digit ones work here, like 2412.');
    if (!/^\d{4,5}$/.test(text)) return wrong(FIVE ? 'Type four or five digits, for example 2412 or 23012.' : 'Type four digits, for example 2412.');
    const five = text.length === 5, camber = +text[0], position = +text[1], thickness = +text.slice(-2);
    const range = rangeOf(five), [c0, c1] = range.camber, [p0, p1] = range.position, [t0, t1] = range.thickness;
    if (five && camber > c1) return wrong(`Of the 5-digit sections, those that start with ${c0} to ${c1} work here, like 23012. 63-012 and the like are another family.`);
    if (five && (camber < c0 || text[2] !== '0')) return wrong('5-digit numbers work with a 0 in the middle, like 23012.');
    if (camber > 0 && (position < p0 || position > p1)) return wrong(`The second digit is the camber position. It can be ${p0} to ${p1}.`);
    if (thickness < t0 || thickness > t1) return wrong(`The last two digits are the thickness. They can be ${two(t0)} to ${t1}.`);
    if (thickness > thickest(camber, position, five)) {
      return wrong(`NACA ${text} is so thick, with its camber so far forward, that it almost folds near the nose. `
        + `${thickest(camber, position, five)} is the thickest that works with this camber.`);
    }
    return { five, camber, position: camber ? position : 4, thickness };
  }

  const flows = new Map();                       // ideal flow by NACA number, so two Reynolds numbers share it
  function flowOf(name, five, shape) {
    if (!flows.has(name)) {
      if (flows.size > 3000) flows.clear();
      flows.set(name, new E.AirfoilFlow((five ? FIVE : FOUR).flow, shape));
    }
    return flows.get(name);
  }

  class Foil {
    constructor({ five = false, camber, position, thickness, re }) {
      const two = String(thickness).padStart(2, '0');
      Object.assign(this, { five, camber, position, thickness, re });
      this.name = five ? `${camber}${position}0${two}` : `${camber}${camber ? position : 0}${two}`;
      this.shape = shapeOf(five, camber, position, thickness);
      this.flow = flowOf(this.name, five, this.shape);
      this.tunnel = MODEL.windTunnel.summary[this.name] || (this.name === '0012' ? {} : null);   // measured data, if any
      const { last, series, thickness: all, seriesThickness } = MODEL.tested, [thin, thick] = five ? seriesThickness : all;
      this.beyond = (five ? !this.name.startsWith(series) : +this.name > last) || thickness < thin || thickness > thick;
    }

    /** What the networks say. They learned from XFoil, which lets the lift grow for too long near the stall. */
    computed(alpha) {
      const row = (alpha + 10) / ALPHA.step;
      if (this._curve && Number.isInteger(row) && row >= 0 && row <= 60) return this._curve.rows[row];
      const ideal = this.flow.lift(alpha);
      return { alpha, ideal, ...E.viscous((this.five ? FIVE : FOUR).viscous, this.shape, alpha, this.re, ideal) };
    }

    /** The whole sweep, once: where the answers end, the stall both ways, and the curve that is bent to it. */
    get curve() {
      if (this._curve) return this._curve;
      const rows = [];
      for (let a = -10; a <= 20 + 1e-9; a += ALPHA.step) rows.push(this.computed(a));
      const range = E.dataRange(rows), table = (this.five ? MODEL.five : MODEL).stall;
      const stalls = [1, -1].map(way => E.stall(rows, this.shape.t, table, way));
      const [first, last] = range ? range.map(i => rows[i].alpha) : [Infinity, -Infinity];
      // The straight line that lift follows as long as the air stays on: through zero lift, as steep as in the first 4 degrees.
      const zero = Math.round(this.flow.zeroLift * 360 / Math.PI) / 2, slope = REAL_SLOPE * (this.computed(zero + 4).cl - this.computed(zero).cl) / 4;
      const straight = alpha => this.computed(zero).cl + slope * (alpha - zero);
      return this._curve = { rows, first, last, stalls, straight, real: new E.RealCurve(rows, stalls, this.shape, MODEL.stall.bendFrom) };
    }

    /** Everything at one angle, with the stall where wind tunnels found it. `computedCl` is the lift before that correction.
     *  `attached` is how far back the air stays on the surface, 1 = to the tail. */
    at(alpha) {
      const { real, straight } = this.curve, now = this.computed(alpha), bent = real.at(alpha, now);
      return { ...now, ...bent, computedCl: now.cl, attached: E.attachedUpTo(bent.cl, straight(alpha)) };
    }

    /** rows    every half degree from the first answer up to the stall, or to where the answers end
     *  after   the same past the stall: a rough guide
     *  stall   {known, alpha, cl, from, to} with the nose up, `under` the same with the nose down. Comes from wind-tunnel
     *          tests (src/stall.py). The page says "close to stall" between from and alpha */
    get polar() {
      if (this._polar) return this._polar;
      const { first, last, stalls } = this.curve, margin = MODEL.stall.angleMargin;
      const [stall, under] = [1, -1].map(way => {
        const { alpha, cl } = stalls[way > 0 ? 0 : 1], far = way * Infinity;
        if (Number.isNaN(alpha)) return { known: false, alpha: far, cl: far, from: far, to: far };
        return { known: true, alpha, cl, from: alpha - way * margin, to: alpha + way * margin };
      });
      const rows = [], after = [];
      for (let a = ALPHA.min; a <= ALPHA.max + 1e-9; a += ALPHA.step) {
        if (a > stall.alpha) after.push(this.at(a));
        else if (a >= Math.max(first, under.alpha) && a <= last) rows.push(this.at(a));
      }
      return this._polar = { rows, after, first, last, stall, under };
    }

    /** Is there anything to go by at this angle? Past a known stall there is a rough guide. */
    hasAnswer(alpha) { return this.condition(alpha) !== 'unknown'; }

    /** 'good', 'close', 'stalled' or 'unknown' at this angle. */
    condition(alpha) {
      const { stall, under, first, last } = this.polar;
      if (alpha > stall.alpha || alpha < under.alpha) return 'stalled';
      if (alpha > last || alpha < first) return 'unknown';
      return alpha >= stall.from || alpha <= under.from ? 'close' : 'good';
    }

    /** The angle at which ideal flow has the real lift. The surface pressure is best there. */
    pressureAngle(alpha) {
      return ['stalled', 'unknown'].includes(this.condition(alpha)) ? alpha : this.flow.matchingAngle(this.at(alpha).cl);
    }

    /** Angle, drag and degrees left before the stall at one lift coefficient, or null if this section cannot give it. Looks at every
     *  second degree only, so that all sections together take a second or two. The numbers are close to those of `polar`, not the same. */
    glance(cl) {
      const rows = [];
      for (let a = -8; a <= 20; a += 2) rows.push(this.computed(a));
      const range = E.dataRange(rows), nothing = { alpha: NaN, cl: NaN };
      if (!range) return null;
      const stall = E.stall(rows, this.shape.t, (this.five ? MODEL.five : MODEL).stall), real = new E.RealCurve(rows, [stall, nothing], this.shape, MODEL.stall.bendFrom);
      const read = (alpha, key) => E.interpolate(alpha, rows.map(r => r.alpha), rows.map(r => r[key]));
      const lift = alpha => real.at(alpha, { cl: read(alpha, 'cl'), cd: 1 }).cl;
      let low = rows[range[0]].alpha, high = Number.isNaN(stall.alpha) ? rows[range[1]].alpha : stall.alpha;
      const end = high;
      if (lift(low) > cl || lift(high) < cl) return null;
      for (let i = 0; i < 14; i++) { const middle = (low + high) / 2; if (lift(middle) < cl) low = middle; else high = middle; }
      const alpha = (low + high) / 2;
      return { alpha, cd: this.computed(alpha).cd, room: end - alpha };
    }

    /** The numbers people look for first, or null if XFoil has no answer at any angle. */
    get key() {
      if (this._key !== undefined) return this._key;
      const { rows, stall } = this.polar;
      if (rows.length < 4) return this._key = null;
      const most = value => rows.reduce((best, r) => value(r) > value(best) ? r : best);
      const glide = most(r => r.cl / r.cd), slick = most(r => -r.cd);
      const i = rows.findIndex((r, k) => k && rows[k - 1].cl < 0 && r.cl >= 0), a = rows[i - 1], b = rows[i];
      return this._key = {
        glide: glide.cl / glide.cd, glideAlpha: glide.alpha, glideCl: glide.cl, cd: slick.cd, cdCl: slick.cl,
        stall: stall.known ? stall : null, zeroLift: i > 0 ? a.alpha - a.cl * (b.alpha - a.alpha) / (b.cl - a.cl) : null,
        moment: i > 0 ? b.cm : null,
      };
    }
  }

  Object.assign(root, { Foil, readNumber, thickest, ALPHA, FAMILIES: FIVE ? [false, true] : [false] });
})(typeof window !== 'undefined' ? window : globalThis);
