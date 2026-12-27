/* Airfoil flow engine.
 *
 * A JavaScript copy of the Python code in src/, so the page can run the trained
 * networks in the browser with nothing to install and no server:
 *
 *   makeShape and its camber lines  <->  src/families.py
 *   KarmanTrefftz, airfoilOutline   <->  src/conformal.py
 *   Network, flow PINN              <->  src/flow_pinn.py and src/flow.py
 *   viscous()                       <->  src/viscous_net.py
 *   dataRange, stall, RealCurve     <->  src/stall.py
 *
 * The weights come from model.js, which `python -m src.export_web` writes after
 * training. tests/test_web_engine.py checks that both versions give the same numbers.
 *
 * Complex numbers are kept as separate real and imaginary parts (re, im), because
 * JavaScript has no complex type.
 */
(function (root) {
  'use strict';

  const PI = Math.PI;
  const LOG_R_REF = Math.log(0.27);

  // ---------------------------------------------------------------- networks
  /** Decode base64 text into 32-bit numbers. */
  function decode(text) {
    const raw = typeof atob === 'function' ? atob(text) : Buffer.from(text, 'base64').toString('binary');
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Float32Array(bytes.buffer);
  }

  /** A fully connected tanh network. */
  class Network {
    constructor(spec) {                       // spec = {sizes: [5, 64, ..., 2], weights: base64, shape: scales, middle}
      this.sizes = spec.sizes;
      this.shape = spec.shape;                // how a shape goes in, `scales` and `middle` of src/families.py
      this.middle = spec.middle;
      const all = decode(spec.weights);
      this.layers = [];
      let at = 0;
      for (let l = 0; l + 1 < spec.sizes.length; l++) {
        const nIn = spec.sizes[l], nOut = spec.sizes[l + 1];
        this.layers.push({
          nIn, nOut,
          W: all.subarray(at, at + nIn * nOut),
          b: all.subarray(at + nIn * nOut, at + nIn * nOut + nOut),
        });
        at += nIn * nOut + nOut;
      }
      const widest = Math.max(...spec.sizes);
      this.h = new Float64Array(widest); this.dh = new Float64Array(widest);
      this.g = new Float64Array(widest); this.dg = new Float64Array(widest);
    }

    /** Output for input x. If dx is given, also the derivative in that direction. */
    run(x, dx) {
      let h = this.h, g = this.g, dh = this.dh, dg = this.dg;
      for (let i = 0; i < x.length; i++) { h[i] = x[i]; if (dx) dh[i] = dx[i]; }
      const last = this.layers.length - 1;
      for (let l = 0; l <= last; l++) {
        const { nIn, nOut, W, b } = this.layers[l];
        for (let o = 0, k = 0; o < nOut; o++) {
          let sum = b[o], dsum = 0;
          if (dx) for (let i = 0; i < nIn; i++, k++) { sum += W[k] * h[i]; dsum += W[k] * dh[i]; }
          else for (let i = 0; i < nIn; i++, k++) sum += W[k] * h[i];
          if (l < last) { const y = Math.tanh(sum); g[o] = y; dg[o] = (1 - y * y) * dsum; }
          else { g[o] = sum; dg[o] = dsum; }
        }
        [h, g] = [g, h];
        [dh, dg] = [dg, dh];
      }
      this.out = h; this.dout = dh;
      return h;
    }
  }

  // ---------------------------------------------------------------- geometry
  const A = [0.2969, -0.1260, -0.3516, 0.2843, -0.1036];      // closed trailing edge
  const A4_BLUNT = -0.1015;                                   // original NACA value

  /** NACA 4-digit: two parabolas that meet at p, where the camber is highest. */
  const parabolas = (m, p) => x => {
    const k = x < p ? m / (p * p) : m / ((1 - p) * (1 - p));
    return {
      y: x < p ? k * (2 * p * x - x * x) : k * (1 - 2 * p + 2 * p * x - x * x),
      slope: 2 * k * (p - x), curve: -2 * k,
    };
  };

  /** NACA 5-digit: a cubic up to r, then a straight line to the tail. */
  function cubicAndLine(m, p) {
    const r = cubicEnd(p), k = m / (p ** 3 - 3 * r * p * p + r * r * (3 - r) * p);
    return x => x < r
      ? { y: k * (x ** 3 - 3 * r * x * x + r * r * (3 - r) * x), slope: k * (3 * x * x - 6 * r * x + r * r * (3 - r)), curve: 6 * k * (x - r) }
      : { y: k * r ** 3 * (1 - x), slope: -k * r ** 3, curve: 0 };
  }

  /** Where the cubic ends, if the camber line is to be highest at p: solves p = r (1 - sqrt(r / 3)). */
  function cubicEnd(p) {
    let r = 1.35 * p;
    for (let i = 0; i < 8; i++) { const root = Math.sqrt(r / 3); r -= (r * (1 - root) - p) / (1 - 1.5 * root); }
    return r;
  }

  /** Maximum camber of the 5-digit line with this design lift coefficient (0.3 for NACA 230xx). */
  function camberForDesignLift(cl, p) {
    const r = cubicEnd(p);
    const n = (3 * r - 7 * r * r + 8 * r ** 3 - 4 * r ** 4) / Math.sqrt(r * (1 - r)) - 1.5 * (1 - 2 * r) * (PI / 2 - Math.asin(1 - 2 * r));
    return cl / n * (p ** 3 - 3 * r * p * p + r * r * (3 - r) * p);
  }

  /** A section: maximum camber m at position p, thickness t, all as shares of the chord, and its camber line. */
  const makeShape = (m, p, t, five = false) => ({ m, p, t, five, line: five ? cubicAndLine(m, p) : parabolas(m, p) });

  /** Surface point at x = (1 - cos beta)/2, and its derivative with respect to beta. */
  function surfacePoint({ t, line }, beta, side) {
    const x = 0.5 * (1 - Math.cos(beta)), dx = 0.5 * Math.sin(beta);
    const yt = 5 * t * (A[0] * Math.sin(beta / 2) + A[1] * x + A[2] * x * x + A[3] * x ** 3 + A[4] * x ** 4);
    const dyt = 5 * t * (0.5 * A[0] * Math.cos(beta / 2)
      + (A[1] + 2 * A[2] * x + 3 * A[3] * x * x + 4 * A[4] * x ** 3) * dx);
    const c = line(x), angle = Math.atan(c.slope), dangle = c.curve * dx / (1 + c.slope ** 2);
    const nx = -Math.sin(angle), ny = Math.cos(angle);        // unit normal to the camber line
    return {
      x: x + side * yt * nx, y: c.y + side * yt * ny,
      dx: dx + side * (dyt * nx - yt * dangle * ny),
      dy: c.slope * dx + side * (dyt * ny + yt * dangle * nx),
    };
  }

  /** x, y of the outline: trailing edge -> top -> nose -> bottom -> trailing edge. */
  function coordinates(shape, n = 80, blunt = false) {
    const keep = A[4];
    if (blunt) A[4] = A4_BLUNT;
    const pts = [];
    for (let i = n; i >= 0; i--) pts.push(surfacePoint(shape, PI * i / n, 1));
    for (let i = 1; i <= n; i++) pts.push(surfacePoint(shape, PI * i / n, -1));
    A[4] = keep;
    return pts.map(q => [q.x, q.y]);
  }

  /** (z - zTe)/(z - zNose) = [(zeta - zetaTe)/(zeta - zetaNose)]^n, see src/conformal.py */
  class KarmanTrefftz {
    constructor({ t, line }) {
      this.line = line;
      this.teSlope = Math.atan(line(1).slope);
      this.half = Math.atan(1.21125 * t * Math.cos(this.teSlope));
      this.n = 2 - 2 * this.half / PI;
      const nose = Math.atan(line(0).slope), d = 0.5 * 1.1019 * t * t;
      this.zx = d * Math.cos(nose); this.zy = d * Math.sin(nose);          // z_nose
      this.ex = (1 - this.zx) / (2 * this.n); this.ey = -this.zy / (2 * this.n);   // zeta_te = -zeta_nose
    }

    belowCamberLine(x, y) {
      return y < this.line(Math.min(1, Math.max(0, x))).y;
    }

    /** Physical plane -> circle plane. Returns [re, im]. */
    toCircle(x, y, below) {
      const ax = x - 1, ay = y, bx = x - this.zx, by = y - this.zy;
      let angle = Math.atan2(ay * bx - ax * by, ax * bx + ay * by);
      if (below && angle > PI / 2) angle -= 2 * PI;
      else if (!below && angle < -PI / 2) angle += 2 * PI;
      const size = Math.pow((ax * ax + ay * ay) / (bx * bx + by * by), 0.5 / this.n);
      const rx = size * Math.cos(angle / this.n), ry = size * Math.sin(angle / this.n);
      // zeta = zeta_te (1 + root)/(1 - root)
      const nx = 1 + rx, ny = ry, dx = 1 - rx, dy = -ry, d2 = dx * dx + dy * dy;
      const qx = (nx * dx + ny * dy) / d2, qy = (ny * dx - nx * dy) / d2;
      return [this.ex * qx - this.ey * qy, this.ex * qy + this.ey * qx];
    }

    /** Circle plane -> physical plane. */
    toPhysical(cx, cy) {
      const ax = cx - this.ex, ay = cy - this.ey, bx = cx + this.ex, by = cy + this.ey;
      const b2 = bx * bx + by * by;
      const angle = Math.atan2(ay * bx - ax * by, ax * bx + ay * by) * this.n;
      const size = Math.pow((ax * ax + ay * ay) / b2, 0.5 * this.n);
      const px = size * Math.cos(angle), py = size * Math.sin(angle);
      const nx = 1 - (px * this.zx - py * this.zy), ny = -(px * this.zy + py * this.zx);
      const dx = 1 - px, dy = -py, d2 = dx * dx + dy * dy;
      return [(nx * dx + ny * dy) / d2, (ny * dx - nx * dy) / d2];
    }

    /** dz/dzeta = (z - zTe)(z - zNose) / ((zeta - zetaTe)(zeta - zetaNose)) */
    stretch(x, y, cx, cy) {
      const ax = x - 1, bx = x - this.zx, by = y - this.zy;
      const nx = ax * bx - y * by, ny = ax * by + y * bx;
      const dx = cx * cx - cy * cy - (this.ex ** 2 - this.ey ** 2), dy = 2 * cx * cy - 2 * this.ex * this.ey;
      const d2 = dx * dx + dy * dy;
      return [(nx * dx + ny * dy) / d2, (ny * dx - nx * dy) / d2];
    }
  }

  /** The airfoil in the circle plane: ln R and its slope as functions of theta. */
  function airfoilOutline(shape, n = 100) {
    const map = new KarmanTrefftz(shape), N = 2 * n + 1;
    const pts = [];
    for (let i = n; i >= 0; i--) { const q = surfacePoint(shape, PI * i / n, 1); q.dx = -q.dx; q.dy = -q.dy; q.below = false; pts.push(q); }
    for (let i = 1; i <= n; i++) { const q = surfacePoint(shape, PI * i / n, -1); q.below = true; pts.push(q); }
    for (const q of pts) [q.cx, q.cy] = map.toCircle(q.x, q.y, q.below);
    pts[0].cx = pts[N - 1].cx = map.ex; pts[0].cy = pts[N - 1].cy = map.ey;

    let sx = 0, sy = 0, total = 0;                            // centroid, weighted by arc length
    for (let i = 1; i < N; i++) {
      const a = pts[i - 1], b = pts[i], len = Math.hypot(b.cx - a.cx, b.cy - a.cy);
      sx += 0.5 * (a.cx + b.cx) * len; sy += 0.5 * (a.cy + b.cy) * len; total += len;
    }
    const center = [sx / total, sy / total];

    const theta = new Float64Array(N), logR = new Float64Array(N), slope = new Float64Array(N);
    const c = Math.atan2(-map.zy, 1 - map.zx) - map.n * Math.atan2(2 * map.ey, 2 * map.ex);
    for (let i = 0; i < N; i++) {
      const q = pts[i], ax = q.cx - center[0], ay = q.cy - center[1];
      logR[i] = 0.5 * Math.log(ax * ax + ay * ay);
      let a = Math.atan2(ay, ax);
      if (i > 0) while (a < theta[i - 1]) a += 2 * PI;
      theta[i] = a;
      let tx, ty;                                             // direction of the mapped curve
      if (i === 0) { const w = (PI + map.teSlope - map.half - c) / map.n; tx = Math.cos(w); ty = Math.sin(w); }
      else if (i === N - 1) { const w = (-PI + map.teSlope + map.half - c) / map.n; tx = -Math.cos(w); ty = -Math.sin(w); }
      else {
        const g = map.stretch(q.x, q.y, q.cx, q.cy), g2 = g[0] * g[0] + g[1] * g[1];
        tx = (q.dx * g[0] + q.dy * g[1]) / g2; ty = (q.dy * g[0] - q.dx * g[1]) / g2;
      }
      slope[i] = (tx * ax + ty * ay) / (ty * ax - tx * ay);
    }
    return { map, center, theta, logR, slope, x: pts.map(q => q.x), y: pts.map(q => q.y) };
  }

  /** Straight-line lookup in a table that covers one full turn. */
  function lookup(table, theta, value) {
    const N = theta.length;
    let a = value - theta[0];
    a -= 2 * PI * Math.floor(a / (2 * PI));
    a += theta[0];
    let lo = 0, hi = N - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (theta[mid] <= a) lo = mid; else hi = mid; }
    const f = (a - theta[lo]) / (theta[hi] - theta[lo]);
    return table[lo] + f * (table[hi] - table[lo]);
  }

  // ---------------------------------------------------------------- potential flow
  const BLEND = 4, WAVES = 4;                      // same as in src/flow_pinn.py
  const DEG = PI / 180;

  /** A shape the way both networks take it: camber, camber x (position - middle), thickness, each about -1 to 1. */
  function shapeInputs(net, { m, p, t }) {
    const [camber, bend, middle, half] = net.shape;
    return [m / camber, m * (p - net.middle) / bend, (t - middle) / half];
  }

  /** Potential flow around one airfoil at any angle of attack (src/flow.py). */
  class AirfoilFlow {
    constructor(net, shape, n = 100) {
      this.net = net;
      const o = this.outline = airfoilOutline(shape, n);
      this.map = o.map;
      this.input = new Float64Array(2 * WAVES + 3);
      this.input.set(shapeInputs(net, shape), 2 * WAVES);
      this.along = new Float64Array(2 * WAVES + 3);   // derivative of the inputs with respect to s

      const far = this.corrections(0, 0, LOG_R_REF);
      this.radius = Math.exp(far.u);
      this.vInf = far.v;
      this.zeroLift = o.theta[0] - this.corrections(1, o.theta[0], o.logR[0]).v + this.vInf;   // radians
    }

    /** What the network says at one point: [nu, v]. With `derivative` also how both change along s: [nu, v, nu_s, v_s]. */
    ask(s, theta, derivative = false) {
      const x = this.input, c = Math.cos(theta), q = Math.sin(theta);
      let ck = 1, qk = 0, power = 1;                                 // cos(k theta), sin(k theta), s^(k-1)
      for (let k = 1; k <= WAVES; k++) {
        [ck, qk] = [ck * c - qk * q, ck * q + qk * c];
        x[2 * k - 2] = power * s * ck; x[2 * k - 1] = power * s * qk;
        if (derivative) { this.along[2 * k - 2] = k * power * ck; this.along[2 * k - 1] = k * power * qk; }
        power *= s;
      }
      const out = this.net.run(x, derivative ? this.along : null), d = this.net.dout;
      return derivative ? [0.1 * out[0], 0.1 * out[1], 0.1 * d[0], 0.1 * d[1]] : [0.1 * out[0], 0.1 * out[1]];
    }

    /** u and v, with the surface condition built in: on the airfoil (s = 1) u is ln R, whatever the network says. */
    corrections(s, theta, logR) {
      const [nu, v] = this.ask(s, theta);
      return { u: LOG_R_REF + s ** BLEND * (logR - LOG_R_REF) + (1 - s * s) * nu, v, nu };
    }

    /** Ideal lift coefficient at an angle in degrees. */
    lift(alpha) { return 8 * PI * this.radius * Math.sin(alpha * DEG - this.zeroLift); }

    /** The angle at which the ideal flow has this lift coefficient. */
    matchingAngle(cl) {
      const ratio = Math.max(-1, Math.min(1, cl / (8 * PI * this.radius)));
      return (Math.asin(ratio) + this.zeroLift) / DEG;
    }

    /**
     * What a point needs to know about the airfoil, once and for all angles of attack:
     * F, where the PINN puts it in the plane of the perfect circle, and D = dF/dz, how much
     * that map stretches there. Writes Fx, Fy, Dx, Dy into `out` starting at `at`.
     */
    place(s, theta, logR, u, v, us, vs, x, y, out, at) {
      const r = Math.exp(logR) / Math.max(s, 1e-12);
      const cx = this.outline.center[0] + r * Math.cos(theta), cy = this.outline.center[1] + r * Math.sin(theta);
      const size = Math.exp(-u) * r, turn = theta - v;                // F = size e^(i turn)
      out[at] = size * Math.cos(turn); out[at + 1] = size * Math.sin(turn);
      const ex = 1 + s * us, ey = s * vs;                            // dF/dzeta = F (ex + i ey) / (zeta - center)
      const scale = size / r, c = Math.cos(-v) * scale, q = Math.sin(-v) * scale;
      const nx = c * ex - q * ey, ny = c * ey + q * ex;
      const g = this.map.stretch(x, y, cx, cy), g2 = g[0] * g[0] + g[1] * g[1];   // dz/dzeta
      out[at + 2] = (nx * g[0] + ny * g[1]) / g2; out[at + 3] = (ny * g[0] - nx * g[1]) / g2;
    }

    /** A and G for one angle of attack. */
    freeStream(alpha) {
      const a = alpha * DEG, turn = this.vInf - a;
      return { ax: this.radius * Math.cos(turn), ay: this.radius * Math.sin(turn),
        g: 4 * PI * this.radius * Math.sin(a - this.zeroLift) };
    }

    /** x, y and Cp along the outline (trailing edge -> top -> nose -> bottom). */
    surfacePressure(alpha) {
      const o = this.outline, N = o.theta.length;
      if (!this.surface) {
        this.surface = new Float64Array(4 * N);
        for (let i = 1; i < N - 1; i++) {
          const { u, v, nu } = this.corrections(1, o.theta[i], o.logR[i]);
          const us = BLEND * (o.logR[i] - LOG_R_REF) - 2 * nu, vs = o.slope[i] * (1 + us);
          this.place(1, o.theta[i], o.logR[i], u, v, us, vs, o.x[i], o.y[i], this.surface, 4 * i);
        }
      }
      const stream = this.freeStream(alpha), cp = new Float64Array(N);
      cp[0] = cp[N - 1] = 1;
      for (let i = 1; i < N - 1; i++) cp[i] = 1 - speedSquared(this.surface, 4 * i, stream);
      return { x: o.x, y: o.y, cp };
    }

    /**
     * Ask the network about points on rings around the airfoil, once per shape. Its answers are smooth,
     * so between these points they are interpolated. Needed before placeAt(), velocityAt() and mesh().
     */
    buildField(rings = 15, spokes = 60) {
      const values = new Float64Array(4 * rings * (spokes + 1));
      for (let i = 0; i < rings; i++) {
        const row = 4 * i * (spokes + 1);
        for (let j = 0; j < spokes; j++) values.set(this.ask(ringPosition(i / (rings - 1)), this.outline.theta[0] + 2 * PI * j / spokes, true), row + 4 * j);
        values.copyWithin(row + 4 * spokes, row, row + 4);            // the last spoke is the first one again
      }
      this.field = { rings, spokes, values };
      this.meshes = {};
    }

    /** Place a point outside the airfoil. `turn` is its direction, counted from the trailing edge, 0 to 2 pi. */
    placePoint(s, turn, logR, x, y, out, at) {
      const { rings, spokes: M, values: v } = this.field, edge = logR - LOG_R_REF, w = 1 - s * s;
      const spoke = turn / (2 * PI) * M, j = Math.min(M - 1, spoke | 0), fj = spoke - j;
      const ring = Math.min(rings - 1.001, ringIndex(s) * (rings - 1)), i = ring | 0, fi = ring - i;
      const a = 4 * (i * (M + 1) + j), b = a + 4 * (M + 1);
      const mix = c => (1 - fi) * ((1 - fj) * v[a + c] + fj * v[a + 4 + c]) + fi * ((1 - fj) * v[b + c] + fj * v[b + 4 + c]);
      const nu = mix(0), u = LOG_R_REF + s ** BLEND * edge + w * nu, us = BLEND * s ** (BLEND - 1) * edge - 2 * s * nu + w * mix(2);
      this.place(s, turn + this.outline.theta[0], logR, u, mix(1), us, mix(3), x, y, out, at);
    }

    /** The same for a point given by x and y. Returns false inside the airfoil. */
    placeAt(x, y, out, at) {
      const o = this.outline, [cx, cy] = this.map.toCircle(x, y, this.map.belowCamberLine(x, y));
      const ax = cx - o.center[0], ay = cy - o.center[1], angle = Math.atan2(ay, ax) - o.theta[0];
      const turn = angle - 2 * PI * Math.floor(angle / (2 * PI)), logR = lookup(o.logR, o.theta, o.theta[0] + turn);
      const s = Math.exp(logR) / Math.hypot(ax, ay);
      if (!(s < 1)) return false;
      this.placePoint(s, turn, logR, x, y, out, at);
      return true;
    }

    /** Velocity [ux, uy] at any point (axes fixed to the airfoil), or null inside it. */
    velocityAt(x, y, stream) {
      return this.placeAt(x, y, SCRATCH, 0) ? velocity(SCRATCH, 0, stream) : null;
    }

    /** A mesh that fits around the airfoil, to draw streamlines on. As fine as you like: it does not ask the network again. */
    mesh(rings, spokes) {
      const name = `${rings} x ${spokes}`, o = this.outline, n = rings * (spokes + 1);
      if (this.meshes[name]) return this.meshes[name];
      const m = this.meshes[name] = { rings, spokes, x: new Float32Array(n), y: new Float32Array(n), place: new Float64Array(4 * n), psi: new Float64Array(n) };
      for (let i = 0, k = 0; i < rings; i++) for (let j = 0; j <= spokes; j++, k++) {
        const s = ringPosition(i / (rings - 1)), turn = 2 * PI * j / spokes, theta = o.theta[0] + turn;
        const logR = lookup(o.logR, o.theta, theta), r = Math.exp(logR) / s;
        [m.x[k], m.y[k]] = this.map.toPhysical(o.center[0] + r * Math.cos(theta), o.center[1] + r * Math.sin(theta));
        this.placePoint(s, turn, logR, m.x[k], m.y[k], m.place, 4 * k);
      }
      return m;
    }

    /**
     * Streamlines are the lines along which the stream function keeps its value, and the stream
     * function is what the PINN gives. So they are drawn like contour lines on a map: every
     * mesh cell is cut into two triangles, and each triangle gives a short straight piece.
     * Returns the pieces as [x1, y1, x2, y2, ...] in chords.
     */
    streamlines(alpha, spacing, { rings, spokes, x, y, place, psi }) {
      const stream = this.freeStream(alpha), pieces = [];
      for (let k = 0; k < psi.length; k++) psi[k] = streamFunction(place, 4 * k, stream) / spacing;
      const cut = (a, b, c) => {                                       // corners of one triangle
        const low = Math.min(psi[a], psi[b], psi[c]), high = Math.max(psi[a], psi[b], psi[c]);
        for (let level = Math.ceil(low - 0.5) + 0.5; level < high; level++) {
          for (const [p, q] of [[a, b], [b, c], [c, a]]) {             // it crosses two of the three sides
            if ((psi[p] < level) === (psi[q] < level)) continue;
            const part = (level - psi[p]) / (psi[q] - psi[p]);
            pieces.push(x[p] + part * (x[q] - x[p]), y[p] + part * (y[q] - y[p]));
          }
        }
      };
      for (let i = 0; i + 1 < rings; i++) for (let j = 0; j < spokes; j++) {
        const a = i * (spokes + 1) + j, b = a + 1, c = a + spokes + 1, d = c + 1;
        cut(a, b, d); cut(a, d, c);
      }
      return pieces;
    }
  }

  // Rings are dense near the airfoil and reach about 3.5 chords out (s = 1 ... 0.074).
  const REACH = 2.6, CROWDING = 1.35;
  const ringPosition = f => Math.exp(-REACH * f ** CROWDING);
  const ringIndex = s => (-Math.log(s) / REACH) ** (1 / CROWDING);
  const SCRATCH = new Float64Array(4);

  /** Velocity [ux, uy] at a placed point: the textbook cylinder flow, times D. */
  function velocity(place, at, e) {
    const fx = place[at], fy = place[at + 1], dx = place[at + 2], dy = place[at + 3], size = fx * fx + fy * fy;
    const ix = fx / size, iy = -fy / size, i2x = ix * ix - iy * iy, i2y = 2 * ix * iy;        // 1/F and 1/F^2
    const wx = e.ax - (e.ax * i2x + e.ay * i2y) - e.g / (2 * PI) * iy;                       // dw/dF = A - conj(A)/F^2 + iG/(2 pi F)
    const wy = e.ay - (e.ax * i2y - e.ay * i2x) + e.g / (2 * PI) * ix;
    return [wx * dx - wy * dy, -(wx * dy + wy * dx)];
  }
  function speedSquared(place, at, e) { const [ux, uy] = velocity(place, at, e); return ux * ux + uy * uy; }

  /** Stream function at a placed point: the imaginary part of w = A F + conj(A)/F + iG/(2 pi) ln F. Zero on the airfoil. */
  function streamFunction(place, at, e) {
    const fx = place[at], fy = place[at + 1], size = fx * fx + fy * fy;
    return (e.ax * fy + e.ay * fx) - (e.ax * fy + e.ay * fx) / size + e.g / (4 * PI) * Math.log(size);
  }

  // ---------------------------------------------------------------- viscous network
  const sigmoid = x => 1 / (1 + Math.exp(-x));

  /** Real lift, drag, moment, transition points, and how sure to be (src/viscous_net.py). */
  function viscous(net, shape, alpha, reynolds, idealLift) {
    const x = [...shapeInputs(net, shape), alpha / 15, (Math.log10(reynolds) - 6.1) / 0.95];
    const here = Array.from(net.run(x)).slice(0, 6);
    const mirror = net.run([-x[0], -x[1], x[2], -x[3], x[4]]);        // the airfoil upside down
    return {
      cl: 0.5 * (here[0] - mirror[0]) + idealLift,
      cd: Math.exp(-4.6 + 0.5 * (here[1] + mirror[1])),
      cm: 0.05 * (here[2] - mirror[2]),
      xtrTop: sigmoid(here[3] + mirror[4]),
      xtrBottom: sigmoid(here[4] + mirror[3]),
      known: sigmoid(here[5] + mirror[5]),                            // chance that XFoil has a solution here
    };
  }

  // ---------------------------------------------------------------- stall
  // `rows` is a sweep: [{alpha, cl, known, ...}, ...] with rising angles.

  /** First and last row where the networks have something to go by, or null. */
  function dataRange(rows) {
    let first = 0;
    rows.forEach((r, i) => { if (r.known > rows[first].known) first = i; });
    let last = first;
    if (rows[first].known <= 0.5) return null;
    while (last + 1 < rows.length && rows[last + 1].known > 0.3) last++;
    while (first > 0 && rows[first - 1].known > 0.3) first--;
    while (rows[last].known <= 0.5) last--;
    while (rows[first].known <= 0.5) first++;
    return [first, last];
  }

  /** Walk along the lift curve, way = 1: nose up, -1: nose down. Returns [row, is it a real peak]. */
  function computedPeak(rows, first, last, way) {
    let start = 0;
    rows.forEach((r, i) => { if (Math.abs(r.cl - 0.1) < Math.abs(rows[start].cl - 0.1)) start = i; });
    let peak = Math.min(last, Math.max(first, start));
    for (let i = peak; i >= first && i <= last; i += way) {
      if (way * (rows[peak].cl - rows[i].cl) > 0.1) return [peak, true];
      if (way * (rows[i].cl - rows[peak].cl) > 0) peak = i;
    }
    return [peak, peak !== (way > 0 ? last : first)];
  }

  /** Straight-line reading of a table, held constant beyond its ends (like numpy.interp). */
  function interpolate(x, xs, ys) {
    if (x <= xs[0]) return ys[0];
    let i = 1;
    while (i < xs.length - 1 && x > xs[i]) i++;
    return x >= xs[i] ? ys[i] : ys[i - 1] + (x - xs[i - 1]) / (xs[i] - xs[i - 1]) * (ys[i] - ys[i - 1]);
  }

  /** Angle and lift at which a real section of thickness t should stall. Both NaN if XFoil has no answer up to there.
   *  `table` holds what the wind-tunnel sections did, by thickness (written into model.js by src/export_web.py). */
  function stall(rows, t, table, way = 1) {
    const range = dataRange(rows);
    if (!range) return { alpha: NaN, cl: NaN };
    const [first, last] = range, [peak, realPeak] = computedPeak(rows, first, last, way);
    let angle = interpolate(100 * t, table.thickness, table.angle);
    if (realPeak) angle = Math.min(angle, Math.max(0, table.peakShare * way * rows[peak].alpha));
    const known = angle <= way * rows[way > 0 ? last : first].alpha;
    const lift = interpolate(way * angle, rows.map(r => r.alpha), rows.map(r => r.cl));
    return { alpha: known ? way * angle : NaN, cl: known ? interpolate(100 * t, table.thickness, table.keep) * lift : NaN };
  }

  // ---------------------------------------------------------------- the lift curve of a real section
  const smooth = x => { const s = Math.max(0, Math.min(1, x)); return s * s * (3 - 2 * s); };

  /** Lift and drag of a flat plate at a steep angle (Hoerner), a fair picture of any stalled section. */
  function flatPlate(alpha) {
    const a = Math.abs(alpha) * DEG, force = Math.sin(a) / (0.222 * Math.sin(a) + 0.283);
    return { cl: Math.sign(alpha) * force * Math.cos(a), cd: force * Math.sin(a) };
  }

  /**
   * The computed lift curve, bent so that it ends in the stall that wind tunnels found (RealSection in src/stall.py).
   * `rows` is the computed sweep, `stalls` what stall() says for nose up and nose down.
   */
  class RealCurve {
    constructor(rows, stalls, shape, bendFrom) {
      const camber = shape.five ? 0 : 100 * shape.m;               // the 230 sections drop suddenly although they are cambered
      this.fade = Math.min(10, Math.max(2, 2 + 0.6 * (100 * shape.t - 12) + 1.5 * camber));
      this.keep = 1 - bendFrom;
      const range = dataRange(rows);
      this.sides = !range ? [] : [1, -1].map(way => {
        const edge = rows[range[way > 0 ? 1 : 0]], { alpha, cl } = stalls[way > 0 ? 0 : 1];
        if (Number.isNaN(alpha)) return { way, start: Infinity, stall: way * edge.alpha, clmax: way * edge.cl, known: false };
        const top = way * cl, walk = way > 0 ? rows : [...rows].reverse();
        let zero = 0, i = 0;
        walk.forEach((r, k) => { if (Math.abs(r.cl) < Math.abs(walk[zero].cl)) zero = k; });
        for (i = zero + 1; i < walk.length - 1 && way * walk[i].cl < bendFrom * top; i++);
        const a = walk[i - 1], b = walk[i], slope = way * (b.cl - a.cl) / (way * (b.alpha - a.alpha));
        const start = way * a.alpha + (bendFrom * top - way * a.cl) / slope;
        return { way, start, stall: way * alpha, clmax: top, power: Math.max(1, slope * (way * alpha - start) / (this.keep * top)), known: true };
      });
    }

    /** Lift, drag and whether the air has broken away, from what the networks say at this angle. */
    at(alpha, computed) {
      let { cl, cd } = computed, stalled = false;
      for (const { way, start, stall, clmax, power } of this.sides) {
        const a = way * alpha;
        if (a > start) cl = way * (clmax - this.keep * clmax * (1 - Math.min(1, (a - start) / (stall - start))) ** power);
        if (a > stall) {
          const gone = smooth((a - stall) / this.fade), plate = flatPlate(alpha);
          cl = (1 - gone) * way * clmax + gone * plate.cl;
          cd = (1 - gone) * cd + gone * plate.cd;
          stalled = true;
        }
      }
      return { cl, cd, stalled };
    }
  }

  /**
   * How far back the air stays on the surface, as a share of the chord. In Kirchhoff's flow with a free wake the lost
   * lift tells: cl / (cl with the air attached all the way) = ((1 + sqrt f) / 2)^2.
   */
  function attachedUpTo(cl, attachedCl) {
    if (Math.abs(attachedCl) < 0.4) return 1;                      // near zero lift there is nothing to compare
    const root = 2 * Math.sqrt(Math.max(0, Math.min(1, cl / attachedCl))) - 1;
    return Math.max(0, root) ** 2;
  }

  const api = {
    PI, LOG_R_REF, Network, KarmanTrefftz, AirfoilFlow, RealCurve, makeShape, camberForDesignLift, airfoilOutline, coordinates, lookup, viscous,
    velocity, speedSquared, streamFunction, dataRange, computedPeak, stall, flatPlate, attachedUpTo, interpolate,
  };
  root.AirfoilEngine = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
