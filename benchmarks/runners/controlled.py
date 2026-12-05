#!/usr/bin/env python3
"""Sequential controller. Billable execution requires a frozen budget and isolated host."""
from __future__ import annotations

import argparse
import decimal
import hashlib
import json
import os
import pathlib
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import uuid

from fixtures import ROOT, create_workspace, grade
from adapters.cli import AGENTS, MODEL, fresh_environment, model_command, prepare_route
from collectors.process import elapsed_ms, stop_group
from collectors.provider import Budget, Relay
from collectors.usage import aggregate_usage
from oracles.workspace import snapshot
from scenarios.pilot import SCENARIOS


def schedule(cases, repeats):
    for repeat in range(repeats):
        order = cases[repeat % len(cases):] + cases[:repeat % len(cases)]
        for index, case_id in enumerate(order):
            offset = (repeat + index) % len(AGENTS)
            for name in AGENTS[offset:] + AGENTS[:offset]:
                yield name, case_id, repeat + 1


def last_assistant_text(agent, data):
    answer = ""
    message = None
    checkpoint = ""
    round_had_tools = False
    for line in data.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        kind = event.get("type")
        if agent == "codex" and kind == "item.completed":
            item = event.get("item")
            if isinstance(item, dict) and item.get("type") == "agent_message" and isinstance(item.get("text"), str):
                answer = item["text"]
        elif agent == "opencode" and kind == "text":
            part = event.get("part")
            if isinstance(part, dict) and isinstance(part.get("text"), str):
                if message != part.get("messageID"):
                    answer = ""
                message = part.get("messageID")
                answer += part["text"]
        elif agent == "cosmew":
            if kind == "started":
                if round_had_tools:
                    answer = ""
                checkpoint = answer
                round_had_tools = False
            elif kind in ("toolResult", "toolCallComplete"):
                round_had_tools = True
            elif kind == "responseDiscarded":
                answer = checkpoint
            elif kind == "textDelta" and event.get("source") is None and isinstance(event.get("text"), str):
                answer += event["text"]
        answer = answer[-65536:]
    return answer


def run(agent, case, repeat, budget, credential):
    with tempfile.TemporaryDirectory(prefix="bench-controlled-") as temp:
        root = pathlib.Path(temp)
        workspace = root / "workspace"
        commit = create_workspace(workspace, case)
        before = snapshot(workspace)
        env = fresh_environment(root, workspace)
        env["BENCH_WIRE_KEY"] = secrets.token_urlsafe(32)
        relay = Relay(credential, env["BENCH_WIRE_KEY"], budget)
        worker = threading.Thread(target=relay.serve_forever, daemon=True)
        worker.start()
        timeout = False
        start_ns = time.monotonic_ns()
        data = b""
        setup = None
        try:
            prepare_route(agent, root, env, f"http://127.0.0.1:{relay.server_port}/v1")
            if agent == "cosmew":
                setup = subprocess.run(
                    ["cosmew", "auth", "login", "--provider", "benchmark", "--method", "env",
                     "--env", "BENCH_WIRE_KEY", "--model", MODEL], cwd=workspace, env=env,
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    timeout=20,
                ).returncode
            command = model_command(agent, workspace, case["prompt"])
            process = subprocess.Popen(command, cwd=workspace, env=env, stdin=subprocess.DEVNULL,
                                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
            try:
                data, _ = process.communicate(timeout=case["timeout_seconds"])
            except subprocess.TimeoutExpired:
                timeout = True
                stop_group(process)
                data, _ = process.communicate(timeout=2)
            finally:
                code = stop_group(process)
        except subprocess.TimeoutExpired:
            code = None
            timeout = True
        finally:
            relay.shutdown()
            worker.join()
            relay.server_close()
        delivered = [event for event in relay.receipts if event["forwarded"]]
        matching = bool(delivered) and all(
            event["forwarded"] and event.get("is_requested_model") and event.get("is_requested_effort")
            for event in relay.receipts
        ) and all(
            event.get("response_model") not in (None, "unexpected_model") and event.get("usage") is not None
            for event in delivered
        )
        final = last_assistant_text(agent, data.decode("utf-8", errors="replace"))
        verdict = grade(case, workspace, before, final) if delivered else None
        return {
            "run_id": str(uuid.uuid4()), "harness": agent, "scenario": case["id"], "repeat": repeat,
            "phase": "live_pilot", "model": MODEL, "provider": "OpenAI Responses", "initial_commit": commit,
            "prompt_sha256": hashlib.sha256(case["prompt"].encode()).hexdigest(), "auth_setup_exit_code": setup,
            "deadline_exceeded": timeout, "exit_code": code, "elapsed_ms": elapsed_ms(start_ns),
            "live_provider_verified": matching, "status": "PARTIAL" if matching else "INVALID",
            "usage": aggregate_usage(relay.receipts),
            "receipts": [{key: val for key, val in e.items() if not key.endswith("_ns")} | {
                "start_ms": (e["start_ns"] - start_ns) / 1e6,
                "end_ms": (e["end_ns"] - start_ns) / 1e6,
                "first_text_ms": (e["first_text_ns"] - start_ns) / 1e6 if e["first_text_ns"] else None,
            } for e in relay.receipts],
            "grade": verdict,
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--list", action="store_true", help="list a test schedule without calling a provider")
    parser.add_argument("--tasks", nargs="+", choices=SCENARIOS, default=list(SCENARIOS))
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--authorization", type=pathlib.Path, help="frozen study budget and isolated host record")
    options = parser.parse_args()
    if options.repeats < 1 or len(set(options.tasks)) != len(options.tasks):
        parser.error("Use a positive repeat count and distinct tasks")
    plan = list(schedule(options.tasks, options.repeats))
    if options.list:
        for agent, case, repeat in plan:
            print(repeat, case, agent)
        return
    credential = os.environ.get("OPENAI_API_KEY")
    if not options.authorization or not credential:
        parser.exit(3, "Live run blocked: common endpoint credential and frozen budget/host record are unavailable.\n")
    auth = json.loads(options.authorization.read_text())
    if not (auth.get("isolated_host") is True and auth.get("maximum_charge_evidence")):
        parser.exit(3, "Live run blocked: isolated host or maximum provider charge evidence is missing.\n")
    verification = json.loads((ROOT / "raw-results/model-verification.json").read_text())
    observed = {row["harness"] for row in verification["wire_probes"] if row["outbound_model_and_effort_observed"]}
    if observed != set(AGENTS):
        parser.exit(3, "Live run blocked: not all native request paths preserve the specified model and effort.\n")
    budget = Budget(decimal.Decimal(str(auth["approved_usd"])), decimal.Decimal(str(auth["maximum_request_usd"])))
    output = ROOT / "raw-results/live-runs.jsonl"
    with output.open("a") as stream:
        # Retain each failure in the first matched block before stopping and never
        # rank a block whose three routes have not been verified.
        for offset in range(0, len(plan), len(AGENTS)):
            runs = []
            for agent, case, repeat in plan[offset:offset + len(AGENTS)]:
                row = run(agent, SCENARIOS[case], repeat, budget, credential)
                runs.append(row)
                stream.write(json.dumps(row, ensure_ascii=False) + "\n")
                stream.flush()
            if not all(row["live_provider_verified"] for row in runs):
                parser.exit(3, "Live pilot stopped: the paired block could not verify every model route.\n")


if __name__ == "__main__":
    main()
