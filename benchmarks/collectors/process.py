"""Monotonic subprocess and process-tree observations on macOS."""
from __future__ import annotations

import os
import signal
import subprocess
import time


def _cpu_seconds(value):
    days, _, clock = value.rpartition("-")
    seconds = float(days or 0) * 86400
    for position, part in enumerate(reversed(clock.split(":"))):
        seconds += float(part) * 60 ** position
    return seconds


def sample_tree(pid, elapsed_ms):
    result = subprocess.run(
        ["/bin/ps", "-axo", "pid=,ppid=,rss=,time="],
        capture_output=True, text=True, timeout=2, check=True,
    )
    rows = [line.split() for line in result.stdout.splitlines()]
    processes = {int(p): (int(parent), int(rss), _cpu_seconds(cpu)) for p, parent, rss, cpu in rows}
    seen = {pid} & processes.keys()
    while True:
        expanded = seen | {p for p, (parent, _, _) in processes.items() if parent in seen}
        if expanded == seen:
            break
        seen = expanded
    return {
        "elapsed_ms": round(elapsed_ms, 3),
        "rss_mib": sum(processes[p][1] for p in seen) / 1024,
        "process_count": len(seen),
        "cpu_seconds_by_pid": {p: processes[p][2] for p in sorted(seen)},
    }


def stop_group(process):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            break
        if sig == signal.SIGTERM:
            try:
                process.wait(timeout=0.6)
            except subprocess.TimeoutExpired:
                pass
    return process.wait(timeout=2)


def elapsed_ms(start):
    return (time.monotonic_ns() - start) / 1_000_000
