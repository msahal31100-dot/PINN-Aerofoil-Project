"""NACA 4-digit airfoil geometry.

The NACA 4-digit equations (Abbott & von Doenhoff, *Theory of Wing Sections*,
1959) describe a section with three numbers, all as fractions of chord:

    m   maximum camber
    p   chordwise position of the maximum camber
    t   maximum thickness

The equations are continuous in m, p and t, so we are not limited to the whole
"digits" of catalogue names. NACA 2412 is (m, p, t) = (0.02, 0.4, 0.12), but we
can just as well build (0.0237, 0.413, 0.118). That gives the networks a
smooth, continuous design space to learn instead of a handful of grid points.
"""
import numpy as np

from src import config

# Thickness-distribution coefficients a0 ... a4. The last one decides the trailing edge:
#   -0.1015  original NACA definition: a thin blunt edge (0.25% of chord for t = 12%).
#            The wind-tunnel models had it and XFoil's own "NACA 2412" command uses it.
#   -0.1036  closes the edge exactly (zero thickness at x = 1). Potential flow needs a
#            sharp edge for the Kutta condition, so the flow PINN uses this one.
# The two shapes differ by at most 0.25% of chord, and only near the trailing edge.
A0_TO_A3 = (0.2969, -0.1260, -0.3516, 0.2843)
A4_BLUNT, A4_SHARP = -0.1015, -0.1036


def cosine_spacing(n_points):
    """x-coordinates from 0 to 1, clustered near the leading and trailing edges.

    Pressure changes fastest near the leading edge, so the geometry needs more
    points there. Taking x = (1 - cos(beta)) / 2 with beta evenly spaced in
    [0, pi] puts points close together at both ends and sparse in the middle.
    """
    beta = np.linspace(0.0, np.pi, n_points)
    return 0.5 * (1.0 - np.cos(beta))


def thickness_distribution(x, t, sharp_te=True):
    """Half-thickness y_t(x) of the symmetric NACA 00xx section."""
    a0, a1, a2, a3 = A0_TO_A3
    a4 = A4_SHARP if sharp_te else A4_BLUNT
    return 5.0 * t * (a0 * np.sqrt(x) + a1 * x + a2 * x**2 + a3 * x**3 + a4 * x**4)


def camber_line(x, m, p):
    """Mean camber line y_c(x) and its slope dy_c/dx.

    Two parabolas that meet at x = p, where the camber reaches its maximum m.
    For m = 0 both are zero everywhere (a symmetric airfoil).
    """
    yc = np.zeros_like(x)
    slope = np.zeros_like(x)

    front = x < p
    back = ~front
    yc[front] = m / p**2 * (2 * p * x[front] - x[front] ** 2)
    yc[back] = m / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * x[back] - x[back] ** 2)
    slope[front] = 2 * m / p**2 * (p - x[front])
    slope[back] = 2 * m / (1 - p) ** 2 * (p - x[back])
    return yc, slope


def naca4_surfaces(m, p, t, n_points=100, sharp_te=True):
    """Upper and lower surfaces, each ordered leading edge -> trailing edge.

    The thickness is laid off perpendicular to the camber line (the standard
    NACA construction), not straight up in y. That is why we need the angle
    theta of the camber line at every point.
    """
    x = cosine_spacing(n_points)
    yt = thickness_distribution(x, t, sharp_te)
    yc, slope = camber_line(x, m, p)
    theta = np.arctan(slope)

    xu = x - yt * np.sin(theta)
    yu = yc + yt * np.cos(theta)
    xl = x + yt * np.sin(theta)
    yl = yc - yt * np.cos(theta)
    return (xu, yu), (xl, yl)


def naca4_coordinates(m, p, t, n_points=100, sharp_te=True):
    """Coordinates in the order XFoil expects, as an (N, 2) array.

    Start at the trailing edge, run forward along the upper surface to the
    leading edge, then back along the lower surface to the trailing edge.
    The leading-edge point is written once, so N = 2 * n_points - 1.
    """
    (xu, yu), (xl, yl) = naca4_surfaces(m, p, t, n_points, sharp_te)
    upper = np.column_stack([xu[::-1], yu[::-1]])  # trailing edge -> leading edge
    lower = np.column_stack([xl[1:], yl[1:]])       # leading edge -> trailing edge
    return np.vstack([upper, lower])


def naca_label(m, p, t):
    """Nearest catalogue name, e.g. (0.0237, 0.413, 0.118) -> 'NACA 2412'.

    Only a human-readable hint. The exact values live in the parameter table.
    """
    camber_digit = round(m * 100)
    position_digit = round(p * 10) if camber_digit > 0 else 0  # NACA 00xx convention
    return f"NACA {camber_digit}{position_digit}{round(t * 100):02d}"


def fold(m, p, t):
    """How close the lower surface is to folding, 1 = it does.

    In front of its highest point the camber line has the curvature 2m/p^2. The lower surface runs
    t/2 below it, on the inside of that bend. It creases where t/2 reaches the radius p^2/(2m).
    """
    return t * m / p**2


def beyond_tests(m, p, t):
    """Is the nearest NACA number past 4424? The wind-tunnel data in this project ends there."""
    number = int(naca_label(m, p, t).split()[1])
    low, high = config.TESTED_THICKNESS
    return number > int(config.LAST_TESTED) or not low <= round(t, 2) <= high


def parse_naca(digits):
    """'2412' or 'NACA 2412' -> (m, p, t) = (0.02, 0.4, 0.12)."""
    digits = str(digits).upper().replace("NACA", "").strip()
    if len(digits) != 4 or not digits.isdigit():
        raise ValueError(f"'{digits}' is not a NACA 4-digit number, e.g. 2412")
    m, p, t = int(digits[0]) / 100, int(digits[1]) / 10, int(digits[2:]) / 100
    if m > 0 and p == 0:
        raise ValueError(f"NACA {digits}: a cambered airfoil needs a camber position (2nd digit)")
    return m, (p if m > 0 else 0.4), t   # p has no effect when m = 0


def write_dat(path, coords, name):
    """Write a plain-text airfoil file that XFoil's LOAD command can read:
    a name line, then one 'x y' pair per line."""
    coords = np.round(coords, 6) + 0.0  # "+ 0.0" turns -0.0 into 0.0 for a tidy file
    with open(path, "w") as f:
        f.write(name + "\n")
        for x, y in coords:
            f.write(f"{x:10.6f} {y:10.6f}\n")
