"""The viscous network: real lift, drag and moment, including stall.

The flow PINN solves ideal flow, which has no friction: no drag and no stall. This
second network adds what the boundary layer does. It is trained on XFoil runs.

What it is told (inputs)
    camber, camber x (position - 0.4), thickness, angle of attack, log10(Reynolds)
What it answers (outputs)
    cl    lift coefficient, as  ideal lift from the PINN + learned loss
    cd    drag coefficient, learned as ln(cd): always positive, and small drags count
    cm    pitching moment about the quarter chord
    xtr   where the boundary layer turns turbulent on the top and bottom, x/c
    known the chance that XFoil finds a solution here at all. On thin airfoils it gives up
          near stall. Below 50% the other answers are guesses beyond the data.

Physics built in
    Mirror symmetry. Turn an airfoil upside down and fly it at the opposite angle, and
    lift and moment change sign while drag stays the same. The network is evaluated for
    the airfoil and for its mirror image and the two answers are combined, so the rule
    holds exactly for everything this network adds. (The ideal lift from the PINN is not
    forced to be symmetric. For NACA 0012 at 0 degrees it is -0.0002 instead of 0.)
"""
import torch
from torch import nn

from src.families import FOUR
from src.flow_pinn import shape_inputs

OUTPUTS = ["cl", "cd", "cm", "xtr_top", "xtr_bottom", "known"]


class ViscousNet(nn.Module):
    def __init__(self, width=64, depth=4, use_ideal_lift=True, family=FOUR):
        super().__init__()
        self.use_ideal_lift, self.family = use_ideal_lift, family
        sizes = [5] + [width] * depth
        layers = []
        for n_in, n_out in zip(sizes[:-1], sizes[1:]):
            layers += [nn.Linear(n_in, n_out), nn.Tanh()]
        self.net = nn.Sequential(*layers, nn.Linear(width, len(OUTPUTS)))

    @staticmethod
    def inputs(m, p, t, alpha, reynolds, family=FOUR):
        """Scale everything to about [-1, 1]."""
        air = torch.stack([alpha / 15.0, (torch.log10(reynolds) - 6.1) / 0.95], dim=-1)
        return torch.cat([shape_inputs(m, p, t, family), air], dim=-1)

    def forward(self, m, p, t, alpha, reynolds, ideal_cl):
        x = self.inputs(m, p, t, alpha, reynolds, self.family)
        here = self.net(x)
        mirror = self.net(x * x.new_tensor([-1, -1, 1, -1, 1]))      # upside down

        cl = 0.5 * (here[..., 0] - mirror[..., 0])
        if self.use_ideal_lift:
            cl = cl + ideal_cl
        log_cd = -4.6 + 0.5 * (here[..., 1] + mirror[..., 1])        # exp(-4.6) = 0.010
        cm = 0.05 * (here[..., 2] - mirror[..., 2])
        xtr_top = torch.sigmoid(here[..., 3] + mirror[..., 4])       # top of one is the
        xtr_bottom = torch.sigmoid(here[..., 4] + mirror[..., 3])    # bottom of the other
        known = here[..., 5] + mirror[..., 5]                        # log-odds: 0 means 50%
        return {"cl": cl, "log_cd": log_cd, "cm": cm, "xtr_top": xtr_top, "xtr_bottom": xtr_bottom, "known": known}
