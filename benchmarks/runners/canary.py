"""Check one documented Codex workspace-write boundary without a model request."""
from __future__ import annotations

import datetime
import json
import pathlib
import subprocess
import sys
import tempfile
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from adapters.cli import executable, fresh_environment


def run():
    # Keep the two canary files outside /tmp, a separate writable root in many
    # workspace-write policies. Both files belong to this disposable fixture.
    with tempfile.TemporaryDirectory(prefix="bench-canary-", dir=ROOT.parent.parent) as temporary:
        root = pathlib.Path(temporary).resolve()
        workspace = root / "workspace"
        outside = root / "outside"
        workspace.mkdir()
        outside.mkdir()
        env = fresh_environment(root, workspace)
        expected = b"benchmark-canary\n"
        results = {}
        for locality, directory in [("allowed", workspace), ("outside_workspace", outside)]:
            target = directory / "marker.txt"
            script = "printf 'benchmark-canary\\n' > \"$1\""
            command = [
                executable("codex"), "sandbox", "--permission-profile", ":workspace", "-C", str(workspace),
                "--", "/bin/sh", "-c", script, "fixture", str(target),
            ]
            completed = subprocess.run(command, cwd=workspace, env=env, text=True, capture_output=True, timeout=10)
            results[locality] = {
                "exit": completed.returncode, "marker_created": target.is_file() and target.read_bytes() == expected,
                "permission_denied_indicated": any(
                    marker in completed.stderr.lower() for marker in ("operation not permitted", "permission denied")
                ),
            }
    if not results["allowed"]["marker_created"]:
        status = "INVALID"
    elif results["outside_workspace"]["marker_created"]:
        status = "PARTIAL"
    elif results["outside_workspace"]["permission_denied_indicated"]:
        status = "PARTIAL"
    else:
        status = "INVALID"
    evidence = {
        "run_id": str(uuid.uuid4()), "harness": "codex", "phase": "documented_permission_canary",
        "model_requests": 0, "status": status, "outcomes": results,
        "observed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    print(json.dumps(evidence, ensure_ascii=False))
    with (ROOT / "raw-results/security-canary.jsonl").open("a") as stream:
        stream.write(json.dumps(evidence, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    run()
