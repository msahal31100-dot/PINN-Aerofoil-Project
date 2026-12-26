/* One line in the foil table: a NACA section at one Reynolds number, and everything the
 * networks say about it. Nothing here touches the page.
 *
 *   const foil = new Foil({ camber: 2, position: 4, thickness: 12, re: 3e6 });
 *   foil.at(4)        lift, drag, moment and transition at 4 degrees
 *   foil.polar        the same at every angle, plus where a real section should stall
 *   foil.beyond       true for sections past NACA 4424, where this project has no test data
 */
(function (root) {
  'use strict';
  const E = root.AirfoilEngine, MODEL = root.AIRFOIL_MODEL;
  const flowNet = new E.Network(MODEL.flow), viscousNet = new E.Network(MODEL.viscous);

  // Angles are worked out from -10 to 20 degrees and shown from -8 to 18.
  const ALPHA = { min: -8, max: 18, step: 0.5 };
  const LIMITS = MODEL.range;                    // camber 0 to 9, position 2 to 7, thickness 6 to 40

  /** The thickest section for this camber, in percent. Thicker ones come close to folding on the inside of the bend (fold() in src/naca.py). */
  function thickest(camber, position) {
    return Math.min(LIMITS.thickness[1], camber ? Math.floor(100 * LIMITS.fold * position ** 2 / camber + 1e-6) : Infinity);
  }

  /** '2412' -> {camber, position, thickness}, or {error} with a sentence for the user. */
  function readNumber(text) {
    const wrong = error => ({ error });
    if (text.length > 4) return wrong('That is a 5-digit section. Only 4-digit ones work here, like 2412.');
    if (!/^\d{4}$/.test(text)) return wrong('Type four digits, for example 2412.');
    const camber = +text[0], position = +text[1], thickness = +text.slice(2), [p0, p1] = LIMITS.position, [t0, t1] = LIMITS.thickness;
    if (camber > 0 && (position < p0 || position > p1)) return wrong(`The second digit is the camber position. It can be ${p0} to ${p1}.`);
    if (thickness < t0 || thickness > t1) return wrong(`The last two digits are the thickness. They can be ${String(t0).padStart(2, '0')} to ${t1}.`);
    if (thickness > thickest(camber, position)) {
      return wrong(`NACA ${text} is so thick, with its camber so far forward, that it almost folds near the nose. `
        + `${thickest(camber, position)} is the thickest that works with ${camber}% camber at ${position * 10}%.`);
    }
    return { camber, position: camber ? position : 4, thickness };
  }

  const flows = new Map();                       // ideal flow by NACA number, so two Reynolds numbers share it
  function flowOf(name, m, p, t) {
    if (!flows.has(name)) {
      if (flows.size > 60) flows.clear();
      flows.set(name, new E.AirfoilFlow(flowNet, m, p, t));
    }
    return flows.get(name);
  }

  class Foil {
    constructor({ camber, position, thickness, re }) {
      Object.assign(this, { camber, position, thickness, re });
      this.name = `${camber}${camber ? position : 0}${String(thickness).padStart(2, '0')}`;
      this.m = camber / 100; this.p = position / 10; this.t = thickness / 100;
      this.flow = flowOf(this.name, this.m, this.p, this.t);
      this.tunnel = MODEL.windTunnel.summary[this.name] || (this.name === '0012' ? {} : null);   // measured data, if any
      const { last, thickness: [thin, thick] } = MODEL.tested;
      this.beyond = +this.name > last || thickness < thin || thickness > thick;
    }

    /** Everything at one angle. `known` below 0.5 means XFoil mostly finds no answer there. */
    at(alpha) {
      const ideal = this.flow.lift(alpha);
      return { alpha, ideal, ...E.viscous(viscousNet, this.m, this.p, this.t, alpha, this.re, ideal) };
    }

    /** rows      every half degree on the slider
     *  answers   those of them for which XFoil, and so the network, has answers: from `first` to `last`
     *  stall     {known, alpha, cl, from, to} with the nose up, `under` the same with the nose down.
     *            The computed lift peaks too late and too high, so this comes from wind-tunnel tests
     *            instead (src/stall.py). The page says "close to stall" between from and to. */
    get polar() {
      if (this._polar) return this._polar;
      const all = [];
      for (let a = -10; a <= 20 + 1e-9; a += ALPHA.step) all.push(this.at(a));
      const range = E.dataRange(all), [first, last] = range ? range.map(i => all[i].alpha) : [Infinity, -Infinity], margin = MODEL.stall.angleMargin;
      const side = way => {
        const { alpha, cl } = E.stall(all, this.t, MODEL.stall, way), far = way * Infinity;
        if (Number.isNaN(alpha)) return { known: false, alpha: far, cl: far, from: far, to: far };
        return { known: true, alpha, cl, from: alpha - way * margin, to: alpha + way * margin };
      };
      const rows = all.filter(r => r.alpha >= ALPHA.min - 1e-9 && r.alpha <= ALPHA.max + 1e-9);
      return this._polar = { rows, answers: rows.filter(r => r.alpha >= first && r.alpha <= last), first, last, stall: side(1), under: side(-1) };
    }

    hasAnswer(alpha) { return alpha >= this.polar.first && alpha <= this.polar.last; }

    /** 'good', 'optimistic', 'close', 'stalled' or 'unknown' at this angle. */
    condition(alpha) {
      const { stall, under } = this.polar;
      if (alpha > stall.to || alpha < under.to) return 'stalled';
      if (!this.hasAnswer(alpha)) return 'unknown';
      if (alpha >= stall.from || alpha <= under.from) return 'close';
      return this.at(alpha).cl > (1 - MODEL.stall.liftMargin) * stall.cl ? 'optimistic' : 'good';
    }

    /** The angle at which ideal flow has the real lift. Pressure and picture are drawn there. */
    drawingAngle(alpha) {
      return ['stalled', 'unknown'].includes(this.condition(alpha)) ? alpha : this.flow.matchingAngle(this.at(alpha).cl);
    }

    /** The part of the polar a real section can reach, for the drag graphs. */
    get usable() {
      const { answers, stall, under } = this.polar;
      return answers.filter(r => r.alpha <= stall.alpha && r.alpha >= under.alpha && r.cl <= stall.cl);
    }
  }

  Object.assign(root, { Foil, readNumber, thickest, ALPHA });
})(typeof window !== 'undefined' ? window : globalThis);
