"""Minimum-cost linear assignment (Hungarian / Kuhn-Munkres with potentials, O(n^2 m)).

Implemented here to avoid a SciPy / lap dependency in the worker image.
"""

from __future__ import annotations

import numpy as np


def linear_assignment(cost: np.ndarray, thresh: float) -> tuple[list[tuple[int, int]], list[int], list[int]]:
    """Return (matches, unmatched_rows, unmatched_cols); pairs with cost > thresh are rejected."""
    n_rows, n_cols = cost.shape if cost.ndim == 2 else (0, 0)
    if n_rows == 0 or n_cols == 0:
        return [], list(range(n_rows)), list(range(n_cols))
    transposed = n_rows > n_cols
    c = cost.T if transposed else cost
    big = float(max(thresh, float(np.max(c[np.isfinite(c)]) if np.isfinite(c).any() else 0.0))) + 1.0
    c = np.where(np.isfinite(c) & (c <= thresh), c, big).astype(np.float64)
    assign = _hungarian(c)  # assign[row] = col for every row (rows <= cols)
    matches: list[tuple[int, int]] = []
    for r, col in enumerate(assign):
        if col >= 0 and c[r, col] <= thresh:
            matches.append((col, r) if transposed else (r, col))
    mr = {m[0] for m in matches}
    mc = {m[1] for m in matches}
    return (
        sorted(matches),
        [i for i in range(n_rows) if i not in mr],
        [j for j in range(n_cols) if j not in mc],
    )


def _hungarian(a: np.ndarray) -> list[int]:
    n, m = a.shape  # n <= m
    inf = float("inf")
    u = [0.0] * (n + 1)
    v = [0.0] * (m + 1)
    p = [0] * (m + 1)  # p[j] = row matched to column j (1-based), 0 = free
    way = [0] * (m + 1)
    for i in range(1, n + 1):
        p[0] = i
        j0 = 0
        minv = [inf] * (m + 1)
        used = [False] * (m + 1)
        while True:
            used[j0] = True
            i0 = p[j0]
            delta = inf
            j1 = 0
            row = a[i0 - 1]
            for j in range(1, m + 1):
                if not used[j]:
                    cur = row[j - 1] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j] = cur
                        way[j] = j0
                    if minv[j] < delta:
                        delta = minv[j]
                        j1 = j
            for j in range(m + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break
    result = [-1] * n
    for j in range(1, m + 1):
        if p[j] != 0:
            result[p[j] - 1] = j - 1
    return result
