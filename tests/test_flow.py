"""Checks the conformal map, the physics and the trained flow PINN."""
import numpy as np
import pytest
import torch

from src import config
from src.conformal import airfoil_outline
from src.exact_flow import ExactFlow
from src.families import FOUR
from src.flow import AirfoilFlow, load_flow_pinn
from src.flow_pinn import physics_loss
from src.train_flow import PointSampler, random_shapes

SHAPES = [(0.0, 0.4, 0.12), (0.02, 0.4, 0.12), (0.04, 0.4, 0.24), (0.06, 0.2, 0.08), (0.06, 0.6, 0.18),      # real wings
          (0.0, 0.4, 0.40), (0.07, 0.4, 0.30), (0.09, 0.7, 0.06), (0.09, 0.2, 0.26), (0.09, 0.7, 0.40)]       # corners of the range


@pytest.mark.parametrize("shape", SHAPES)
def test_map_there_and_back(shape):
    outline = airfoil_outline(*shape)
    zeta = outline.center + 1.1 * np.exp(outline.log_r + 1j * outline.theta)     # just outside
    z = outline.map.to_physical(zeta)
    below = np.arange(z.shape[1])[None, :] > z.shape[1] // 2
    np.testing.assert_allclose(outline.map.to_circle(z, below), zeta, atol=1e-9)


@pytest.mark.parametrize("shape", SHAPES)
def test_airfoil_becomes_a_near_circle(shape):
    outline = airfoil_outline(*shape)
    assert np.all(np.diff(outline.theta) > 0)                                    # no folds
    assert outline.theta[0, -1] - outline.theta[0, 0] == pytest.approx(2 * np.pi)
    assert np.ptp(outline.log_r) < 0.22                                          # radius varies by about 20% at most


def test_exact_solution_gives_known_lift():
    # XFoil 6.99 in inviscid mode: NACA 0012 at 10 degrees 1.2009, NACA 2412 at 4 degrees 0.7410
    assert ExactFlow(0.0, 0.4, 0.12).lift(10) == pytest.approx(1.2009, abs=0.002)
    assert ExactFlow(0.02, 0.4, 0.12).lift(4) == pytest.approx(0.7410, abs=0.002)


@pytest.mark.parametrize("shape", SHAPES)
def test_pinn_matches_exact_solution(shape):
    pinn, exact = AirfoilFlow(*shape), ExactFlow(*shape, n_per_side=100)
    assert pinn.lift(4) == pytest.approx(exact.lift(4), abs=0.01)
    difference = pinn.surface_pressure(4)[1] - exact.surface_pressure(4)[1]
    assert np.sqrt(np.mean(difference**2)) < 0.04


def test_training_shapes_never_fold():
    shapes = random_shapes(2000, np.random.default_rng(1))
    assert shapes.shape == (2000, 3)
    assert FOUR.fold(*shapes.T).max() <= config.DESIGN_MAX_FOLD
    assert (shapes[:, 2] > 0.25).mean() > 0.15                                   # thick ones are in it


def test_physics_loss_is_small_on_new_airfoils():
    points = PointSampler(200, seed=123, dtype=torch.float64).draw(4000)
    assert physics_loss(load_flow_pinn(), points).item() < 1e-5


def test_velocity_field():
    flow = AirfoilFlow(0.02, 0.4, 0.12)
    u, v = flow.velocity([-40.0, 0.5, 0.3], [0.0, 0.0, 0.2], 4)
    assert np.hypot(u[0], v[0]) == pytest.approx(1, abs=0.01)                    # free stream far away
    assert np.degrees(np.arctan2(v[0], u[0])) == pytest.approx(4, abs=0.6)
    assert np.isnan(u[1])                                                        # inside the airfoil
    assert u[2] > 1                                                              # faster over the top


def test_lift_from_pressure_equals_lift_from_circulation():
    flow = AirfoilFlow(0.04, 0.4, 0.15, n_per_side=300)
    x, cp = flow.surface_pressure(5)
    force = (1j * 0.5 * (cp[1:] + cp[:-1]) * np.diff(flow.z)).sum() * np.exp(-1j * np.radians(5))
    assert force.imag == pytest.approx(flow.lift(5), abs=0.01)
    assert force.real == pytest.approx(0, abs=0.005)                             # ideal flow has no drag
