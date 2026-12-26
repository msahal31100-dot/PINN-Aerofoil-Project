"""Use the trained flow PINN: lift, surface pressure and velocity around an airfoil.

    from src.flow import AirfoilFlow
    flow = AirfoilFlow(0.02, 0.4, 0.12)           # NACA 2412
    flow.lift(4.0)                                # ideal lift coefficient at 4 degrees
    x, cp = flow.surface_pressure(4.0)
    u, v = flow.velocity(x_points, y_points, 4.0)

How an angle of attack is added after training
----------------------------------------------
The PINN gives F(zeta), which turns the near-circle into the unit circle. In the F
plane the flow is the textbook cylinder with circulation. In units of the free-stream
speed and the chord, its complex potential is

    w = A F + conj(A)/F + i G/(2 pi) ln F,      A = a exp(i (v_inf - alpha))

a is the radius of the equivalent cylinder. The circulation G is set by the Kutta
condition: the flow must leave smoothly from the trailing edge. That gives

    G = 4 pi a sin(alpha - alpha_zero_lift),    Cl = 2 G

so all of the lift curve comes from two numbers the network has learned.
"""
from functools import lru_cache

import numpy as np
import torch

from src import config
from src.conformal import airfoil_outline
from src.flow_pinn import FlowPINN, corrections, shape_inputs


@lru_cache(maxsize=1)
def load_flow_pinn(path=config.MODELS_DIR / "flow_pinn.pt"):
    weights = torch.load(path, map_location="cpu")
    width = weights["net.0.weight"].shape[0]
    depth = sum(name.endswith("weight") for name in weights) - 1
    model = FlowPINN(width, depth).double()
    model.load_state_dict({name: value.double() for name, value in weights.items()})
    return model.eval()


class AirfoilFlow:
    """Potential flow around one NACA 4-digit airfoil, for any angle of attack."""

    def __init__(self, m, p, t, n_per_side=100, model=None):
        self.model = load_flow_pinn() if model is None else model
        self.shape = shape_inputs(*(torch.tensor(float(v), dtype=torch.float64) for v in (m, p, t)))
        outline = airfoil_outline(m, p, t, n_per_side)
        self.map, self.center = outline.map, outline.center[0, 0]
        self.z = outline.z[0]
        self.theta, self.log_r, self.slope = outline.theta[0], outline.log_r[0], outline.slope[0]
        self.m, self.p = m, p

        # Far away (s = 0) the network gives the equivalent cylinder radius and a rotation.
        u_inf, self.v_inf = (value[0] for value in self._network(np.zeros(1), np.zeros(1), np.zeros(1))[:2])
        self.radius = np.exp(u_inf)
        # On the airfoil (s = 1) it gives where each surface point lands on the cylinder.
        u, v, u_s, _ = self._network(np.ones_like(self.theta), self.theta, self.log_r)
        v_s = self.slope * (1 + u_s)                 # the flow follows the surface exactly
        self.surface = (u, v, u_s, v_s)
        self.zero_lift_angle = self.theta[0] - v[0] + self.v_inf          # radians

    def _network(self, s, theta, log_r):
        """u, v and their derivatives with respect to s, as numpy arrays."""
        s, theta, log_r = (torch.as_tensor(a, dtype=torch.float64) for a in (s, theta, log_r))
        s = s.requires_grad_(True)
        u, v = corrections(self.model, s, theta, log_r, self.shape.expand(*s.shape, 3))
        u_s, = torch.autograd.grad(u.sum(), s, retain_graph=True)
        v_s, = torch.autograd.grad(v.sum(), s)
        return [a.detach().numpy() for a in (u, v, u_s, v_s)]

    # ---- lift ----------------------------------------------------------------
    def circulation(self, alpha_deg):
        return 4 * np.pi * self.radius * np.sin(np.radians(alpha_deg) - self.zero_lift_angle)

    def lift(self, alpha_deg):
        """Ideal (inviscid) lift coefficient, from the Kutta-Joukowski theorem."""
        return 2 * self.circulation(alpha_deg)

    def matching_angle(self, cl):
        """The angle at which the ideal flow has lift coefficient cl.

        A real boundary layer makes the airfoil lift a bit less than ideal. Drawing the
        ideal flow at this slightly smaller angle gives the right lift, and a pressure
        distribution much closer to the measured one (numbers in HOW_IT_WORKS.md, section 5).
        """
        ratio = np.clip(cl / (8 * np.pi * self.radius), -1, 1)
        return np.degrees(np.arcsin(ratio) + self.zero_lift_angle)

    # ---- pressure and velocity -------------------------------------------------
    def _complex_velocity(self, alpha_deg, z, s, theta, log_r, u, v, u_s, v_s):
        """dw/dz = u_x - i u_y, by the chain rule through both maps."""
        alpha, circulation = np.radians(alpha_deg), self.circulation(alpha_deg)
        r = np.exp(log_r) / np.maximum(s, 1e-12)
        arm = r * np.exp(1j * theta)
        zeta = self.center + arm
        F = np.exp(np.log(r) - u + 1j * (theta - v))
        dF_dzeta = F * (1 + s * (u_s + 1j * v_s)) / arm
        A = self.radius * np.exp(1j * (self.v_inf - alpha))
        dw_dF = A - np.conj(A) / F**2 + 1j * circulation / (2 * np.pi * F)
        with np.errstate(divide="ignore", invalid="ignore"):
            return dw_dF * dF_dzeta / self.map.dz_dzeta(z, zeta)[0]

    def surface_pressure(self, alpha_deg):
        """x and Cp along the surface: trailing edge -> top -> nose -> bottom."""
        velocity = self._complex_velocity(alpha_deg, self.z, 1.0, self.theta, self.log_r, *self.surface)
        cp = 1 - np.abs(velocity) ** 2
        cp[0], cp[-1] = 1.0, 1.0                 # both streams stop at a wedge trailing edge
        return self.z.real, cp

    def moment(self, alpha_deg):
        """Ideal pitching moment about the quarter chord, nose-up positive."""
        _, cp = self.surface_pressure(alpha_deg)
        dz = np.diff(self.z)
        middle = 0.5 * (self.z[1:] + self.z[:-1])
        force = 1j * 0.5 * (cp[1:] + cp[:-1]) * dz          # pressure pushes inwards
        return -(np.conj(middle - 0.25) * force).imag.sum()

    def velocity(self, x, y, alpha_deg):
        """Velocity components at any points, in free-stream units. NaN inside the airfoil."""
        z = np.atleast_1d(np.asarray(x, dtype=float) + 1j * np.asarray(y, dtype=float))
        shape, z = z.shape, z.ravel()
        zeta = self.map.to_circle(z[None], self._below_camber_line(z)[None])[0]
        arm = zeta - self.center
        theta = self.theta[0] + np.mod(np.angle(arm) - self.theta[0], 2 * np.pi)
        log_r = np.interp(theta, self.theta, self.log_r)
        s = np.exp(log_r) / np.abs(arm)
        inside = s > 1
        s = np.minimum(s, 1.0)
        velocity = self._complex_velocity(alpha_deg, z, s, theta, log_r, *self._network(s, theta, log_r))
        velocity[inside] = np.nan
        return velocity.real.reshape(shape), -velocity.imag.reshape(shape)

    def _below_camber_line(self, z):
        x, m, p = z.real, self.m, self.p
        inner = np.clip(x, 0, 1)
        front = m / p**2 * (2 * p * inner - inner**2)
        back = m / (1 - p) ** 2 * (1 - 2 * p + 2 * p * inner - inner**2)
        return z.imag < np.where(inner < p, front, back)
