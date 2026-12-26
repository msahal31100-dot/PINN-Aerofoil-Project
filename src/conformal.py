"""Unwrap an airfoil onto a near-circle with the Karman-Trefftz map.

Why bother? Around the real airfoil the flow speed spikes at the nose and the
trailing edge is a sharp corner. Neural networks are bad at spikes and corners.
The Karman-Trefftz map (the textbook Joukowski map, extended to a trailing edge
with a finite angle) bends the plane so that any NACA airfoil becomes a smooth,
slightly bumpy circle of radius about 0.27. The spikes are then handled exactly by the map,
and the network only has to learn a small smooth function.

Two planes are used throughout:
    z     the physical plane: chord from x = 0 to x = 1, z = x + iy
    zeta  the circle plane, where the airfoil is the curve  center + R(theta) e^(i theta)

The map is conformal, so a potential flow in one plane is a potential flow in the
other. Far away z = zeta, so the free stream is the same in both.

Every function works on many airfoils at once: m, p, t may be arrays of shape (G, 1).
"""
from dataclasses import dataclass

import numpy as np

from src.naca import A0_TO_A3, A4_SHARP


@dataclass
class Outline:
    """The airfoil surface in both planes, ordered TE -> top -> nose -> bottom -> TE."""
    z: np.ndarray           # surface points in the physical plane
    theta: np.ndarray       # their polar angle in the circle plane, increasing from TE to TE
    log_r: np.ndarray       # ln R(theta)
    slope: np.ndarray       # q = d(ln R)/d(theta), zero for a perfect circle
    center: np.ndarray      # centre of the near-circle in the zeta plane
    map: "KarmanTrefftz"


class KarmanTrefftz:
    """(z - z_te)/(z - z_nose) = [(zeta - zeta_te)/(zeta - zeta_nose)]^n"""

    def __init__(self, m, p, t):
        self.m, self.p, self.t = m, p, t
        te_slope = np.arctan(-2 * m / (1 - p))                 # camber-line angle at the TE
        nose_slope = np.arctan(2 * m / p)                      # ... and at the nose
        half_angle = np.arctan(1.21125 * t * np.cos(te_slope))   # half the TE wedge angle
        self.te_slope, self.half_angle = te_slope, half_angle
        self.n = 2 - 2 * half_angle / np.pi                    # exponent that removes the corner

        # The two fixed points: the trailing edge, and halfway between the nose
        # and the centre of the nose circle (NACA nose radius = 1.1019 t^2).
        self.z_te = 1.0 + 0j
        self.z_nose = 0.5 * 1.1019 * t**2 * np.exp(1j * nose_slope)
        half = (self.z_te - self.z_nose) / (2 * self.n)
        self.zeta_te, self.zeta_nose = half, -half

    def to_circle(self, z, below):
        """Physical plane -> circle plane. `below` marks points under the camber line.

        The n-th root has two branches. The cut between them has to stay inside the
        airfoil, so it follows the camber line: that is why we must know the side.
        """
        ratio = (z - self.z_te) / (z - self.z_nose)
        angle = np.angle(ratio)
        angle = np.where(below & (angle > np.pi / 2), angle - 2 * np.pi, angle)
        angle = np.where(~below & (angle < -np.pi / 2), angle + 2 * np.pi, angle)
        root = np.abs(ratio) ** (1 / self.n) * np.exp(1j * angle / self.n)
        return (self.zeta_te - root * self.zeta_nose) / (1 - root)

    def to_physical(self, zeta):
        """Circle plane -> physical plane (only for points outside the near-circle)."""
        ratio = (zeta - self.zeta_te) / (zeta - self.zeta_nose)
        power = np.abs(ratio) ** self.n * np.exp(1j * self.n * np.angle(ratio))
        return (self.z_te - power * self.z_nose) / (1 - power)

    def dz_dzeta(self, z, zeta):
        """Local stretching of the map. Zero at the trailing edge, 1 far away."""
        return ((z - self.z_te) * (z - self.z_nose)
                / ((zeta - self.zeta_te) * (zeta - self.zeta_nose)))


