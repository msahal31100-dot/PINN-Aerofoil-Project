"""The flow PINN: a neural network that knows potential flow, not data.

What it learns
--------------
One flow: pure circulation around the airfoil. In the circle plane (see
conformal.py) that flow is described by two functions,

    stream function   psi = ln r  - u(r, theta)
    potential         phi = theta - v(r, theta)

For a perfect circle u and v are simply constant. For the bumpy near-circle of a
NACA airfoil they are small smooth corrections, and those are the two network outputs.

Why one flow is enough
----------------------
F = exp(psi + i phi) turns the near-circle into a perfect circle. The flow past a
cylinder at any angle of attack with any circulation is a textbook formula, so once
F is known, every angle of attack follows with no further training (see flow.py).
Theodorsen did this with an integral equation in NACA Report 411 (1931), one airfoil
at a time. Here a network does it for the whole NACA 4-digit family at once.

What the loss is
----------------
* Velocity computed from a potential is automatically free of rotation.
* Velocity computed from a stream function automatically conserves mass.
The loss is the mismatch between the two velocities. When it is zero, the flow does
both, which is exactly potential flow (these are the Cauchy-Riemann equations).

What is built in
----------------
* The surface is a streamline: u = ln R on the airfoil, whatever the weights are.
* The free stream: at infinity u and v are single numbers.
So there is no boundary loss and there are no loss weights to tune.

Coordinates: s = R(theta)/r is 1 on the airfoil and 0 at infinity.
"""
import math

import torch
from torch import nn

LOG_R_REF = math.log(0.27)   # typical near-circle radius; keeps the targets near zero
OUTPUT_SCALE = 0.1           # u and v are of order t, so scale the raw outputs down
WAVES = 4                    # the network sees s^k cos(k theta), s^k sin(k theta), k = 1..4
BLEND = 4                    # the surface value fades out as s^4 away from the airfoil
N_INPUTS = 2 * WAVES + 3

# Scales that bring the shape inputs to about [-1, 1] over config.DESIGN_RANGES:
# camber, camber x (position - 0.4), middle and half-width of the thickness range.
SHAPE_SCALES = (0.095, 0.0304, 0.2325, 0.1775)


def shape_inputs(m, p, t):
    """Airfoil parameters scaled to about [-1, 1].

    Camber position only matters together with camber (for m = 0 it does nothing), so
    the network gets the product m * (p - 0.4) instead of p on its own.
    """
    camber, bend, middle, half = SHAPE_SCALES
    return torch.stack([m / camber, m * (p - 0.4) / bend, (t - middle) / half], dim=-1)


class FlowPINN(nn.Module):
    """A plain fully connected tanh network with 2 outputs.

    Position goes in as the first few "waves" s^k cos(k theta) and s^k sin(k theta).
    k = 1 is just the point's x and y in the disk. The higher ones are the shapes that
    potential flow around a circle is made of, which gives the network a head start.
    """

    def __init__(self, width=32, depth=4):
        super().__init__()
        sizes = [N_INPUTS] + [width] * depth
        layers = []
        for n_in, n_out in zip(sizes[:-1], sizes[1:]):
            layers += [nn.Linear(n_in, n_out), nn.Tanh()]
        self.net = nn.Sequential(*layers, nn.Linear(width, 2))
        for layer in self.net:
            if isinstance(layer, nn.Linear):
                nn.init.xavier_normal_(layer.weight)
                nn.init.zeros_(layer.bias)

    def forward(self, s, theta, shape):
        """Raw network outputs (Nu, Nv). `shape` comes from shape_inputs()."""
        waves = []
        for k in range(1, WAVES + 1):
            waves += [s**k * torch.cos(k * theta), s**k * torch.sin(k * theta)]
        out = OUTPUT_SCALE * self.net(torch.cat([torch.stack(waves, dim=-1), shape], dim=-1))
        return out[..., 0], out[..., 1]


def corrections(model, s, theta, log_r, shape):
    """u and v, with the surface condition u(s=1) = ln R(theta) built in.

    (1 - s^2) switches the network off on the airfoil. The powers of s are even and
    high enough to be smooth at s = 0: with a plain (1 - s) the solution would have a
    cone-shaped kink at infinity, which spoils exactly the number that sets the lift.
    """
    nu, nv = model(s, theta, shape)
    u = LOG_R_REF + s**BLEND * (log_r - LOG_R_REF) + (1 - s**2) * nu
    return u, nv


def physics_residuals(model, s, theta, log_r, slope, shape):
    """Mismatch between the potential velocity and the stream-function velocity.

    log_r = ln R(theta) and slope = d(ln R)/d(theta) describe the airfoil outline.
    Moving in theta at fixed r also changes s, which is where the slope terms come from.
    Each argument may be one number per point (any shape); the result has one more axis
    of length 2: the mismatch along the circle and across it.
    """
    def network(s, theta):
        return torch.stack(model(s, theta, shape))

    # Derivatives of the network outputs along s and along theta, by automatic differentiation.
    ones = torch.ones_like(s)
    (nu, nv), (nu_s, v_s) = torch.func.jvp(lambda a: network(a, theta), (s,), (ones,))
    _, (nu_theta, v_theta) = torch.func.jvp(lambda a: network(s, a), (theta,), (ones,))

    # Derivatives of u as written in corrections()
    u_s = BLEND * s ** (BLEND - 1) * (log_r - LOG_R_REF) - 2 * s * nu + (1 - s**2) * nu_s
    u_theta = s**BLEND * slope + (1 - s**2) * nu_theta

    along = s * u_s + v_theta + slope * s * v_s
    across = u_theta + slope * s * u_s - s * v_s
    return torch.stack([along, across], dim=-1)


def physics_loss(model, points):
    """Mean squared mismatch over a batch of points."""
    return (physics_residuals(model, *points) ** 2).sum(dim=-1).mean()
