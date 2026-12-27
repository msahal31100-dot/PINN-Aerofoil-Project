/* The picture of the flow: the airfoil at its angle, streamlines, and a soft colour for
 * pressure or speed. It is drawn once per change and then stands still.
 *
 *   const view = new FlowView(host);
 *   view.draw(flow, { angle, tilt, colour: 'pressure' | 'speed' | 'none', lines, arrows, fade, wake, line })
 *
 * angle  the angle the ideal flow is worked out for,  tilt  the angle the airfoil is drawn at.
 * wake   { from, upper }: the air stays on the surface up to this share of the chord, on the upper or lower side.
 *        Behind that point ideal flow is not true, so a calm grey wake covers it. Its size is worked out from the
 *        lost lift, its shape is a sketch.
 *
 * Everything is stored in axes fixed to the airfoil and turned while drawing. The network has to
 * run again only when the shape changes, never when the angle does.
 */
(function (root) {
  'use strict';
  const E = root.AirfoilEngine, DEG = Math.PI / 180;
  // Quick and rough while something moves, fine a moment later: rings and spokes of the mesh for the streamlines,
  // and the number of cells for the colour.
  const MOVING = { mesh: [15, 72], cells: 2600 }, STILL = { mesh: [33, 180], cells: 7000 };
  const SPACING = 0.085;                           // between streamlines far away, in chords
  const PIVOT = 0.42;                              // the airfoil turns about this point of the chord

  class FlowView {
    constructor(host) {
      this.host = host;
      this.canvas = host.appendChild(document.createElement('canvas'));
      this.tint = document.createElement('canvas');
      this.colours();
      new ResizeObserver(() => { this.cells = null; this.render(); }).observe(host);
      document.fonts.ready.then(() => this.render());                  // the words in the picture need the font
    }

    /** Read the colours of the current theme from style.css. */
    colours() {
      const css = getComputedStyle(document.documentElement), pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      this.css = {}; this.rgb = {};
      for (const name of ['panel', 'ink', 'body', 'stream', 'suction', 'push', 'fast']) {
        pixel.fillStyle = this.css[name] = css.getPropertyValue(`--${name}`).trim();
        pixel.fillRect(0, 0, 1, 1);
        this.rgb[name] = [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3);
      }
    }

    draw(flow, options) {
      const shape = flow !== this.flow, turned = !this.options || options.angle !== this.options.angle;
      if (shape) { this.flow = flow; this.cells = null; }
      this.options = options;
      this.moving = shape || turned;
      this.render();
      clearTimeout(this.timer);
      if (this.moving) this.timer = setTimeout(() => { this.moving = false; this.render(); }, 140);
    }

    render() {
      const W = this.host.clientWidth, H = this.host.clientHeight, { flow, canvas } = this;
      if (!flow || !W || !H) return;
      if (!flow.field) flow.buildField();
      const dpr = Math.min(2, root.devicePixelRatio || 1), wide = Math.round(W * dpr), high = Math.round(H * dpr);
      if (canvas.width !== wide || canvas.height !== high) { canvas.width = wide; canvas.height = high; }
      this.paint(canvas.getContext('2d'), W, H, dpr);
    }

    /** Draw everything into a 2D context, W x H points large. */
    paint(g, W, H, dpr) {
      const { flow, options: o, css } = this, size = Math.min(W * 0.62, H * 1.75);      // points per chord
      const c = Math.cos(o.tilt * DEG), s = Math.sin(o.tilt * DEG);
      const at = (x, y) => [W / 2 + size * ((x - PIVOT) * c + y * s), H / 2 - size * (y * c - (x - PIVOT) * s)];
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = css.panel; g.fillRect(0, 0, W, H);
      if (o.colour !== 'none') this.paintColour(g, W, H, size);
      if (o.lines) this.paintStreamlines(g, at, Math.hypot(W, H) / 2 / size + 0.3);

      if (o.wake && o.wake.from < 0.97) this.paintWake(g, at, W, size, o.wake);

      const { x, y } = flow.outline;
      g.beginPath();
      for (let i = 0; i < x.length; i++) g[i ? 'lineTo' : 'moveTo'](...at(x[i], y[i]));
      g.closePath();
      g.fillStyle = css.body; g.fill();
      g.strokeStyle = o.line; g.lineWidth = 1.75; g.lineJoin = 'round'; g.stroke();
      if (o.arrows) this.paintArrows(g, at);
      if (o.transition) this.paintTransition(g, at, o.transition);
    }

    paintStreamlines(g, at, reach) {
      const p = this.flow.streamlines(this.options.angle, SPACING, this.flow.mesh(...(this.moving ? MOVING : STILL).mesh));
      g.beginPath();
      for (let i = 0; i < p.length; i += 4) {
        if (Math.abs(p[i] - PIVOT) > reach || Math.abs(p[i + 1]) > reach) continue;         // far outside the picture
        g.moveTo(...at(p[i], p[i + 1])); g.lineTo(...at(p[i + 2], p[i + 3]));
      }
      g.strokeStyle = this.css.stream; g.lineWidth = 1; g.stroke();
    }

    /** The air that has broken away: from the point where it leaves the surface, past the tail, to the edge of the picture. */
    paintWake(g, at, W, size, { from, upper }) {
      const { x, y } = this.flow.outline, half = (x.length - 1) / 2, side = upper ? -1 : 1, { css } = this;
      const index = k => upper ? half - k : half + k;                  // k counts from the nose along that side
      let start = 1;
      while (start < half - 1 && x[index(start)] < from) start++;
      const [sx, sy] = at(x[index(start)], y[index(start)]), [px, py] = at(x[index(start - 1)], y[index(start - 1)]), [tx, ty] = at(x[0], y[0]);
      const steep = Math.max(-1.2, Math.min(1.2, (sy - py) / Math.max(1e-6, sx - px)));     // the surface there. The air leaves along it
      const reach = Math.max(size * 0.5, tx - sx + size * 0.3), open = side * size * 0.05 * (1 - from);
      const edge = () => {
        g.moveTo(sx, sy);
        g.bezierCurveTo(sx + 0.3 * reach, sy + 0.3 * reach * steep, sx + 0.55 * reach, sy + open + 0.1 * reach * steep, Math.max(W, sx + reach), sy + 0.12 * reach * steep + open);
      };
      g.beginPath(); edge();
      g.lineTo(Math.max(W, sx + reach), ty - 0.4 * open);
      g.quadraticCurveTo(tx + 0.3 * size, ty, tx, ty);
      for (let k = half; k >= start; k--) g.lineTo(...at(x[index(k)], y[index(k)]));
      g.closePath();
      g.fillStyle = css.panel; g.fill();
      g.globalAlpha = 0.55; g.fillStyle = css.body; g.fill(); g.globalAlpha = 1;

      // A few slow eddies, larger further back.
      g.save(); g.clip(); g.strokeStyle = css.stream; g.lineWidth = 1.2; g.globalAlpha = 0.75;
      const thick = Math.abs(ty - sy);
      for (let i = 0; i < 6; i++) {
        const cx = sx + (tx - sx) * 0.55 + i * 0.3 * size, along = Math.min(1, (cx - sx) / Math.max(1, tx - sx));
        const r = Math.min(0.09 * size, 0.2 * thick * along + 0.012 * size), cy = sy + (ty - sy) * (i % 2 ? 0.34 : 0.68) * along, turn = i % 2 ? 1 : -1;
        g.beginPath();
        for (let a = 0; a < 9; a += 0.35) { const q = r * (1 - a / 11); g.lineTo(cx + q * Math.cos(turn * a + i), cy + 0.7 * q * Math.sin(turn * a + i)); }
        g.stroke();
      }
      g.restore();
      g.beginPath(); edge(); g.strokeStyle = css.stream; g.lineWidth = 1.2; g.stroke();
    }

    /** Pressure or speed as a soft colour: worked out for a coarse grid of cells and smoothed by stretching it. */
    paintColour(g, W, H, size) {
      const LEAN = 0.36;                                               // a tilted grid still has to cover the corners
      const wide = (W + LEAN * H) / size, tall = (H + LEAN * W) / size, count = (this.moving ? MOVING : STILL).cells;
      if (!this.cells || this.cells.count < count) this.placeCells(wide, tall, count);         // a turn keeps the fine cells it has

      const { nx, ny, step, place, copy, image } = this.cells, stream = this.flow.freeStream(this.options.angle), { suction, push, fast } = this.rgb;
      const speed = this.options.colour === 'speed';
      for (let k = 0; k < nx * ny; k++) {
        const v2 = E.speedSquared(place, 4 * copy[k], stream);         // speed squared, 1 far away. Cp = 1 - v2
        const strength = speed ? Math.sqrt(v2) / 1.9 - 0.25 : v2 > 1 ? (v2 - 1) / 1.9 : 0.85 * (1 - v2);
        image.data.set(speed ? fast : v2 > 1 ? suction : push, 4 * k);
        image.data[4 * k + 3] = 160 * Math.max(0, Math.min(1, strength)) ** 0.8;
      }
      this.tint.getContext('2d').putImageData(image, 0, 0);
      g.save();
      g.globalAlpha = this.options.fade ? 0.25 : 1;
      g.translate(W / 2, H / 2); g.rotate(this.options.tilt * DEG);
      g.imageSmoothingQuality = 'high';
      g.drawImage(this.tint, -nx * step * size / 2, -ny * step * size / 2, nx * step * size, ny * step * size);
      g.restore();
    }

    /** Ask the flow about every cell once per shape. After that, a new angle only needs a bit of arithmetic. */
    placeCells(wide, tall, count) {
      const step = Math.sqrt(wide * tall / count), nx = Math.ceil(wide / step), ny = Math.ceil(tall / step);
      const { flow } = this, place = new Float64Array(4 * nx * ny), copy = Int32Array.from({ length: nx * ny }, (_, k) => k), inside = [];
      for (let k = 0; k < nx * ny; k++) {
        const x = PIVOT + (k % nx + 0.5 - nx / 2) * step, y = (ny / 2 - Math.floor(k / nx) - 0.5) * step;
        if (!flow.placeAt(x, y, place, 4 * k)) inside.push([k, flow.map.belowCamberLine(x, y)]);
      }
      // Cells inside the airfoil take the colour just outside it, above or below, so that it does not fade towards the outline.
      for (const [k, below] of inside) if (!below) copy[k] = copy[k - nx];
      for (const [k, below] of inside.reverse()) if (below) copy[k] = copy[k + nx];
      this.cells = { count, nx, ny, step, place, copy, image: new ImageData(nx, ny) };
      this.tint.width = nx; this.tint.height = ny;
    }

    /** Pressure along the surface as arrows: away from it where the air pulls, towards it where it pushes. */
    paintArrows(g, at) {
      const { x, y, cp } = this.flow.surfacePressure(this.options.angle);
      g.lineWidth = 1.25;
      for (let i = 4; i < x.length - 4; i += 5) {
        const tx = x[i + 1] - x[i - 1], ty = y[i + 1] - y[i - 1], length = Math.hypot(tx, ty), nx = ty / length, ny = -tx / length;
        const long = 0.1 * Math.min(4, Math.abs(cp[i])), outside = [x[i] + nx * long, y[i] + ny * long], surface = [x[i], y[i]];
        const [from, to] = cp[i] < 0 ? [surface, outside] : [outside, surface];
        const [ax, ay] = at(...from), [bx, by] = at(...to), l = Math.hypot(bx - ax, by - ay);
        if (l < 3) continue;
        const ux = (bx - ax) / l, uy = (by - ay) / l, head = Math.min(5, l / 2);
        g.strokeStyle = cp[i] < 0 ? this.css.suction : this.css.push;
        g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by);
        g.moveTo(bx - head * (ux - 0.5 * uy), by - head * (uy + 0.5 * ux)); g.lineTo(bx, by); g.lineTo(bx - head * (ux + 0.5 * uy), by - head * (uy - 0.5 * ux));
        g.stroke();
      }
    }

    /** A small tick where the boundary layer turns turbulent, top and bottom. */
    paintTransition(g, at, [top, bottom]) {
      const { x, y } = this.flow.outline, half = (x.length - 1) / 2;
      g.font = '14px "Source Sans", sans-serif'; g.textAlign = 'center';
      for (const [share, from, to, way] of [[top, 0, half, -1], [bottom, half, x.length - 1, 1]]) {
        if (share > 0.99) continue;                                    // smooth all the way to the end
        let i = from;
        for (let k = from; k <= to; k++) if (Math.abs(x[k] - share) < Math.abs(x[i] - share)) i = k;
        const [px, py] = at(x[i], y[i]), word = [`turbulent from ${Math.round(100 * share)}%`, px, py + way * 14 + (way > 0 ? 11 : 0)];
        g.strokeStyle = this.css.ink; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(px, py); g.lineTo(px, py + way * 9); g.stroke();
        g.strokeStyle = this.css.panel; g.lineWidth = 4; g.globalAlpha = 0.75; g.strokeText(...word);
        g.globalAlpha = 1; g.fillStyle = this.css.ink; g.fillText(...word);
      }
      g.textAlign = 'start';
    }

    /** The picture with a title and notes under it, as a canvas to save. */
    snapshot(flow, options, title, notes) {
      const W = 1200, H = 640, foot = 58 + 24 * notes.length, out = document.createElement('canvas'), g = out.getContext('2d');
      out.width = W; out.height = H + foot;
      const { flow: shown, options: before, cells, moving } = this;
      if (!flow.field) flow.buildField();
      Object.assign(this, { flow, options, cells: null, moving: false });
      this.paint(g, W, H, 1);
      Object.assign(this, { flow: shown, options: before, cells, moving });
      if (cells) { this.tint.width = cells.nx; this.tint.height = cells.ny; }
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = this.css.panel; g.fillRect(0, H, W, foot);
      g.fillStyle = this.css.ink; g.font = '600 24px "Source Sans", sans-serif'; g.fillText(title, 24, H + 36);
      g.font = '18px "Source Sans", sans-serif';
      notes.forEach((note, i) => g.fillText(note, 24, H + 62 + 24 * i));
      return out;
    }
  }
  root.FlowView = FlowView;
})(window);
