/* The files the page can save, as text. Nothing here touches the page.
 *
 *   Files.outline(foil)         .dat outline for XFOIL and XFLR5
 *   Files.polar(foil)           polar up to the stall, in the layout XFOIL writes and XFLR5 reads
 *   Files.points(foil, chord)   x y z points for CAD, chord in mm
 *   Files.table(foils)          every angle of every foil, as CSV
 *   Files.run(rows, flying)     a simulation, one row per moment
 *   Files.wing(craft)           level flight at every speed
 */
(function (root) {
  'use strict';
  const E = root.AirfoilEngine;

  /** One sentence on what the numbers rest on. It goes into every file that has numbers in it. */
  function basis(foil) {
    if (foil.beyond) return 'calculated/extrapolated, not actual test data';
    return foil.tunnel ? 'calculated, this section also has wind-tunnel data' : 'calculated, inside the tested range';
  }

  /** A number with a fixed number of decimals, padded with spaces on the left. */
  const column = (value, width, decimals) => value.toFixed(decimals).padStart(width);

  /** The outline from the trailing edge over the top to the nose and back, with NACA's blunt trailing edge. */
  const corners = foil => E.coordinates(foil.shape, 80, true);

  function outline(foil) {
    const lines = corners(foil).map(([x, y]) => `${column(x, 10, 6)} ${column(y, 10, 6)}`);
    return [`NACA ${foil.name}`, ...lines, ''].join('\n');
  }

  function points(foil, chord) {
    const lines = corners(foil).map(([x, y]) => `${(x * chord).toFixed(4)} ${(y * chord).toFixed(4)} 0.0000`);
    return [...lines, ''].join('\r\n');
  }

  /** XFLR5 counts characters in the header, so every space matters. The pressure drag (CDp) is not known here. */
  function polar(foil) {
    const rows = foil.polar.rows.map(r =>
      column(r.alpha, 8, 3) + column(r.cl, 9, 4) + column(r.cd, 10, 5) + column(0, 10, 5)
      + column(r.cm, 9, 4) + column(r.xtrTop, 9, 4) + column(r.xtrBottom, 9, 4));
    return [
      '  ',
      `       NACA airfoil lab: ${basis(foil)}`,
      '  ',
      ` Calculated polar for: ${`NACA ${foil.name}`.padEnd(47)}`,
      '  ',
      ' 1 1 Reynolds number fixed          Mach number fixed         ',
      '  ',
      ' xtrf =   1.000 (top)        1.000 (bottom)  ',
      ` Mach =   0.000     Re = ${column(foil.re / 1e6, 9, 3)} e 6     Ncrit =   9.000`,
      '  ',
      '   alpha    CL        CD       CDp       CM     Top_Xtr  Bot_Xtr',
      '  ------ -------- --------- --------- -------- -------- --------',
      ...rows, ''].join('\n');
  }

  function table(foils, separator = ',') {
    const rows = [['naca', 'reynolds', 'alpha_deg', 'cl', 'cl_before_stall_correction', 'cd', 'cm', 'turbulent_from_top', 'turbulent_from_bottom', 'basis']];
    for (const f of foils) for (const r of f.polar.rows) {
      rows.push([f.name, f.re, r.alpha, r.cl.toFixed(4), r.computedCl.toFixed(4), r.cd.toFixed(5), r.cm.toFixed(4),
        r.xtrTop.toFixed(3), r.xtrBottom.toFixed(3), `"${basis(f)}"`]);
    }
    return rows.map(row => row.join(separator)).join('\n') + '\n';
  }

  /** Numbers in columns. `columns` gives each one a name with its unit and says where the value comes from. */
  function sheet(columns, rows, separator) {
    const text = value => typeof value === 'number' ? String(+value.toPrecision(6)) : value;
    return [Object.keys(columns), ...rows.map(r => Object.values(columns).map(read => text(read(r))))].map(row => row.join(separator)).join('\n') + '\n';
  }

  const TUNNEL = {
    time_s: r => r.t, alpha_deg: r => r.alpha, airspeed_m_s: r => r.speed, cl: r => r.CL, cd: r => r.CD, lift_N: r => r.lift, drag_N: r => r.drag,
    stalled_share: r => r.stalled, gust_m_s: r => r.gust, reynolds: r => r.reynolds,
  };
  const FLIGHT = {
    ...TUNNEL, pitch_deg: r => r.pitch, path_deg: r => r.path, climb_m_s: r => r.climb, height_gained_m: r => r.height, distance_m: r => r.distance,
    load_factor: r => r.load, thrust_N: r => r.thrust, power_W: r => r.power, mass_kg: r => r.mass,
  };
  const run = (rows, flying, separator = ',') => sheet(flying ? FLIGHT : TUNNEL, rows, separator);

  const LEVEL = {
    speed_m_s: r => r.speed, speed_km_h: r => 3.6 * r.speed, alpha_deg: r => r.alpha, cl: r => r.CL, drag_N: r => r.drag, drag_from_lift_N: r => r.induced,
    drag_of_wing_surface_N: r => r.profile, drag_of_the_rest_N: r => r.rest, power_W: r => r.power, glide_ratio: r => r.glide, load_factor_at_stall: r => r.most,
  };
  const wing = (craft, separator = ',') => sheet(LEVEL, craft.sweep.rows, separator);

  root.Files = { outline, polar, points, table, run, wing };
})(typeof window !== 'undefined' ? window : globalThis);
