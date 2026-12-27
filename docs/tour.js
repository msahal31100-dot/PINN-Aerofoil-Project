/* The tour: a greeting for first-time visitors, then a few short steps. Each step shades the page except
 * for the parts it is about. Those stay usable, so people can try things while they read.
 *
 *   const tour = new Tour({ view, openView, drawPicture, borrowFoil, giveBackFoil, closed });
 *   tour.greet()     the greeting, unless this visitor has closed it before. Says whether it opened
 *   tour.start()     what the "?" button does: straight to the first step
 *
 * view() names the open tab, openView(name) changes it, drawPicture(host) fills the greeting's picture.
 * borrowFoil() puts an example on a blank page, giveBackFoil() takes it away again, closed() runs at the end.
 * The texts are right below, the markup is at the end of index.html.
 */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);

  const GREETING = {
    title: 'Welcome to the NACA airfoil lab',
    text: 'An airfoil is the shape you see when you slice through a wing. Here you can try more than 2,200 of them, '
      + 'see the air around them, put them on an aircraft and fly it into a stall or a gust.',
    note: 'A quick tour takes about a minute.',
  };

  // view       the tab to open first
  // target     what the step is about; it gets a ring, with some room around it if given
  // also       what else stays lit, usually the part that shows the effect
  // note       the coloured line: something to try right away
  // onPhone    what is different on a small screen
  const STEPS = [
    {
      view: 'polars', target: '#number', also: '#stage', title: 'Pick an airfoil',
      text: 'Type a NACA number. 2412 is curved by 2%, most of all at 40% of its length, and 12% thick.',
      note: 'Try 2412, or choose one from Examples.',
    },
    {
      view: 'polars', target: '.angle', room: 6, also: '#graph-lift', title: 'Tilt it into the wind',
      text: 'A steeper angle gives more lift, until the air breaks away from the wing. That is stall, and the slider marks where to expect it.',
      note: 'Drag the slider and watch the dot.',
      onPhone: { also: '#graphs' },
    },
    {
      view: 'polars', target: '#stage', title: 'Read the graphs',
      text: 'Each line is one airfoil and the dot is your angle. Lift holds the aircraft up, drag slows it down, and lift / drag '
        + 'says how efficient the wing is. Open circles are wind-tunnel measurements.',
      note: 'Drag along a graph to change the angle. Add a foil compares up to six.',
      onPhone: { note: 'Tap Drag or Lift / drag for another graph.' },
    },
    {
      view: 'point', target: '#flow-picture', also: '#views [data-view="point"]', title: 'See the air',
      text: 'Flow shows the air around the airfoil. Blue air pulls on the wing and orange air pushes. '
        + 'More pull on top than below is what lifts it.',
    },
    {
      view: 'point', target: '#levers', room: 6, also: '#outline, #flow-picture, #warning', title: 'Shape it yourself',
      text: 'The sliders bend and thicken the wing. On the amber part there is no test data to compare with, so those numbers are calculated only.',
      note: 'Pull Thickness into the amber.',
      onPhone: { target: '[data-lever="thickness"]:not([hidden])', also: '#flow-picture, #warning' },
    },
    {
      view: 'fly', target: '#stage', also: 'header', title: 'Fly it',
      text: 'Simulate lets something happen to a whole aircraft: a stall, a gust, or a scenario you make up. Find suggests airfoils for a job, '
        + 'Wing shows the whole wing, and Accuracy compares all this with real tests.',
      note: 'Now it is your turn. The ? starts this tour again.',
      onPhone: { target: 'header', also: null },               // the list under the card stays dark, so that the card stands out
    },
  ];

  // The browser remembers who has seen the greeting at this address. Where it may not, people are greeted again.
  const SEEN = `naca-airfoil-lab-tour ${location.pathname}`;
  const isNew = () => { try { return !localStorage.getItem(SEEN); } catch (_) { return true; } };
  const remember = () => { try { localStorage.setItem(SEEN, 'seen'); } catch (_) { /* a private window, for example */ } };

  const isPhone = () => innerWidth < 760;
  const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
  const GAP = 12;                                              // between the card and everything else

  class Tour {
    constructor(page) {
      Object.assign(this, page);                               // view, openView and the others named above
      this.box = $('tour');
      this.card = this.box.querySelector('.tour-card');
      this.shade = this.box.querySelector('.shade');
      this.ring = this.box.querySelector('.ring');
      this.number = -1;                                        // the step, or -1 for the greeting

      $('open-tour').addEventListener('click', () => this.start());
      $('tour-skip').addEventListener('click', () => this.close());
      $('tour-back').addEventListener('click', () => this.show(this.number - 1));
      $('tour-next').addEventListener('click', () => this.next());
      document.addEventListener('keydown', e => {
        if (!this.isOpen || document.querySelector('dialog[open]')) return;
        if (e.key === 'Escape') this.close();
        if (e.key === 'Enter' && document.activeElement === this.card) this.next();
      });
      // Someone who opens another tab has seen enough. Leave them there.
      $('views').addEventListener('click', () => { if (this.isOpen && this.view() !== this.opened) this.close(); });
      // A turned phone or a narrower window can need other parts and another place to scroll to.
      window.addEventListener('resize', () => { if (this.isOpen && innerWidth !== this.width) this.show(this.number); });
    }

    get isOpen() { return !this.box.hidden; }

    greet() {
      if (isNew()) this.show(-1);
      return this.isOpen;
    }

    start() { this.show(0); }

    next() { if (this.number < STEPS.length - 1) this.show(this.number + 1); else this.close(); }

    show(number) {
      if (!this.isOpen) this.before = this.view();             // to come back to at the end
      this.number = number;
      this.box.hidden = false;
      const greeting = number < 0, last = number === STEPS.length - 1;
      const step = greeting ? GREETING : { ...STEPS[number], ...(isPhone() && STEPS[number].onPhone) };
      if (number > 0) this.borrowFoil(); else this.giveBackFoil();                          // after the first step there has to be a foil
      if (step.view && step.view !== this.view()) this.openView(step.view);
      this.opened = this.view();

      $('tour-title').textContent = step.title;
      $('tour-text').textContent = step.text;
      $('tour-note').textContent = step.note || '';
      $('tour-count').textContent = greeting ? '' : `${number + 1} of ${STEPS.length}`;
      $('tour-back').hidden = number < 1;
      $('tour-skip').hidden = last;
      $('tour-next').textContent = greeting ? 'Show me around' : last ? 'Done' : 'Next';
      this.card.classList.toggle('greeting', greeting);
      $('tour-picture').hidden = !greeting;
      if (greeting) this.drawPicture($('tour-picture'));

      this.room = step.room || 0;
      this.lit = greeting ? [] : [document.querySelector(step.target), ...(step.also ? document.querySelectorAll(step.also) : [])];
      if (!greeting) this.bringIntoView(this.lit[0]);
      this.width = innerWidth;
      this.spot = this.placed = null;                          // choose a new spot for the card
      this.follow();
      this.card.focus({ preventScroll: true });
    }

    close() {
      remember();
      this.box.hidden = true;
      cancelAnimationFrame(this.frame);
      this.giveBackFoil();
      if (this.view() === this.opened && this.opened !== this.before) this.openView(this.before);
      if (this.number >= 0) scrollTo(0, 0);
      $('open-tour').focus({ preventScroll: true });
      this.closed();
    }

    /** Scroll to the part the step is about. On phones the graph stays at the top, so it goes right below that. */
    bringIntoView(part) {
      scrollTo(0, 0);
      const stage = $('stage'), { top, height } = part.getBoundingClientRect(), both = height + this.card.offsetHeight + 2 * GAP;
      if (getComputedStyle(stage).position === 'sticky') {
        if (top >= stage.getBoundingClientRect().bottom) scrollBy(0, top - stage.offsetHeight - GAP);
      } else if (top + both > innerHeight) {
        scrollBy(0, top - Math.max(GAP, (innerHeight - both) / 2));
      }
    }

    /** The page can scroll or change under the tour, so look before every frame whether something has moved. */
    follow() {
      cancelAnimationFrame(this.frame);
      this.place();
      this.frame = requestAnimationFrame(() => this.follow());
    }

    /** Cut the lit parts out of the shade, put a ring around the first one and the card beside it. */
    place() {
      const W = innerWidth, H = innerHeight, w = this.card.offsetWidth, h = this.card.offsetHeight;
      const lights = this.lit.map((part, i) => {
        const r = part.getBoundingClientRect(), edge = i ? 0 : this.room;
        return { left: clamp(r.left - edge, 0, W), top: clamp(r.top - edge, 0, H), right: clamp(r.right + edge, 0, W), bottom: clamp(r.bottom + edge, 0, H) };
      });
      const now = JSON.stringify([W, H, w, h, lights]);
      if (now === this.placed) return;
      this.placed = now;

      const holes = lights.map(({ left, top, right, bottom }) => `M${left} ${top}V${bottom}H${right}V${top}Z`);
      this.shade.style.clipPath = `path(evenodd, "M0 0H${W}V${H}H0Z${holes.join('')}")`;

      const at = (x, y) => ({ x: clamp(x, GAP, W - w - GAP), y: Math.max(GAP, Math.min(y, H - h - GAP)) }), main = lights[0];
      let spot = at((W - w) / 2, (H - h) / 2);                 // the greeting, in the middle
      this.ring.hidden = !main;
      if (main) {
        const { left, top, right, bottom } = main;
        Object.assign(this.ring.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
        const spots = isPhone() ? [at(0, H), at(0, 0)] : [
          ...[left, right - w].flatMap(x => [at(x, bottom + GAP), at(x, top - h - GAP)]),
          ...[top, bottom - h].flatMap(y => [at(right + GAP, y), at(left - w - GAP, y)])];
        const covers = ({ x, y }, light) => Math.max(0, Math.min(x + w, light.right) - Math.max(x, light.left))
          * Math.max(0, Math.min(y + h, light.bottom) - Math.max(y, light.top));
        const cost = spot => lights.reduce((sum, light, i) => sum + (i ? 1 : 5) * covers(spot, light), 0);
        const best = spots.reduce((a, b) => cost(b) < cost(a) ? b : a);
        // Once chosen, the spot stays, unless the card would now cover what the step is about.
        if (this.spot === null || covers(spots[this.spot], main) > covers(best, main)) this.spot = spots.indexOf(best);
        spot = spots[this.spot];
      }
      Object.assign(this.card.style, { left: `${spot.x}px`, top: `${spot.y}px` });
    }
  }
  root.Tour = Tour;
})(window);
