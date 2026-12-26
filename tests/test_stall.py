"""Checks the stall estimate against the wind tunnel and in the corners of the range."""
import numpy as np
import pytest

from src.predict import Airfoil
from src.stall import computed_peak, data_range, estimate_stall, leave_one_out, measured_stalls


def test_sections_left_out_are_estimated_well():
    check = leave_one_out(measured_stalls())
    angle = (check.angle_estimate - check.angle_tunnel).abs()
    lift = (check.clmax_estimate / check.clmax_tunnel - 1).abs()
    assert angle.mean() < 1.5 and lift.mean() < 0.08
    # The computed peak on its own is several degrees late and far too high.
    assert (check.angle_computed - check.angle_tunnel).mean() > 3
    assert (check.clmax_computed / check.clmax_tunnel - 1).mean() > 0.2


def test_lower_reynolds_numbers():
    # Gregory & O'Reilly 1970, NACA 0012 at Re = 2.88 million: maximum lift 1.56 at 16.1 degrees
    stall = estimate_stall(Airfoil("0012"), 2.88e6)
    assert stall["alpha"] == pytest.approx(16.1, abs=1.5)
    assert stall["cl"] == pytest.approx(1.56, rel=0.1)
    # Coles & Wadcock 1979, NACA 4412 at Re = 1.52 million: maximum lift at 13.87 degrees
    assert estimate_stall(Airfoil("4412"), 1.52e6)["alpha"] == pytest.approx(13.87, abs=1.5)


@pytest.mark.parametrize("naca", ["0012", "2412", "4415", "6409", "6424"])
@pytest.mark.parametrize("reynolds", [2e5, 1e6, 5e6])
def test_estimate_comes_before_the_computed_peak(naca, reynolds):
    stall = estimate_stall(Airfoil(naca), reynolds)
    if not np.isnan(stall["alpha"]):
        assert 5 < stall["alpha"] <= stall["computed_alpha"]
        assert stall["cl"] < stall["computed_cl"]


def test_symmetric_airfoil_stalls_the_same_upside_down():
    up, down = (estimate_stall(Airfoil("0009"), 2e5, way) for way in (1, -1))
    assert up["alpha"] == pytest.approx(-down["alpha"])
    assert up["cl"] == pytest.approx(-down["cl"], abs=0.01)


def test_says_nothing_where_xfoil_has_no_answer():
    stall = estimate_stall(Airfoil("0006"), 5e5)
    assert np.isnan(stall["alpha"]) and stall["last"] < 9


def test_one_dip_does_not_end_the_data():
    known = np.array([0.1, 0.6, 0.9, 0.4, 0.8, 0.35, 0.1, 0.9])
    assert data_range(known) == (1, 4)
    assert data_range(np.array([0.2, 0.5, 0.1])) is None


@pytest.mark.parametrize("naca", ["9306", "9707", "0040", "9226"])
@pytest.mark.parametrize("reynolds", [2e5, 1e7])
def test_the_corners_of_the_range_give_an_estimate_or_nothing(naca, reynolds):
    stall = estimate_stall(Airfoil(naca), reynolds)
    assert np.isnan(stall["alpha"]) == np.isnan(stall["cl"])
    assert np.isnan(stall["alpha"]) or 0 <= stall["alpha"] <= 20


def test_peak_is_only_real_when_lift_drops_or_levels_off():
    rising, falling = np.array([0.1, 0.5, 0.9, 1.2]), np.array([0.1, 0.8, 1.2, 1.0])
    assert computed_peak(rising, 0, 3) == (3, False)
    assert computed_peak(falling, 0, 3) == (2, True)
