"""Checks the geometry and sampling against known values.

Run everything from the repository root:  python -m pytest
"""
import numpy as np
import pytest

from src.families import FIVE, FOUR, camber_for_design_lift, cubic_scale
from src.naca import beyond_tests, coordinates, family_of, naca_label, parse_naca, surfaces
from src.sampling import latin_hypercube, maximin_latin_hypercube, scale_to_ranges


def test_naca0012_is_12_percent_thick_at_30_percent_chord():
    (xu, yu), (_, yl) = surfaces(0.0, 0.4, 0.12, n_points=401)
    thickness = yu - yl
    i = np.argmax(thickness)
    assert thickness[i] == pytest.approx(0.12, abs=1e-3)
    assert xu[i] == pytest.approx(0.30, abs=0.01)


def test_symmetric_airfoil_is_mirror_image():
    (xu, yu), (xl, yl) = surfaces(0.0, 0.4, 0.12)
    np.testing.assert_allclose(xu, xl)
    np.testing.assert_allclose(yu, -yl)


def test_naca2412_camber_peaks_at_2_percent_at_40_percent_chord():
    x = np.linspace(0, 1, 1001)
    yc, slope, _ = FOUR.camber_line(x, 0.02, 0.4)
    assert yc.max() == pytest.approx(0.02, abs=1e-6)
    assert x[np.argmax(yc)] == pytest.approx(0.4, abs=1e-3)
    assert slope[400] == pytest.approx(0.0, abs=1e-9)  # flat at the peak


def test_coordinates_are_in_xfoil_order_with_closed_trailing_edge():
    coords = coordinates(0.04, 0.3, 0.15, n_points=100)
    assert coords.shape == (199, 2)
    np.testing.assert_allclose(coords[0], [1.0, 0.0], atol=1e-9)    # starts at TE
    np.testing.assert_allclose(coords[-1], [1.0, 0.0], atol=1e-9)   # ends at TE
    np.testing.assert_allclose(coords[99], [0.0, 0.0], atol=1e-12)  # nose point in the middle
    # On a cambered airfoil the thickness is laid off perpendicular to a sloping
    # camber line, so the most forward point sits slightly ahead of x = 0 on the
    # upper surface, a couple of points before the nose point.
    assert 95 <= np.argmin(coords[:, 0]) <= 99
    assert coords[50, 1] > coords[150, 1]                           # upper surface first


def test_blunt_trailing_edge_is_the_original_naca_shape():
    coords = coordinates(0.0, 0.4, 0.12, sharp_te=False)
    assert coords[0, 1] - coords[-1, 1] == pytest.approx(0.00252, abs=1e-5)   # 0.25% of chord


def test_names():
    assert naca_label(0.02, 0.4, 0.12) == "NACA 2412"
    assert naca_label(0.0237, 0.413, 0.118) == "NACA 2412"
    assert naca_label(0.003, 0.33, 0.12) == "NACA 0012"
    assert parse_naca("NACA 4415") == (0.04, 0.4, 0.15)
    assert naca_label(*parse_naca("23012"), family_of("23012")) == "NACA 23012"
    for wrong in ("241", "2012", "23112", "2312a"):
        with pytest.raises(ValueError):
            parse_naca(wrong)


@pytest.mark.parametrize("position, r, k1", [(2, 0.1260, 51.64), (3, 0.2025, 15.957), (4, 0.2900, 6.643), (5, 0.3910, 3.230)])
def test_five_digit_camber_lines_match_nacas_table(position, r, k1):
    # Jacobs & Pinkerton, NACA Report 537 (1935), for a design lift coefficient of 0.3
    camber = camber_for_design_lift(0.3, position / 20)
    k, end = cubic_scale(camber, position / 20)
    assert end == pytest.approx(r, rel=0.003) and 6 * k == pytest.approx(k1, rel=0.004)
    x = np.linspace(0, 1, 2001)
    line = FIVE.camber_line(x, camber, position / 20)[0]
    assert line.max() == pytest.approx(camber) and x[line.argmax()] == pytest.approx(position / 20, abs=1e-3)


def test_beyond_4424_goes_by_number_and_thickness():
    tested = ["0006", "0024", "2412", "2712", "4424"]
    beyond = ["4425", "4506", "6412", "0025", "2430", "9740"]
    assert not any(beyond_tests(*parse_naca(naca)) for naca in tested)
    assert all(beyond_tests(*parse_naca(naca)) for naca in beyond)
    for naca, untested in (("23012", False), ("23024", False), ("23030", True), ("22012", True), ("43015", True)):
        assert beyond_tests(*parse_naca(naca), FIVE) == untested, naca


def test_fold_is_1_where_the_lower_surface_creases():
    # Below 1 the lower surface runs from the nose to the tail without turning back. Above 1 it turns back for a stretch.
    def creases(m, p, t):
        x = surfaces(m, p, t, n_points=800)[1][0]          # lower surface, from the nose to the trailing edge
        return np.any(np.diff(x) < 0)
    assert FOUR.fold(0.09, 0.2, 0.40) == pytest.approx(0.9) and not creases(0.09, 0.2, 0.40)
    assert FOUR.fold(0.09, 0.15, 0.30) == pytest.approx(1.2) and creases(0.09, 0.15, 0.30)


def test_lhs_puts_exactly_one_point_in_each_slice():
    n = 50
    samples = latin_hypercube(n, 3, np.random.default_rng(0))
    for d in range(3):
        slice_index = np.floor(samples[:, d] * n).astype(int)
        assert sorted(slice_index) == list(range(n))


def test_maximin_lhs_is_reproducible():
    a = maximin_latin_hypercube(30, 3, seed=1, n_candidates=10)
    b = maximin_latin_hypercube(30, 3, seed=1, n_candidates=10)
    np.testing.assert_array_equal(a, b)


def test_scale_to_ranges():
    unit = np.array([[0.0, 0.5], [1.0, 0.25]])
    scaled = scale_to_ranges(unit, [(0.08, 0.18), (0.2, 0.6)])
    np.testing.assert_allclose(scaled, [[0.08, 0.4], [0.18, 0.3]])
