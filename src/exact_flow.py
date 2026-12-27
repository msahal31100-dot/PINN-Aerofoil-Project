"""The same potential flow solved the classical way: the yardstick for the PINN.

In the circle plane every solution can be written as a power series in 1/(zeta - center),

    u + i v = sum over k of  c_k (R0 / (zeta - center))^k ,

which satisfies the physics exactly for any c_k. The only thing left is the surface
condition u = ln R, one linear equation per surface point, solved by least squares.
This is Theodorsen's 1931 method with a modern solver. It is very accurate, but it has
to be repeated for every airfoil. The PINN is trained once for all of them.
"""
import numpy as np

from src.conformal import airfoil_outline
from src.families import FOUR
from src.flow import AirfoilFlow


class ExactFlow(AirfoilFlow):
    """Drop-in replacement for AirfoilFlow that does not use the network."""

    def __init__(self, m, p, t, n_per_side=200, n_terms=80, family=FOUR):
        fine = airfoil_outline(m, p, t, 400, family)
        theta, log_r = fine.theta[0][:-1], fine.log_r[0][:-1]
        self.scale = np.exp(log_r.min()) * 0.98
        k = np.arange(n_terms + 1)
        size = np.exp(np.outer(np.log(self.scale) - log_r, k))
        matrix = np.hstack([size * np.cos(np.outer(theta, k)), (size * np.sin(np.outer(theta, k)))[:, 1:]])
        weight = np.sqrt(np.gradient(theta))[:, None]
        solution, *_ = np.linalg.lstsq(matrix * weight, log_r * weight[:, 0], rcond=1e-13)
        self.coefficients = solution[:n_terms + 1] + 1j * np.r_[0, solution[n_terms + 1:]]
        self.surface_error = np.abs(matrix @ solution - log_r).max()
        super().__init__(m, p, t, n_per_side, model="exact", family=family)

    def _network(self, s, theta, log_r):
        """Same interface as the PINN: u, v and their derivatives with respect to s."""
        s, theta, log_r = np.broadcast_arrays(s, theta, log_r)
        k = np.arange(len(self.coefficients))
        ratio = self.scale * s * np.exp(-log_r - 1j * theta)          # R0 / (zeta - center)
        powers = ratio[..., None] ** k
        U = (powers * self.coefficients).sum(axis=-1)
        U_s = (powers * self.coefficients * k).sum(axis=-1) / np.maximum(s, 1e-12)
        return [U.real, U.imag, U_s.real, U_s.imag]
