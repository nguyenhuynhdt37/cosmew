"""Read the authorized CLI catalogs. Never persist output beyond schema-approved status."""
from __future__ import annotations

import datetime
import json
import os
import pathlib
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODEL = "gpt-6-sol"


def cosmew_catalog():
    with tempfile.TemporaryDirectory(prefix="benchmark-catalog-") as temporary:
        base = pathlib.Path(temporary)
        state = base / "state"
        setup = subprocess.run(
            ["bun", "scripts/bench/prepare-cosmew-home.ts", "--to", str(state)],
            cwd=ROOT.parent, capture_output=True, text=True, timeout=12,
        )
        evidence = {"setup_exit": setup.returncode, "discovery_exit": None, "exact_model_observed": None,
                    "stale": None, "source": None}
        if setup.returncode:
            return evidence
        env = os.environ.copy()
        env["COSMEW_HOME"] = str(state)
        try:
            launch = subprocess.run(
                ["cosmew", "models", "list", "--account", "chatgpt-1", "--all", "--json"],
                cwd=base, env=env, capture_output=True, text=True, timeout=25,
            )
        except subprocess.TimeoutExpired:
            return evidence | {"timeout": True}
        evidence["discovery_exit"] = launch.returncode
        try:
            result = json.loads(launch.stdout)
        except ValueError:
            return evidence | {"metadata_parseable": False}
        if not isinstance(result, dict):
            return evidence | {"metadata_parseable": False}
        evidence["stale"] = result.get("stale") if isinstance(result.get("stale"), bool) else None
        if isinstance(result.get("models"), list):
            models = [entry for entry in result["models"] if entry.get("id") == MODEL]
            evidence["exact_model_observed"] = bool(models)
            if models and models[0].get("source") in ("provider", "manual"):
                evidence["source"] = models[0]["source"]
        return evidence


def opencode_catalog():
    try:
        proc = subprocess.run(["opencode", "models", "--standalone"], cwd="/tmp",
                              capture_output=True, text=True, timeout=20)
    except subprocess.TimeoutExpired:
        return {"timeout": True}
    return {
        "discovery_exit": proc.returncode,
        "exact_model_observed": f"openai/{MODEL}" in proc.stdout.splitlines(),
        "source": "CLI catalog; provider acceptance and effective routing unverified",
    }


def main():
    data = {
        "observed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "mode": "read-only CLI model discovery", "requested_model": MODEL,
        "cosmew": cosmew_catalog(), "opencode": opencode_catalog(),
    }
    (ROOT / "traces/catalog-discovery.json").write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    main()
