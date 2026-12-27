/* The air: how dense and how sticky it is at an altitude, and what that makes of a speed.
 *
 *   Air.at(1500)                         { density, viscosity, sound } in kg/m³, m²/s and m/s
 *   Air.reynolds(speed, chord, altitude) from m/s, m and m
 *   Air.speed(reynolds, chord, altitude) back again, in m/s
 *
 * International Standard Atmosphere up to 11 km, viscosity after Sutherland.
 */
(function (root) {
  'use strict';
  const at = altitude => {
    const T = 288.15 - 0.0065 * altitude, density = 1.225 * (T / 288.15) ** 4.25588;
    return { density, viscosity: 1.458e-6 * T ** 1.5 / (T + 110.4) / density, sound: Math.sqrt(1.4 * 287.053 * T) };
  };
  root.Air = {
    at, GRAVITY: 9.80665, HIGHEST: 11000,
    reynolds: (speed, chord, altitude) => speed * chord / at(altitude).viscosity,
    speed: (reynolds, chord, altitude) => reynolds * at(altitude).viscosity / chord,
  };
})(typeof window !== 'undefined' ? window : globalThis);
