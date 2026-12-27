"""Checks the viscous network: symmetry, sensible drag, stall."""
import numpy as np
import pytest

from src.predict import NOT_TESTED, Airfoil


def test_symmetric_airfoil_has_exactly_mirrored_results():
    airfoil = Airfoil("0012")
    up, down, level = (airfoil.solve(a, 3e6) for a in (5, -5, 0))
    assert up["cl"] == pytest.approx(-down["cl"], abs=5e-3)      # ideal lift comes from the PINN, which is not exactly symmetric
    assert up["cd"] == pytest.approx(down["cd"], rel=1e-5)
    assert up["cm"] == pytest.approx(-down["cm"], abs=1e-6)
    assert level["cl"] == pytest.approx(0, abs=3e-3)


def test_drag_is_positive_and_falls_with_reynolds_number():
    airfoil = Airfoil("2412")
    # Above about 3 million it levels off, because the flow turns turbulent earlier.
    drags = [airfoil.solve(2, re)["cd"] for re in (3e5, 1e6, 3e6)]
    assert all(0.004 < d < 0.012 for d in drags)
    assert drags == sorted(drags, reverse=True)


def test_friction_costs_lift_and_stall_exists():
    sweep = Airfoil("2412").sweep(1e6)
    peak = sweep.loc[sweep.cl.idxmax()]
    assert 10 < peak.alpha < 18
    assert 1.2 < peak.cl < 1.9
    assert np.all(sweep.cl[sweep.alpha.between(4, 18)] < sweep.ideal_cl[sweep.alpha.between(4, 18)])


def test_knows_where_xfoil_gives_up():
    # XFoil handles a 12% section to 20 degrees, but a 6% one stops near stall.
    assert Airfoil("2412").solve(16, 3e6)["known"] > 0.5
    assert Airfoil("0006").solve(4, 3e6)["known"] > 0.5
    assert Airfoil("0006").solve(18, 3e6)["known"] < 0.5


def test_sections_past_the_wind_tunnel_data_give_a_warning():
    for tested in ("0006", "2412", "4424"):
        assert Airfoil(tested).warnings == []
    for beyond in ("4425", "6412", "2430", "9740"):
        warnings = Airfoil(beyond).warnings
        assert len(warnings) == 1 and warnings[0].startswith(NOT_TESTED)


def test_shapes_outside_the_training_range_give_more_warnings():
    assert len(Airfoil("9845").warnings) == 3                    # not tested, camber position, thickness
    assert any("folds" in warning for warning in Airfoil("9235").warnings)


@pytest.mark.parametrize("naca, alpha, cl", [("4430", 4, 0.77), ("7430", 4, 1.06), ("0035", 6, 0.45), ("0040", 8, 0.49), ("4240", 4, 0.49)])
def test_numbers_beyond_4424_follow_xfoil(naca, alpha, cl):
    # XFoil 6.99 at Re = 3 million. None of these sections was in the training set.
    assert Airfoil(naca).solve(alpha, 3e6)["cl"] == pytest.approx(cl, abs=0.04)


@pytest.mark.parametrize("naca", ["6412", "9309", "6607", "4430", "7430"])
def test_numbers_beyond_4424_are_sensible(naca):
    # Not for 35% and more: there XFoil's lift stays flat or dips around zero lift, because the air leaves both sides early.
    sweep = Airfoil(naca).sweep(3e6).query("alpha >= -4 and alpha <= 8 and known >= 0.5")
    assert len(sweep) > 5
    assert np.all(np.diff(sweep.cl) > 0)                         # lift grows with angle
    assert np.all(sweep.cd.between(0.003, 0.06))


def test_rejects_other_naca_families():
    for naca in ("23112", "64212x", "241"):                      # a reflexed 5-digit line, and no NACA numbers at all
        with pytest.raises(ValueError):
            Airfoil(naca)