def surface_and_tangent(m, p, t, beta, upper):
    """Surface points z(beta) and dz/dbeta, with x = (1 - cos beta)/2 along the chord."""
    a0, a1, a2, a3 = A0_TO_A3
    a4 = A4_SHARP
    x, dx = 0.5 * (1 - np.cos(beta)), 0.5 * np.sin(beta)
    yt = 5 * t * (a0 * np.sin(beta / 2) + a1 * x + a2 * x**2 + a3 * x**3 + a4 * x**4)
    dyt = 5 * t * (0.5 * a0 * np.cos(beta / 2)
                   + (a1 + 2 * a2 * x + 3 * a3 * x**2 + 4 * a4 * x**3) * dx)

    scale = np.where(x < p, m / p**2, m / (1 - p) ** 2)
    yc = np.where(x < p, scale * (2 * p * x - x**2), scale * (1 - 2 * p + 2 * p * x - x**2))
    slope = 2 * scale * (p - x)
    angle, dangle = np.arctan(slope), -2 * scale * dx / (1 + slope**2)

    side = 1 if upper else -1
    normal = 1j * np.exp(1j * angle)                       # unit normal to the camber line
    z = x + 1j * yc + side * yt * normal
    dz = dx * (1 + 1j * slope) + side * (dyt * normal + yt * dangle * 1j * normal)
    return z, dz


def airfoil_outline(m, p, t, n_per_side=100):
    """Map the airfoil surface and describe it as R(theta) in the circle plane."""
    m, p, t = (np.atleast_1d(np.asarray(v, dtype=float)).reshape(-1, 1) for v in (m, p, t))
    kt = KarmanTrefftz(m, p, t)

    beta = np.linspace(0, np.pi, n_per_side + 1)[None, :]
    z_up, dz_up = surface_and_tangent(m, p, t, beta[:, ::-1], upper=True)     # TE -> nose
    z_lo, dz_lo = surface_and_tangent(m, p, t, beta[:, 1:], upper=False)      # nose -> TE
    z = np.concatenate([z_up, z_lo], axis=1)
    dz = np.concatenate([-dz_up, dz_lo], axis=1)            # derivative along the walk
    below = np.arange(z.shape[1])[None, :] > n_per_side
    below = np.broadcast_to(below, z.shape)

    zeta = kt.to_circle(z, below)
    zeta[:, [0, -1]] = kt.zeta_te                           # both ends are the trailing edge

    # Centre of the near-circle: centroid of the mapped curve, weighted by arc length.
    chord = np.abs(np.diff(zeta, axis=1))
    middle = 0.5 * (zeta[:, 1:] + zeta[:, :-1])
    center = (middle * chord).sum(axis=1, keepdims=True) / chord.sum(axis=1, keepdims=True)

    arm = zeta - center
    theta = np.unwrap(np.angle(arm), axis=1)
    with np.errstate(divide="ignore", invalid="ignore"):
        tangent = dz / kt.dz_dzeta(z, zeta)                 # direction of the mapped curve
    # At the trailing edge both numerator and denominator vanish; use the exact limit.
    c = np.angle((kt.z_te - kt.z_nose) / (kt.zeta_te - kt.zeta_nose) ** kt.n)
    leave = (np.pi + kt.te_slope - kt.half_angle - c) / kt.n         # leaving along the top
    arrive = (-np.pi + kt.te_slope + kt.half_angle - c) / kt.n       # returning along the bottom
    tangent[:, :1] = np.exp(1j * leave)
    tangent[:, -1:] = -np.exp(1j * arrive)
    turn = tangent / arm
    return Outline(z=z, theta=theta, log_r=np.log(np.abs(arm)), slope=turn.real / turn.imag,
                   center=center, map=kt)
