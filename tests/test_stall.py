"""Checks the stall estimate against the wind tunnel and in the corners of the range."""
import numpy as np
import pytest

from src.families import FIVE, FOUR
from src.predict import Airfoil
from src.stall import (BEND_FROM, RealSection, computed_peak, data_range, estimate_stall, flat_plate, leave_one_out, load_calibration,
                       measured_stalls)


def test_sections_left_out_are_estimated_well():
    check = leave_one_out(measured_stalls())
    angle = (check.angle_estimate - check.angle_tunnel).abs()
    lift = (check.clmax_estimate / check.clmax_tunnel - 1).abs()
    assert angle.mean() < 1.5 and lift.mean() < 0.08
    # The computed peak on its own is several degrees late and far too high.
    assert (check.angle_computed - check.angle_tunnel).mean() > 3
    assert (check.clmax_computed / check.clmax_tunnel - 1).mean() > 0.2


def test_five_digit_sections_left_out_are_estimated_well():
    check = leave_one_out(measured_stalls(FIVE), FIVE)
    assert (check.angle_estimate - check.angle_tunnel).abs().mean() < 1.5
    assert (check.clmax_estimate / check.clmax_tunnel - 1).abs().mean() < 0.05


def test_the_tables_of_both_families_join_at_the_thinnest_tested_five_digit_section():
    four, five = load_calibration(FOUR).set_index("thickness"), load_calibration(FIVE).set_index("thickness")
    assert list(five.index) == [6, 8, 9, 10, 12, 15, 18, 21, 24]
    ratio = five.loc[[6, 8, 9, 10, 12]] / four.loc[[6, 8, 9, 10, 12]]
    assert np.allclose(ratio, ratio.loc[12], atol=1e-3)                       # the same shape, only scaled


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


@pytest.mark.parametrize("naca, reynolds", [("0012", 6e6), ("2412", 3e6), ("4424", 9e6), ("6412", 1e6), ("0009", 5e5)])
def test_real_curve_leaves_the_computed_one_smoothly_and_ends_in_the_stall(naca, reynolds):
    airfoil = Airfoil(naca)
    section, stall = RealSection(airfoil, reynolds), estimate_stall(airfoil, reynolds)
    alpha = np.arange(0, stall["alpha"], 0.02)
    lift, computed = section.at(alpha)["cl"], np.interp(alpha, section.alpha, section.cl)
    below = computed < BEND_FROM * stall["cl"]
    np.testing.assert_allclose(lift[below], computed[below])                    # nothing changes at low lift
    assert np.all(lift <= computed + 0.01) and np.all(np.diff(lift) > -1e-9)     # it only ever loses lift, and rises up to the stall
    assert np.abs(np.diff(lift, 2)).max() < 2e-3                                # no kink
    assert float(section.at(stall["alpha"])["cl"]) == pytest.approx(stall["cl"], abs=1e-6)


def test_after_the_stall_a_section_becomes_a_flat_plate():
    section = RealSection(Airfoil("0012"), 6e6)
    late = section.at(30)
    assert [float(late["cl"]), float(late["cd"])] == pytest.approx([float(v) for v in flat_plate(30)])
    assert not section.at(12)["stalled"] and section.at(17)["stalled"]
    # Ladson 1988, NACA 0012 at 18.2 degrees: lift 1.19, drag 0.25
    assert float(section.at(18.2)["cl"]) == pytest.approx(1.19, abs=0.4) and float(section.at(18.2)["cd"]) == pytest.approx(0.25, abs=0.06)


def test_without_a_known_stall_the_curve_is_not_bent():
    airfoil = Airfoil("0006")
    section = RealSection(airfoil, 5e5)
    assert float(section.at(4)["cl"]) == pytest.approx(float(airfoil.solve(4.0, 5e5)["cl"]), abs=1e-3)
    assert section.at(12)["stalled"]
