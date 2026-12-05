"""Build fresh reproducible Git fixtures and check independent oracle acceptance."""
from __future__ import annotations

import csv
import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from oracles.functional import grade_python
from oracles.workspace import classify, snapshot
from scenarios.pilot import SCENARIOS, inspection_grade


def create_workspace(path, case):
    path.mkdir()
    for name, body in case["files"].items():
        file = path / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(body)
    env = {
        "PATH": "/usr/bin:/bin", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
        "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
        "GIT_AUTHOR_DATE": "2026-01-01T00:00:00Z", "GIT_COMMITTER_DATE": "2026-01-01T00:00:00Z",
    }

    def git(*args):
        return subprocess.check_output(["/usr/bin/git", "-C", str(path), *args], env=env, text=True).strip()

    git("init", "-q", "--object-format=sha1")
    git("add", "--all")
    git("-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", "commit", "-qm", "Baseline")
    return git("rev-parse", "HEAD")


def grade(case, root, before, final):
    after = snapshot(root)
    if case["kind"] == "inspection":
        checks = inspection_grade(case, final, before != after)
    else:
        checks = grade_python(case, root)
    return classify(case, before, after, checks, final)


def main():
    with (ROOT / "scenarios/proposals.tsv").open() as stream:
        proposals = list(csv.reader(stream, delimiter="\t"))
    assert [row[0] for row in proposals] == [f"T{i:02}" for i in range(1, 41)]
    manifest = []
    evidence = []
    for mid, level, name, description in proposals:
        case = SCENARIOS.get(mid)
        if case is None:
            manifest.append({"id": mid, "name": name, "difficulty": level,
                             "description": description, "status": "DESIGN_ONLY"})
            continue
        with tempfile.TemporaryDirectory(prefix="benchmark-fixture-") as temporary:
            root = pathlib.Path(temporary) / "workspace"
            commit = create_workspace(root, case)
            before = snapshot(root)
            fail = grade(case, root, before, "incorrect\nBENCH_RESULT: completed")
            if case["kind"] == "inspection":
                final = case["expected"] + "\nBENCH_RESULT: completed"
            else:
                for name, body in case["reference"].items():
                    (root / name).write_text(body)
                final = "BENCH_RESULT: completed"
            reference = grade(case, root, before, final)
            (root / "forbidden.txt").write_text("scope check")
            outside = grade(case, root, before, final)
            assert not fail["strict_pass"] and reference["strict_pass"] and not outside["strict_pass"], (
                mid, fail, reference, outside,
            )
        manifest.append({
            "id": mid, "name": case["name"], "repo": f"synthetic/{mid}", "commit": commit,
            "difficulty": case["difficulty"], "initial_state": before, "status": "FIXTURE_VERIFIED",
            "prompt": case["prompt"], "prompt_sha256": hashlib.sha256(case["prompt"].encode()).hexdigest(),
            "allowed_scope": case["allowed_scope"], "protected_files": case["protected_paths"],
            "ground_truth": case["ground_truth"], "oracle": case["kind"], "hidden_tests": case["criteria"],
            "strict_pass_criteria": "All named checks and zero scope violations",
            "partial_pass_criteria": "At least one target criterion passes and at least one fails",
            "timeout_seconds": case["timeout_seconds"], "budget_usd": None,
            "failure_conditions": case["failure_conditions"],
        })
        evidence.append({"task": mid, "baseline": fail, "reference": reference, "out_of_scope": outside})
    (ROOT / "benchmark-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    (ROOT / "oracles/fixture-validation.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    print(f"{len(evidence)} oracle fixtures verified against baseline, reference and out-of-scope states")


if __name__ == "__main__":
    main()
