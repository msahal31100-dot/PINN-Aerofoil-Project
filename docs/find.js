/* The Find tab: from what a wing has to do to the airfoils that can do it. All of them in one picture, the best as a list.
 *
 *   const tab = new FindTab(lab, hangar);
 *   tab.draw()       after a change of the aircraft, or when the tab opens
 */
(function (root) {
  'use strict';
  const { $, node, clip, fixed, degrees, reText, figures, drawing, outlinePath, plain } = root.Page;
  const MODEL = root.AIRFOIL_MODEL, WARNING = 'calculated / extrapolated numbers, not actual test data';
  const LOWEST = 2e5, HIGHEST = 1e7;                           // Reynolds numbers the networks know

  class FindTab {
    constructor(lab, hangar) {
      Object.assign(this, { lab, hangar, searches: 0, cells: [] });
      const kinds = [$('by-wing'), $('by-lift')];
      kinds.forEach((button, i) => button.addEventListener('click', () => {
        kinds.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
        $('fields-wing').hidden = i === 1; $('fields-lift').hidden = i === 0;
      }));
      $('find-form').addEventListener('submit', e => { e.preventDefault(); this.search(); });
      this.map = new AirfoilMap($('map'), cell => this.pick(cell));
    }

    draw() { this.hangar.update(); this.map.draw(); }
    colours() { this.map.draw(); }

    /** What the form asks for, or a sentence about what is wrong with it. */
    readForm() {
      const n = id => plain($(id).value), [low, high] = MODEL.range.thickness, byLift = $('fields-wing').hidden;
      let cl = n('f-cl'), re = n('f-re') * 1e6;
      if (!byLift) {
        const { mass, speed, span, straight, root: c0, tip, altitude } = this.lab.state.aircraft, area = span * (straight * c0 + (1 - straight) * (c0 + tip) / 2), air = root.Air.at(altitude);
        cl = 2 * mass * root.Air.GRAVITY / (air.density * (speed / 3.6) ** 2 * area); re = speed / 3.6 * area / span / air.viscosity;
      }
      const job = { cl, re, thin: Math.round(clip(n('f-thin'), low, high)), thick: Math.round(clip(n('f-thick'), low, high)), room: Math.max(0, n('f-room')), beyond: $('f-beyond').checked };
      if (![job.cl, job.re, job.thin, job.thick, job.room].every(Number.isFinite)) return 'Fill in every field with a number.';
      if (job.thin > job.thick) return 'The thinnest has to be smaller than the thickest.';
      if (job.re < 0.8 * LOWEST || job.re > 1.1 * HIGHEST) {
        return `That is a Reynolds number of ${reText(job.re)}. The networks know ${reText(LOWEST)} to 10 million, so change the speed or the chord.`;
      }
      return job;
    }

    async search() {
      const job = this.readForm(), mine = ++this.searches, table = document.querySelector('#find table');
      table.hidden = $('map').hidden = $('map-pick').hidden = true;
      if (typeof job === 'string') { $('find-note').textContent = job; return; }

      // Every section once, quickly. The page breathes in between, and a newer search stops this one.
      const cells = [], shapes = everySection();
      let pause = performance.now();
      for (const shape of shapes) {
        if (performance.now() - pause > 40) {
          $('find-note').textContent = `Checking ${figures(shapes.length)} airfoils, ${Math.round(100 * cells.length / shapes.length)}% done …`;
          await new Promise(done => setTimeout(done));
          if (mine !== this.searches) return;
          pause = performance.now();
        }
        const foil = new root.Foil({ ...shape, re: job.re }), seen = foil.glance(job.cl);
        cells.push({ ...shape, foil, ...seen, fits: Boolean(seen) && seen.room >= job.room });
      }
      this.job = job; this.cells = cells;

      // The list is worked out with the full curves, best first, one with test data always among them.
      const wanted = cells.filter(c => c.fits && c.thickness >= job.thin && c.thickness <= job.thick && (job.beyond || !c.foil.beyond)).sort((a, b) => a.cd - b.cd);
      const best = this.exact(wanted.slice(0, 30), job).slice(0, 10);
      if (!best.some(m => m.f.tunnel)) best.push(...this.exact(wanted.filter(c => c.foil.tunnel).slice(0, 3), job).slice(0, 1));
      const need = `The wing needs a lift coefficient of ${fixed(job.cl, 2)} at Reynolds number ${reText(job.re)}.`;
      $('find-note').textContent = best.length ? `${need} ${figures(wanted.length)} ${wanted.length === 1 ? 'section' : 'sections'} can do it. Least drag first.`
        : `${need} No section between ${job.thin}% and ${job.thick}% does that with ${job.room}° to spare. Try less room before stall, more wing area or more speed.`;
      $('matches').replaceChildren(...best.map(m => this.row(m, job)));
      table.hidden = !best.length;
      $('map').hidden = false;
      this.map.show(cells, job);
      if (best.length) this.pick(cells.find(c => c.foil.name === best[0].f.name));
    }

    exact(cells, { cl, room }) {
      return cells.map(({ foil: f }) => {
        const { rows, stall, last } = f.polar, k = rows.findIndex((r, i) => i > 0 && rows[i - 1].cl <= cl && r.cl >= cl);
        if (k < 1) return null;                                  // a real section does not reach this lift
        const a = rows[k - 1], b = rows[k], alpha = a.alpha + (cl - a.cl) / (b.cl - a.cl) * (b.alpha - a.alpha), left = Math.min(stall.alpha, last) - alpha;
        return left >= room - 0.5 ? { f, alpha, now: f.at(alpha), room: left } : null;
      }).filter(Boolean).sort((a, b) => a.now.cd - b.now.cd);
    }

    row({ f, alpha, now, room }, job) {
      const thumb = drawing('0 0 64 26', '', `<path d="${outlinePath(f.shape, 60, 2, 15)}"/>`);
      const tag = f.tunnel ? node('small', {}, 'wind-tunnel data') : f.beyond ? node('small', { class: 'amber', title: WARNING }, 'calculated only') : '';
      const row = node('tr', {},
        node('th', { class: 'name', scope: 'row' }, thumb, f.name, tag),
        ...[degrees(alpha), fixed(now.cd, 4), fixed(job.cl / now.cd, 0)].map(text => node('td', {}, text)),
        node('td', { class: 'wide' }, fixed(now.cm, 3)), node('td', {}, `${Math.floor(room)}°`),
        node('td', { class: 'end' }, node('button', { type: 'button' }, 'Open')));
      row.addEventListener('click', () => this.open(f, alpha));
      return row;
    }

    /** One airfoil of the map: say what it does, and offer to open it. */
    pick(cell) {
      const { foil, alpha, cd, room, fits } = cell, box = $('map-pick');
      this.map.choose(cell);
      const words = !cd ? 'cannot give this lift before it stalls.' : fits ? `Cd ${fixed(cd, 4)} at ${degrees(alpha)}, lift/drag ${fixed(this.job.cl / cd, 0)}, ${Math.floor(room)}° before the stall.`
        : `gives this lift, but only ${Math.max(0, Math.floor(room))}° before the stall.`;
      box.hidden = false;
      box.replaceChildren(node('p', {}, node('b', {}, `NACA ${foil.name}`), ` ${words}${foil.beyond ? ' Calculated only, no test data.' : ''}`),
        node('button', { type: 'button', onclick: () => this.open(foil, alpha === undefined ? 4 : alpha) }, 'Open'));
    }

    open(f, alpha) {
      const { lab } = this, re = clip(Math.round(this.job.re / 1e4) * 1e4, LOWEST, HIGHEST), shape = { five: f.five, camber: f.camber, position: f.position, thickness: f.thickness, re };
      lab.addOrReplace(shape);
      lab.setAlpha(alpha);
      lab.openView('polars'); scrollTo(0, 0);
    }
  }

  /** The digits of every section the page knows. */
  function everySection() {
    const all = [];
    for (const five of root.FAMILIES) {
      const { camber: [c0, c1], position: [p0, p1], thickness: [t0] } = five ? MODEL.five.range : MODEL.range;
      for (let camber = c0; camber <= c1; camber++) for (let position = camber ? p0 : 4; position <= (camber ? p1 : 4); position++) {
        for (let thickness = t0, end = root.thickest(camber, position, five); thickness <= end; thickness++) all.push({ five, camber, position, thickness });
      }
    }
    return all;
  }

  // ================================================================ the map: one small field per camber position, thickness across, camber up
  class AirfoilMap {
    constructor(host, picked) {
      Object.assign(this, { host, picked, canvas: host.querySelector('canvas'), cells: [] });
      new ResizeObserver(() => this.draw()).observe(host);
      const pick = e => { const cell = this.cellAt(e); if (cell) this.picked(cell); };
      let down = false;
      this.canvas.addEventListener('pointerdown', e => { down = true; pick(e); });
      this.canvas.addEventListener('pointermove', e => { if (down) pick(e); });
      for (const end of ['pointerup', 'pointercancel']) root.addEventListener(end, () => { down = false; });
      this.canvas.addEventListener('keydown', e => {
        const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
        if (!move || !this.chosen) return;
        e.preventDefault();
        const { field, thickness, camber } = this.chosen, next = field.cells.get(`${camber + move[1]} ${thickness + move[0]}`);
        if (next) this.picked(next);
      });
    }

    show(cells, job) {
      this.cells = cells; this.job = job; this.chosen = null;
      this.fields = [];
      for (const five of root.FAMILIES) {
        const range = five ? MODEL.five.range : MODEL.range;
        for (let position = range.position[0]; position <= range.position[1]; position++) {
          // Symmetric sections have no camber position. They are the lowest row of every field.
          const own = cells.filter(c => c.five === five && (c.position === position || !c.camber)), field = { five, position, range, cells: new Map() };
          for (const c of own) field.cells.set(`${c.camber} ${c.thickness}`, { ...c, field });
          this.fields.push(field);
        }
      }
      const drags = cells.filter(c => c.fits).map(c => c.cd).sort((a, b) => a - b);
      this.low = drags[0]; this.high = drags[Math.floor(0.88 * drags.length)];
      this.draw();
    }

    choose(cell) {
      const same = f => f.cells.get(`${cell.camber} ${cell.thickness}`);
      this.chosen = cell.field ? cell : same(this.fields.find(f => f.five === cell.five && f.position === cell.position) || this.fields[2]);
      this.draw();
    }

    draw() {
      const W = this.host.clientWidth, { canvas, fields } = this;
      if (!W || !fields || this.host.hidden) return;
      const css = name => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim(), across = W < 560 ? 2 : 3, gap = 16, left = 30;
      const wide = Math.floor((W - left - (across - 1) * gap) / across), tall = W < 560 ? 11 : 10;
      const count = f => f.range.thickness[1] - f.range.thickness[0] + 1, rows = f => f.range.camber[1] - (f.five ? f.range.camber[0] : 0) + 1;
      let y = 0, line = 0;
      this.fields.forEach((f, i) => {
        const column = i % across;
        if (!column) { y += line; line = 0; }
        Object.assign(f, { x: left + column * (wide + gap), y: y + 22, w: wide / count(f), h: tall, rows: rows(f) });
        line = Math.max(line, 22 + f.rows * tall + 26);
      });
      const H = y + line, dpr = Math.min(2, root.devicePixelRatio || 1), g = canvas.getContext('2d');
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); canvas.style.height = `${H}px`;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      g.font = `13px "Source Sans", "Segoe UI", system-ui, sans-serif`;
      const accent = css('accent'), empty = css('ground'), soft = css('soft'), ink = css('ink');
      fields.forEach((f, i) => {
        const [t0, t1] = f.range.thickness, base = f.five ? f.range.camber[0] : 0, at = c => [f.x + (c.thickness - t0) * f.w, f.y + (f.rows - 1 - (c.camber - base)) * f.h];
        g.fillStyle = soft; g.textAlign = 'left';
        g.fillText(f.five ? `5-digit, highest at ${5 * f.position}%` : `camber highest at ${10 * f.position}%`, f.x, f.y - 7);         // up the side: camber, or the design lift
        for (const c of f.cells.values()) {
          const [x, y0] = at(c);
          g.globalAlpha = 1; g.fillStyle = empty; g.fillRect(x, y0, Math.max(1, f.w - 0.6), f.h - 0.8);
          if (!c.fits) continue;
          g.fillStyle = accent; g.globalAlpha = 0.1 + 0.9 * (1 - clip((c.cd - this.low) / (this.high - this.low), 0, 1)) ** 1.3;
          g.fillRect(x, y0, Math.max(1, f.w - 0.6), f.h - 0.8);
        }
        g.globalAlpha = 1;
        // Where wind tunnels have been: up to NACA 4424, and 23012 to 23024.
        const { series, seriesThickness, thickness: all } = MODEL.tested, own = +series[0];
        const tested = f.five ? (f.position === +series[1] ? [own, own] : null) : [0, f.position <= 4 ? 4 : 3];
        if (tested) { const [a, b] = f.five ? seriesThickness : all, [x, y0] = at({ thickness: a, camber: tested[1] }); g.strokeStyle = ink; g.lineWidth = 1.25; g.strokeRect(x - 0.5, y0 - 0.5, (b - a + 1) * f.w, (tested[1] - tested[0] + 1) * f.h); }
        g.fillStyle = soft; g.textAlign = 'center';
        for (let t = 10; t <= t1; t += 10) g.fillText(`${t}%`, Math.min(f.x + (t - t0 + 0.5) * f.w, W - 14), f.y + f.rows * f.h + 14);
        if (i % across === 0) { g.textAlign = 'right'; for (let c = base; c <= f.range.camber[1]; c += 3) g.fillText(f.five ? +(0.15 * c).toFixed(2) : `${c}%`, f.x - 5, at({ thickness: t0, camber: c })[1] + f.h - 1); }
      });
      if (this.chosen) {
        const { field: f, thickness, camber } = this.chosen, base = f.five ? f.range.camber[0] : 0, x = f.x + (thickness - f.range.thickness[0]) * f.w, y0 = f.y + (f.rows - 1 - (camber - base)) * f.h;
        g.strokeStyle = css('panel'); g.lineWidth = 5; g.strokeRect(x - 2, y0 - 2, f.w + 3.4, f.h + 3.2);
        g.strokeStyle = css('curve-2'); g.lineWidth = 2.5; g.strokeRect(x - 2, y0 - 2, f.w + 3.4, f.h + 3.2);
      }
    }

    /** The airfoil under a finger or the mouse, or the nearest one in that field. */
    cellAt(e) {
      if (!this.fields) return null;
      const box = this.canvas.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
      const distance = f => Math.hypot(Math.max(f.x - x, 0, x - f.x - f.w * (f.range.thickness[1] - f.range.thickness[0] + 1)), Math.max(f.y - y, 0, y - f.y - f.rows * f.h));
      const f = this.fields.reduce((a, b) => distance(b) < distance(a) ? b : a), [t0, t1] = f.range.thickness, base = f.five ? f.range.camber[0] : 0;
      if (distance(f) > 24) return null;
      const camber = base + clip(f.rows - 1 - Math.floor((y - f.y) / f.h), 0, f.rows - 1);
      let thickness = t0 + clip(Math.floor((x - f.x) / f.w), 0, t1 - t0);
      while (thickness > t0 && !f.cells.has(`${camber} ${thickness}`)) thickness--;
      return f.cells.get(`${camber} ${thickness}`) || null;
    }
  }

  root.FindTab = FindTab;
})(window);
