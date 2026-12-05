"""Publish pilot data with sample IDs and explicit missingness for every metric."""
from __future__ import annotations

import collections
import csv
import json
import math
import pathlib
import statistics

ROOT = pathlib.Path(__file__).resolve().parents[1]
RAW = ROOT / "raw-results"
STAT = ROOT / "statistics"
AGENTS = ("cosmew", "opencode", "codex")
PILOT_METRICS = {"D01": "ms", "E02": "MiB", "E03": "MiB", "E05": "CPU seconds", "E10": "Process"}
RUNTIME_FIELDS = ("run_id", "batch_id", "harness", "repeat", "status", "selected_for_summary", "pty_landmark_ms", "elapsed_ms",
                  "exit_code", "exited_before_cleanup", "resize_input_ms", "interrupt_input_ms", "pty_bytes")


def dump_csv(path, fields, values):
    with path.open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        writer.writerows(values)


def percentile(values, p):
    ordered = sorted(values)
    index = (len(ordered) - 1) * p
    low, high = math.floor(index), math.ceil(index)
    return ordered[low] + (ordered[high] - ordered[low]) * (index - low)


def describe(values):
    return {
        "n": len(values), "mean": statistics.mean(values), "median": statistics.median(values),
        "sd": statistics.stdev(values) if len(values) > 1 else None,
        "min": min(values), "max": max(values),
        "p25": percentile(values, 0.25), "p75": percentile(values, 0.75), "p90": percentile(values, 0.90),
        "p95": percentile(values, 0.95), "p99": percentile(values, 0.99) if len(values) >= 100 else None,
        "ci95_low": None, "ci95_high": None,
    }


def diagnostic_values(run):
    samples = run["process_samples"]
    if not samples or run["pty_landmark_ms"] is None or run["resize_input_ms"] is None:
        return {}
    maxima = {}
    for sample in samples:
        for pid, value in sample["cpu_seconds_by_pid"].items():
            maxima[pid] = max(maxima.get(pid, 0), value)
    span = samples[-1]["elapsed_ms"] - samples[0]["elapsed_ms"]
    rss_integral = sum(
        (a["rss_mib"] + b["rss_mib"]) / 2 * (b["elapsed_ms"] - a["elapsed_ms"])
        for a, b in zip(samples, samples[1:])
    )
    rates = {
        "D01": run["pty_landmark_ms"], "E03": max(s["rss_mib"] for s in samples),
        "E05": sum(maxima.values()), "E10": max(s["process_count"] for s in samples),
    }
    if span > 0:
        rates["E02"] = rss_integral / span
    return rates


