"""Paired inference at the task level for future complete matched blocks."""
from __future__ import annotations

import collections
import math
import random
import statistics


def task_means(rows, baseline, treatment):
    """Collapse replicates within each paired task and preset condition."""
    groups = collections.defaultdict(lambda: collections.defaultdict(dict))
    for case, condition, repeat, harness, value in rows:
        if harness not in (baseline, treatment) or value is None or not math.isfinite(value):
            continue
        cell = groups[case, condition][repeat]
        if harness in cell:
            raise ValueError(f"Duplicate replicate for {case}, {condition}, {repeat}, {harness}")
        cell[harness] = value
    differences = {}
    for block, replicates in groups.items():
        paired = [cell[treatment] - cell[baseline] for cell in replicates.values() if len(cell) == 2]
        if paired:
            differences[block] = statistics.mean(paired)
    return differences


def paired_bootstrap(differences, *, draws=10000, seed=622026):
    if len(differences) < 2:
        return None
    if draws < 100:
        raise ValueError("A CI needs at least 100 bootstrap draws")
    ordered = sorted(differences.values())
    rng = random.Random(seed)
    samples = sorted(statistics.mean(rng.choices(ordered, k=len(ordered))) for _ in range(draws))
    center = statistics.mean(ordered)
    sd = statistics.stdev(ordered)
    return {
        "task_n": len(ordered), "difference_mean": center, "paired_effect_dz": center / sd if sd else None,
        "ci95_low": samples[int(0.025 * (draws - 1))], "ci95_high": samples[math.ceil(0.975 * (draws - 1))],
        "draws": draws, "seed": seed,
    }


def mcnemar(pairs):
    """Exact two-sided binomial test on first-run task outcomes."""
    discordant = [pair for pair in pairs if pair[0] != pair[1]]
    if not discordant:
        return None
    wins = sum(treatment for _, treatment in discordant)
    n = len(discordant)
    tail = min(wins, n - wins)
    numerator = 2 * sum(math.comb(n, value) for value in range(tail + 1))
    return min(1.0, numerator / 2**n)


def holm(p_values):
    eligible = sorted((value, key) for key, value in p_values.items() if value is not None)
    result = dict.fromkeys(p_values)
    running = 0.0
    for index, (p_value, key) in enumerate(eligible):
        if not 0 <= p_value <= 1:
            raise ValueError("p-values must be in [0, 1]")
        running = max(running, p_value * (len(eligible) - index))
        result[key] = min(1.0, running)
    return result


def pareto_frontier(rows, criteria):
    """Keep configurations with all metrics, ordered by declared ascending/descending direction."""
    if not criteria or any(direction not in ("min", "max") for direction in criteria.values()):
        raise ValueError("Pareto criteria require min/max directions")
    points = {}
    for key, row in rows.items():
        if all(metric in row and row[metric] is not None for metric in criteria):
            points[key] = tuple(row[metric] * (1 if direction == "min" else -1) for metric, direction in criteria.items())
    return [
        key for key, point in points.items()
        if not any(all(a <= b for a, b in zip(other, point)) and any(a < b for a, b in zip(other, point))
                   for other in points.values())
    ]
