/* The ready-made aircraft and scenarios. Everything here is meant to be edited.
 *
 * Aircraft: weight in kg, span and chords in m, straight = share of the half span with the same chord, washout = degrees
 * the tip is turned nose down, rest = drag area of everything but the wing in m², speed in km/h, altitude in m.
 *
 * Scenarios: events as in flight.js, but speeds in km/h, the way the page shows them. `rate` is how fast it plays.
 */
(function (root) {
  'use strict';

  // Weights, spans, areas and stall speeds from the pilot's operating handbooks. Chords and washout of the 172 from J. McIver's
  // performance assessment (2003). `rest` is estimated from the cruise speeds.
  const AIRCRAFT = [
    { name: 'Light aircraft', note: '750 kg, 10 m span', mass: 750, span: 10, root: 1.5, tip: 1.5, straight: 0, washout: 0, rest: 0.4, speed: 180, altitude: 0 },
    { name: 'Cessna 172', note: 'four seats, NACA 2412', foil: '2412', mass: 1157, span: 11, root: 1.626, tip: 1.13, straight: 0.46, washout: 3, rest: 0.45, speed: 204, altitude: 0 },
    { name: 'Cessna 152', note: 'two seats, NACA 2412', foil: '2412', mass: 757, span: 10.16, root: 1.626, tip: 1.13, straight: 0.46, washout: 1, rest: 0.42, speed: 185, altitude: 0 },
    { name: 'Motor glider', note: '620 kg, 17 m span, NACA 4415', foil: '4415', mass: 620, span: 17, root: 1.15, tip: 0.65, straight: 0.4, washout: 2, rest: 0.13, speed: 120, altitude: 0 },
    { name: 'Survey drone', note: '9 kg, 2.6 m span, NACA 4412', foil: '4412', mass: 9, span: 2.6, root: 0.3, tip: 0.22, straight: 0.3, washout: 1, rest: 0.016, speed: 75, altitude: 100 },
  ];

  const SCENARIOS = [
    {
      name: 'Stall and recovery', text: 'The engine idles and the nose keeps rising until the wing gives up. Then the pilot lets the nose drop.',
      aircraft: 'Cessna 172', speed: 130, altitude: 1000, mode: 'flight', duration: 26, rate: 1,
      events: [{ at: 1, kind: 'engine', to: 0, over: 1 }, { at: 2, kind: 'angle', to: 23, over: 10 }, { at: 13, kind: 'angle', to: 9, over: 2 }, { at: 15, kind: 'engine', to: 130, over: 2 }],
    },
    {
      name: 'Engine failure', text: 'The engine stops in cruise. After three seconds the pilot slows down to the angle that glides furthest.',
      aircraft: 'Cessna 172', speed: 204, altitude: 1000, mode: 'flight', duration: 60, rate: 2,
      events: [{ at: 2, kind: 'engine', to: 0, over: 1 }, { at: 5, kind: 'angle', to: 8.5, over: 6 }],
    },
    {
      name: 'Gust in cruise', text: 'Rising air of 15 m/s, one of the gusts that light aircraft are certified for. Watch the load factor.',
      aircraft: 'Cessna 172', speed: 204, altitude: 0, mode: 'flight', duration: 5, rate: 0.25,
      events: [{ at: 0.5, kind: 'gust', to: 15.2, over: 0.66 }],
    },
    {
      name: 'Wind shear on approach', text: 'The headwind dies within three seconds close to the ground. The pilot answers with power.',
      aircraft: 'Cessna 172', speed: 125, altitude: 200, mode: 'flight', duration: 25, rate: 1,
      events: [{ at: 2, kind: 'wind', to: -10, over: 3 }, { at: 6, kind: 'engine', to: 200, over: 2 }],
    },
    {
      name: 'Dropping a load', text: 'A drone lets go of a third of its weight. With the same lift it jumps up.',
      aircraft: 'Survey drone', speed: 75, altitude: 100, mode: 'flight', duration: 12, rate: 1,
      events: [{ at: 2, kind: 'drop', to: 3, over: 0 }],
    },
    {
      name: 'Tunnel: tilt it until it stalls', text: 'One metre of the section in a steady wind, turned from −4° to 20° in twelve seconds.',
      foil: '4412', mode: 'tunnel', speed: 180, altitude: 0, chord: 1, alpha: -4, duration: 14, rate: 1,
      events: [{ at: 1, kind: 'angle', to: 20, over: 12 }],
    },
    {
      name: 'Tunnel: rock it', text: 'The section swings up and down twice a second. The lift comes a little late each time.',
      foil: '0012', mode: 'tunnel', speed: 90, altitude: 0, chord: 1.5, alpha: 0, duration: 3, rate: 0.25,
      events: Array.from({ length: 11 }, (_, i) => ({ at: 0.25 + 0.25 * i, kind: 'angle', to: i % 2 ? -8 : 8, over: 0.25 })),
    },
  ];

  Object.assign(root, { AIRCRAFT, SCENARIOS });
})(typeof window !== 'undefined' ? window : globalThis);
