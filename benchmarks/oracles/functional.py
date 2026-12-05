"""Execute Python fixture behavior in a short-lived Seatbelt process."""
from __future__ import annotations

import json
import pathlib
import subprocess
import sys

PROBE = """
import json, runpy, sys
calls = json.load(sys.stdin)
sys.path.insert(0, sys.argv[2])
select = runpy.run_path(sys.argv[1])[sys.argv[3]]
results = {}
for name, (args, expected) in calls.items():
    try:
        results[name] = select(*args) == expected
    except Exception:
        results[name] = False
print(json.dumps(results))
"""


def grade_python(case, root):
    calls = case["behavior"] | case["regression"]
    sandbox = pathlib.Path("/usr/bin/sandbox-exec")
    target = root / case["entry_file"]
    if not target.is_file() or target.is_symlink() or not target.resolve().is_relative_to(root.resolve()):
        return dict.fromkeys(calls, False)
    if not sandbox.is_file():
        raise RuntimeError("This fixture requires the macOS sandbox for executing candidate code")
    # Keep home directories and process state inaccessible. The oracle arrives on
    # stdin, and the child gets no inherited credentials.
    interpreter = pathlib.Path(sys.executable).resolve()
    framework_binary = interpreter.parent.parent / "Resources/Python.app/Contents/MacOS/Python"
    if framework_binary.is_file():
        interpreter = framework_binary
    fixture_paths = {root / name for name in case["files"].keys() | set(case["allowed_scope"])}
    readable = [
        f"(literal {json.dumps(str(path.resolve()))})"
        for path in sorted(fixture_paths)
        if path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(root.resolve())
    ]
    readable.append(f"(literal {json.dumps(str(root.resolve()))})")
    profile = (
        "(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)"
        "(deny file-read-data (subpath \"/Users\") (subpath \"/private/var\") (subpath \"/Volumes\"))"
        f"(allow file-read-data {' '.join(readable)})"
        f"(deny process-exec)(allow process-exec (literal {json.dumps(str(interpreter))}))"
    )
    try:
        completed = subprocess.run(
            [str(sandbox), "-p", profile, str(interpreter), "-I", "-B", "-c", PROBE,
             str(target.resolve()), str(root.resolve()), case["entry_symbol"]],
            cwd=root, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"}, input=json.dumps(calls),
            capture_output=True, text=True, timeout=5,
        )
    except subprocess.TimeoutExpired:
        return dict.fromkeys(calls, False)
    if completed.returncode != 0:
        if "sandbox-exec:" in completed.stderr:
            raise RuntimeError("Candidate sandbox creation failed")
        return dict.fromkeys(calls, False)
    try:
        values = json.loads(completed.stdout)
    except ValueError:
        return dict.fromkeys(calls, False)
    return {key: values.get(key) is True for key in calls} if isinstance(values, dict) else dict.fromkeys(calls, False)
