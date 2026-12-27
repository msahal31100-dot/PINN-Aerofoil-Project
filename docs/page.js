/* Small helpers that every tab uses: making elements, writing and reading numbers, copying and saving.
 *
 *   const { $, node, fixed, save } = window.Page;
 */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);

  // ================================================================ numbers and words
  const clip = (v, low, high) => Math.max(low, Math.min(high, v));
  const minus = text => String(text).replace('-', '−');
  const fixed = (v, digits) => minus((Math.abs(v) < 0.5 * 10 ** -digits ? 0 : v).toFixed(digits));
  const short = digits => v => minus(+v.toFixed(digits));                       // 0.50 -> 0.5
  const degrees = angle => `${minus(+angle.toFixed(1))}°`;
  const thousands = v => minus(Math.round(v)).replace(/\B(?=(\d{3})+$)/g, '\u00a0');               // 1 157
  const reText = re => re >= 1e6 ? `${+(re / 1e6).toFixed(2)} million` : `${Math.round(re / 1000)}\u00a0000`;
  /** Three figures that count, for example 0.0512, 8.43, 98.4, 1 157. */
  const figures = v => { const size = Math.abs(v); return size >= 1000 ? thousands(v) : fixed(v, size >= 100 ? 0 : size >= 10 ? 1 : size >= 1 ? 2 : 3); };
  /** Reads what people type: 1,5 and 1.5 and 1 500 and −3 all work. */
  const plain = text => parseFloat(String(text).replace(/\s/g, '').replace('−', '-').replace(',', '.'));
  const span = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);

  // ================================================================ elements
  /** node('button', { class: 'x', onclick: f }, 'text') makes an element. */
  function node(tag, attributes = {}, ...children) {
    const e = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (name.startsWith('on')) e.addEventListener(name.slice(2), value);
      else if (value !== false && value != null) e.setAttribute(name, value === true ? '' : value);
    }
    e.append(...children);
    return e;
  }
  function drawing(viewBox, className, content) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', viewBox); svg.setAttribute('class', className); svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = content;
    return svg;
  }
  /** Points as an SVG path. */
  const path = points => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  /** The outline of a section as an SVG path, `size` long, nose at (left, middle). */
  const outlinePath = (shape, size, left, middle) => path(root.AirfoilEngine.coordinates(shape, 40).map(([x, y]) => [left + x * size, middle - y * size])) + 'Z';

  /** A field that is read when the visitor has finished typing. Wrong input is put back. */
  function numberField(input, { get, set, show = String, low = -Infinity, high = Infinity }) {
    const update = () => { if (document.activeElement !== input) input.value = show(get()); };
    input.addEventListener('focus', () => input.select());
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
    input.addEventListener('change', () => {
      const typed = plain(input.value);
      if (Number.isFinite(typed)) set(clip(typed, low, high));
      input.value = show(get());
    });
    return update;
  }

  // ================================================================ copying, saving, and the line that says so
  let toastTimer;
  function toast(text) {
    $('toast').textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 5000);
  }
  async function copy(text, done = 'Copied.') {
    try { await navigator.clipboard.writeText(text); toast(done); } catch (_) { toast('The browser blocked copying. Use Save instead.'); }
  }

  // Inside Claude the page asks Claude to save the file. Anywhere else the browser downloads it.
  const claudeSaves = root.claude && root.claude.use ? root.claude.use('downloads').catch(() => null) : Promise.resolve(null);
  async function save(content, filename) {
    const downloads = await claudeSaves, data = content instanceof Blob ? content : new Blob([content], { type: 'text/plain' });
    try {
      if (downloads) await downloads.save({ filename, data });
      else {
        const link = node('a', { href: URL.createObjectURL(data), download: filename });
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
      toast(`Saved ${filename}.`);
    } catch (_) { toast('Nothing was saved.'); }
  }

  root.Page = { $, clip, minus, fixed, short, degrees, thousands, reText, figures, plain, span, node, drawing, path, outlinePath, numberField, toast, copy, save };
})(window);