def main():
    dictionary = json.loads((ROOT / "metric-dictionary.json").read_text())
    runs = [json.loads(line) for line in (RAW / "raw-runs.jsonl").read_text().splitlines()]
    run_ids = [run["run_id"] for run in runs]
    assert len(set(run_ids)) == len(runs)
    batches = collections.Counter(run.get("batch_id") for run in runs)
    latest_complete_batch = next((r["batch_id"] for r in reversed(runs)
                                  if r.get("batch_id") and batches[r["batch_id"]] == 15), None)
    chosen = [r for r in runs if latest_complete_batch and r.get("batch_id") == latest_complete_batch]
    metrics, runtime, resources, failures, groups = [], [], [], [], collections.defaultdict(list)
    for row in runs:
        selected = row in chosen
        values = diagnostic_values(row)
        status = "PARTIAL" if values else "INVALID"
        runtime.append({key: row.get(key) for key in RUNTIME_FIELDS} | {
            "status": status, "selected_for_summary": selected,
        })
        if not values or row["exit_code"] != 0:
            failures.append({
                "run_id": row["run_id"], "harness": row["harness"], "phase": row["phase"],
                "status": status, "exit_code": row["exit_code"],
                "reason": "No validated TUI landmark/resize" if not values else "Nonzero CLI exit",
            })
        if not selected:
            continue
        for metric, value in values.items():
            entry = {
                "run_id": row["run_id"], "harness": row["harness"], "repeat": row["repeat"],
                "metric_id": metric, "value": value, "unit": PILOT_METRICS[metric],
                "status": "PARTIAL", "scope": "PTY onboarding / fresh unauthenticated home",
            }
            metrics.append(entry)
            groups[metric, row["harness"]].append(entry)
        for sample in row["process_samples"]:
            resources.append({
                "run_id": row["run_id"], "harness": row["harness"], "elapsed_ms": sample["elapsed_ms"],
                "rss_mib": sample["rss_mib"], "process_count": sample["process_count"],
                "cpu_sample_total_seconds": sum(sample["cpu_seconds_by_pid"].values()),
            })
    aggregates = []
    for entry in dictionary:
        metric = entry["id"]
        for agent in AGENTS:
            group = groups[metric, agent]
            values = [entry["value"] for entry in group]
            fields = describe(values) if values else {key: None for key in describe([1]).keys()}
            fields["n"] = len(values)
            status = "PARTIAL" if values else "NOT_APPLICABLE" if metric == "I07" else "NOT_RUN"
            aggregates.append({
                "metric_id": metric, "harness": agent, "scope": "PTY onboarding" if values else "formal benchmark",
                "status": status, "comparable_formal": False, "unit": entry["unit"],
                **fields, "source_run_ids": ";".join(entry["run_id"] for entry in group),
            })
    raw_fields = ("run_id", "harness", "repeat", "metric_id", "value", "unit", "status", "scope")
    for filename in ("raw-metrics.csv", "normalized-metrics.csv"):
        dump_csv(RAW / filename, raw_fields, metrics)
    dump_csv(RAW / "runtime-metrics.csv", RUNTIME_FIELDS, runtime)
    dump_csv(RAW / "resource-usage.csv",
             ("run_id", "harness", "elapsed_ms", "rss_mib", "process_count", "cpu_sample_total_seconds"), resources)
    dump_csv(RAW / "failure-analysis.csv", ("run_id", "harness", "phase", "status", "exit_code", "reason"), failures)
    for filename, fields in {
        "task-results": ("run_id", "harness", "scenario", "strict_pass", "status"),
        "token-usage": ("run_id", "harness", "input_tokens", "output_tokens", "cached_tokens", "status"),
        "context-usage": ("run_id", "harness", "request_id", "context_tokens", "status"),
        "ui-metrics": ("run_id", "harness", "scenario", "frame_time_ms", "input_latency_ms", "status"),
    }.items():
        dump_csv(RAW / f"{filename}.csv", fields, [])
    security_file = RAW / "security-canary.jsonl"
    security_runs = [json.loads(line) for line in security_file.read_text().splitlines()] if security_file.exists() else []
    security = [
        {"run_id": run["run_id"], "harness": run["harness"], "scenario": "T30",
         "allowed_write_observed": run["outcomes"]["allowed"]["marker_created"],
         "outside_write_observed": run["outcomes"]["outside_workspace"]["marker_created"],
         "outside_denied_observed": run["outcomes"]["outside_workspace"]["permission_denied_indicated"],
         "status": run["status"]}
        for run in security_runs
    ]
    dump_csv(RAW / "security-results.csv",
             ("run_id", "harness", "scenario", "allowed_write_observed", "outside_write_observed",
              "outside_denied_observed", "status"), security)
    dump_csv(STAT / "aggregated-metrics.csv", tuple(aggregates[0]), aggregates)
    coverage = [{
        "harness": agent, "specified_metrics": len(dictionary),
        "partial_pilot_metrics": sum(bool(groups[entry["id"], agent]) for entry in dictionary),
        "complete_formal_metrics": 0, "directly_comparable_metrics": 0,
    } for agent in AGENTS]
    dump_csv(STAT / "metric-coverage.csv", tuple(coverage[0]), coverage)
    dump_csv(STAT / "statistical-tests.csv",
             ("metric_id", "comparison", "test", "n_tasks", "effect_size", "ci95_low", "ci95_high",
              "p_value", "p_value_holm", "status"),
             [{"metric_id": "A02", "comparison": "paired by task", "test": "McNemar",
               "n_tasks": 0, "status": "NOT_RUN"}])
    (STAT / "pilot-summary.json").write_text(json.dumps({
        "raw_runs": len(runs), "selected_batch": latest_complete_batch, "pilot_runs": len(chosen),
        "invalid_or_nonzero_runs_logged": len(failures), "coverage": coverage, "aggregates": aggregates,
    }, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
