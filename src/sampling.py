"""Latin hypercube sampling (LHS) of the airfoil design space.

Why LHS instead of a regular grid or plain random sampling?

* A grid with ~200 points in 3 dimensions gives only 6 distinct values per
  parameter (6^3 = 216). The network would only ever see 6 thicknesses.
* Plain random sampling leaves clumps and gaps purely by chance.
* LHS cuts each parameter's range into N equal slices and puts exactly one
  sample in each slice. Every parameter gets N distinct, evenly spread values,
  while the way they are combined stays random.

LHS on its own can still pair slices badly (e.g. points lined up along a
diagonal). So we generate many LHS designs and keep the one whose two closest
points are furthest apart, the "maximin" criterion.
"""
import numpy as np


def latin_hypercube(n_samples, n_dims, rng):
    """One random LHS design on the unit cube [0, 1)^n_dims."""
    samples = np.empty((n_samples, n_dims))
    for d in range(n_dims):
        # One random point inside each of the n equal-width slices ...
        points = (np.arange(n_samples) + rng.random(n_samples)) / n_samples
        # ... shuffled, so slices are paired randomly across dimensions.
        samples[:, d] = rng.permutation(points)
    return samples


def min_pairwise_distance(samples):
    """Smallest Euclidean distance between any two points in the design."""
    diff = samples[:, None, :] - samples[None, :, :]
    dist = np.sqrt((diff**2).sum(axis=-1))
    np.fill_diagonal(dist, np.inf)  # ignore each point's distance to itself
    return dist.min()


def maximin_latin_hypercube(n_samples, n_dims, seed, n_candidates=100):
    """Best of `n_candidates` random LHS designs by the maximin criterion.

    The same seed always gives the same design, so the dataset is reproducible.
    """
    rng = np.random.default_rng(seed)
    best, best_score = None, -np.inf
    for _ in range(n_candidates):
        candidate = latin_hypercube(n_samples, n_dims, rng)
        score = min_pairwise_distance(candidate)
        if score > best_score:
            best, best_score = candidate, score
    return best


def scale_to_ranges(unit_samples, ranges):
    """Map unit-cube samples to physical ranges: value = low + u * (high - low)."""
    lows = np.array([low for low, high in ranges])
    highs = np.array([high for low, high in ranges])
    return lows + unit_samples * (highs - lows)
