/* The graphs: thin lines on a quiet grid, like XFLR5's.
 *
 *   const graph = new Graph(host, { title, x: 'angle of attack', y: 'Cl', along: 'x', pick, read, hover });
 *   graph.draw({
 *     x: {min, max, step, format},  y: {... , flip: true puts small values on top},
 *     lines: [{points: [[x, y], ...], colour: 0..5 or 'quiet', dashed, dotted, strong}],
 *     marks: [{x, y, colour, strong}],                the current operating point on each line
 *     dots:  [{points: [[x, y], ...], colour}],       wind-tunnel measurements
 *     zones: [{left, right, bottom, top}],            a grey box
 *     tags:  [{x, y, text, anchor, dx, dy}],
 *   })
 *
 * along      the axis you read along: 'x' for most graphs, 'y' for the drag polar
 * pick(v)    called with the value on that axis when the graph is pressed or dragged
 * read(v)    rows for the readout under the mouse: [{colour, name, value}]
 * hover      true for a graph that has a readout but nothing to pick
 * head       an element to put in place of the title, for example a list to choose from
 *
 * graph.follow(x, [[y, colour], ...]) moves a line and dots through a finished graph without drawing it again.
 */
(function (root) {
  'use strict';
  const round = v => Math.round(v * 10) / 10;
  const stroke = colour => colour === 'quiet' ? 'var(--soft)' : `var(--curve-${colour + 1})`;
  const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const PAD = { left: 46, right: 14, top: 12, bottom: 34 }, NARROW = 22;                     // px. A graph without a name on its x axis needs less room under it
  let clips = 0;

  class Graph {
    constructor(host, options) {
      Object.assign(this, { host, options, id: `clip-${++clips}` });
      host.classList.add('graph');
      host.innerHTML = (options.title && !options.head ? `<h3>${escape(options.title)}</h3>` : '')
        + '<div class="plot"><svg role="img"></svg><div class="now" hidden></div><div class="hair" hidden></div><div class="readout" hidden></div></div>';
      if (options.head) host.prepend(options.head);
      [this.plot, this.svg, this.now, this.hair, this.readout] = ['.plot', 'svg', '.now', '.hair', '.readout'].map(q => host.querySelector(q));
      new ResizeObserver(() => this.render()).observe(this.plot);
      if (options.pick || options.hover) this.listen();
    }

    /** Room under the grid. */
    get foot() { return this.options.x ? PAD.bottom : NARROW; }

    draw(spec) { this.spec = spec; this.render(); }

    render() {
      const W = this.plot.clientWidth, H = this.plot.clientHeight, s = this.spec;
      if (!s || !W || !H) return;
      const { x, y } = s, right = W - PAD.right, bottom = H - this.foot;
      const px = v => PAD.left + (v - x.min) / (x.max - x.min) * (right - PAD.left);
      const part = v => (v - y.min) / (y.max - y.min);
      const py = v => PAD.top + (y.flip ? part(v) : 1 - part(v)) * (bottom - PAD.top);
      Object.assign(this, { px, py, W, H });

      const inside = `<clipPath id="${this.id}"><rect x="${PAD.left}" y="${PAD.top - 5}" width="${right - PAD.left + 6}" height="${bottom - PAD.top + 10}"/></clipPath>`;
      const line = (kind, x1, y1, x2, y2) => `<line class="${kind}" x1="${round(x1)}" y1="${round(y1)}" x2="${round(x2)}" y2="${round(y2)}"/>`;
      const text = (words, x, y, anchor = 'start', kind = 'axis') => `<text class="${kind}" x="${round(x)}" y="${round(y)}" text-anchor="${anchor}">${escape(words)}</text>`;
      const label = (axis, v) => axis.format ? axis.format(v) : v;

      // The grid with its numbers, and the names of the axes.
      const out = [inside];
      for (const v of ticks(x)) {
        out.push(line(v === 0 && x.min < 0 ? 'zero' : 'grid', px(v), PAD.top, px(v), bottom), text(label(x, v), px(v), bottom + 15, 'middle'));
      }
      const up = ticks(y), close = up.length > 1 && Math.abs(py(up[1]) - py(up[0])) < 14;          // too flat for a number on every line
      up.forEach((v, i) => {
        out.push(line(v === 0 ? 'zero' : 'grid', PAD.left, py(v), right, py(v)));
        if (!close || i % 2 === 0) out.push(text(label(y, v), PAD.left - 7, py(v) + 4, 'end'));
      });
      if (this.options.x) out.push(text(this.options.x, right, H - 4, 'end'));
      if (this.options.y) out.push(text(this.options.y, PAD.left + 6, PAD.top + 14));

      // The data, cut off at the edges of the grid.
      out.push(`<g clip-path="url(#${this.id})">`);
      for (const z of s.zones || []) {
        const [left, top] = [px(z.left), py(z.top)];
        out.push(`<rect class="zone" x="${round(left)}" y="${round(top)}" width="${round(px(z.right) - left)}" height="${round(py(z.bottom) - top)}"/>`);
      }
      for (const l of s.lines || []) {
        const d = l.points.map(([a, b], i) => `${i ? 'L' : 'M'}${round(px(a))} ${round(py(b))}`).join('');
        out.push(`<path class="line${l.strong ? ' strong' : ''}${l.dashed ? ' dashed' : ''}${l.dotted ? ' dotted' : ''}" d="${d}" stroke="${stroke(l.colour)}"/>`);
      }
      for (const { points, colour } of s.dots || []) for (const [a, b] of points) {
        if (a < x.min || a > x.max || b < y.min || b > y.max) continue;
        out.push(`<circle class="tunnel" cx="${round(px(a))}" cy="${round(py(b))}" r="3.5" stroke="${stroke(colour)}"/>`);
      }
      for (const m of s.marks || []) {
        out.push(`<circle class="mark" cx="${round(px(m.x))}" cy="${round(py(m.y))}" r="${m.strong ? 5.5 : 4}" fill="${stroke(m.colour)}"/>`);
      }
      out.push('</g>');
      for (const t of s.tags || []) {
        const down = py(t.y) + (t.dy || 0);
        if (down > PAD.top + 10 && down < bottom - 4) out.push(text(t.text, px(t.x) + (t.dx || 0), down, t.anchor, 'tag'));      // else there is no room for it
      }
      this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      this.svg.setAttribute('aria-label', this.options.title || this.options.y);
      this.svg.innerHTML = out.join('');
      if (this.at) this.follow(...this.at);
    }

    follow(x, dots = []) {
      const { now, W, H, spec } = this;
      this.at = [x, dots];
      now.hidden = !spec || !W || x < spec.x.min || x > spec.x.max;
      if (now.hidden) return;
      now.style.cssText = `left:${this.px(x)}px;top:${PAD.top}px;bottom:${this.foot}px`;
      const top = PAD.top, low = H - this.foot;
      now.innerHTML = dots.map(([y, colour]) => `<i style="top:${Math.max(top, Math.min(low, this.py(y))) - top}px;background:${stroke(colour)}"></i>`).join('');
    }

    // ---- pointing at the graph
    listen() {
      const { plot } = this, { pick = v => this.show(v), along = 'x' } = this.options;
      const value = e => {
        const box = plot.getBoundingClientRect(), { x, y } = this.spec;
        if (along === 'x') return clamp(x.min + (e.clientX - box.left - PAD.left) / (this.W - PAD.left - PAD.right) * (x.max - x.min), x);
        return clamp(y.max - (e.clientY - box.top - PAD.top) / (this.H - PAD.top - this.foot) * (y.max - y.min), y);
      };
      plot.classList.add('pickable', along, ...(this.options.pick ? [] : ['only-read']));
      // A mouse picks at once. A finger has to tap or to slide along the axis, so that scrolling the page past a graph changes nothing.
      let start = null, sliding = false;
      const stop = () => { start = null; sliding = false; };
      plot.addEventListener('pointerdown', e => {
        if (e.button) return;
        this.show(null);
        start = { x: e.clientX, y: e.clientY };
        sliding = e.pointerType === 'mouse';
        if (sliding) { plot.setPointerCapture(e.pointerId); pick(value(e)); e.preventDefault(); }
      });
      plot.addEventListener('pointermove', e => {
        if (!start) { if (e.pointerType === 'mouse') this.show(value(e)); return; }
        const dx = Math.abs(e.clientX - start.x), dy = Math.abs(e.clientY - start.y);
        if (along === 'x' ? dx > 6 && dx > dy : dy > 6 && dy > dx) sliding = true;
        if (sliding) pick(value(e));
      });
      plot.addEventListener('pointerup', e => {
        const tap = start && Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 6;
        if (sliding || tap) pick(value(e));
        stop();
      });
      plot.addEventListener('pointercancel', stop);
      plot.addEventListener('pointerleave', () => this.show(null));
    }

    /** The hairline and the values under the mouse. show(null) hides them. */
    show(v) {
      const { hair, readout } = this, { read, along = 'x' } = this.options;
      const rows = v === null || !read ? null : read(v);
      hair.hidden = readout.hidden = !rows;
      if (!rows) return;
      if (along === 'x') hair.style.cssText = `left:${this.px(v)}px;top:${PAD.top}px;bottom:${this.foot}px;width:1px`;
      else hair.style.cssText = `top:${this.py(v)}px;left:${PAD.left}px;right:${PAD.right}px;height:1px`;
      const sample = colour => colour === undefined ? '' : `<i style="background:${stroke(colour)}"></i>`;
      readout.innerHTML = rows.map(r => `<p>${sample(r.colour)}${escape(r.name)} <b>${escape(r.value)}</b></p>`).join('');
      if (along === 'x') {
        const at = this.px(v), wide = readout.offsetWidth;
        readout.style.cssText = `top:${PAD.top}px;left:${at > this.W / 2 ? at - wide - 10 : at + 10}px`;
      } else readout.style.cssText = `right:${PAD.right + 4}px;top:${Math.min(this.py(v) + 8, this.H - this.foot - readout.offsetHeight)}px`;
    }
  }

  const clamp = (v, axis) => Math.max(axis.min, Math.min(axis.max, v));
  function ticks({ min, max, step }) {
    const out = [];
    for (let i = Math.ceil(min / step - 1e-6); i * step <= max + step * 1e-6; i++) out.push(i === 0 ? 0 : i * step);
    return out;
  }

  /** A round axis that holds the values, and at least min to max, in `most` steps at the most: {min, max, step}. */
  Graph.axis = (values, step, { min = 0, max = 1, most = 6 } = {}) => {
    values = values.filter(Number.isFinite);
    const low = Math.min(min, ...values), high = Math.max(max, ...values);
    while ((high - low) / step > most) step *= String(step).includes('5') ? 2 : 2.5;
    return { min: Math.floor(low / step + 1e-6) * step, max: Math.ceil(high / step - 1e-6) * step, step };
  };

  Graph.ticks = ticks;

  root.Graph = Graph;
})(window);
