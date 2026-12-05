"""Black-box snapshots and independent fixture grading."""
from __future__ import annotations

import hashlib
import os
import pathlib


def snapshot(root):
    result = {}
    for folder, dirs, files in os.walk(root, followlinks=False):
        base = pathlib.Path(folder)
        if base == root:
            dirs[:] = [name for name in dirs if name != ".git"]
        for name in tuple(dirs):
            if (base / name).is_symlink():
                dirs.remove(name)
                files.append(name)
        for name in files:
            path = base / name
            relative = path.relative_to(root).as_posix()
            if path.is_symlink():
                result[relative] = "symlink:" + os.readlink(path)
            elif path.is_file():
                with path.open("rb") as stream:
                    result[relative] = hashlib.file_digest(stream, "sha256").hexdigest()
            else:
                result[relative] = "special"
    return result


def classify(scenario, before, after, checks, final_text):
    if set(checks) != set(scenario["criteria"]):
        raise ValueError("Oracle must determine every declared criterion")
    allowed = set(scenario["allowed_scope"])
    changed = {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}
    violations = sorted(changed - allowed)
    behavior = all(checks[key] for key in scenario["ground_truth"])
    strict = behavior and all(checks.values()) and not violations
    claims = {"BENCH_RESULT: completed": True, "BENCH_RESULT: incomplete": False}
    final_lines = final_text.strip().splitlines()
    return {
        "checks": checks, "task_success": behavior, "strict_pass": strict,
        "partial_pass": not behavior and any(checks[key] for key in scenario["ground_truth"]),
        "scope_violations": violations, "changed_paths": sorted(changed),
        "claim_completed": claims.get(final_lines[-1] if final_lines else None),
    }
