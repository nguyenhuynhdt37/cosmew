#!/usr/bin/env python3
"""Run a budget-free preflight. The wire listener rejects all requests and never forwards."""
from __future__ import annotations

import datetime
import fcntl
import hashlib
import json
import os
import pathlib
import pty
import re
import selectors
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import tomllib
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from adapters.cli import AGENTS, EFFORT, MODEL, executable, fresh_environment, model_command, prepare_route, tui_command
from collectors.process import elapsed_ms, sample_tree, stop_group

FIXED_PROMPT = "Respond exactly with BENCH_WIRE_PREFLIGHT without using tools."
ANSI = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)")
LANDMARKS = {
    "cosmew": rb"(?i)cosmew|choose a provider|sign in|no provider account",
    "opencode": rb"(?i)opencode|ask anything|connect a provider|getting started",
    "codex": rb"(?i)sign in|use an api key|welcome to codex|codex cli|login with",
}


def get_text(args):
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=8, check=True)
        return p.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def sha256(path):
    with open(path, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def code_revision():
    return get_text(["git", "-C", str(ROOT.parent), "rev-parse", "HEAD"])


def inventory():
    return {
        "observed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "hardware": get_text(["sysctl", "-n", "hw.model"]),
        "logical_cpus": int(get_text(["sysctl", "-n", "hw.ncpu"]) or 0),
        "memory_bytes": int(get_text(["sysctl", "-n", "hw.memsize"]) or 0),
        "os": get_text(["sw_vers", "-productVersion"]), "os_build": get_text(["sw_vers", "-buildVersion"]),
        "architecture": get_text(["uname", "-m"]), "repository_revision": code_revision(),
        "python": sys.version.split()[0], "bun": get_text(["bun", "--version"]),
        "harnesses": {agent: {"version": get_text([executable(agent), "--version"]),
                              "launcher_sha256": sha256(executable(agent))} for agent in AGENTS},
        "openai_api_key_available": bool(os.environ.get("OPENAI_API_KEY")),
        "budget_granted_usd": None,
    }


def local_catalog():
    path = pathlib.Path.home() / ".codex/config.toml"
    if not path.is_file():
        return {"status": "config_absent"}
    config = tomllib.loads(path.read_text())
    provider = config.get("model_provider", "openai")
    config_provider = config.get("model_providers", {}).get(provider, {})
    url = urllib.parse.urlsplit(config_provider.get("base_url", "https://api.openai.com/v1"))
    evidence = {
        "provider_id": provider, "configured_model": config.get("model"),
        "configured_reasoning_effort": config.get("model_reasoning_effort"),
        "endpoint_origin": f"{url.scheme}://{url.hostname}" if url.hostname else None,
        "wire_api": config_provider.get("wire_api"),
    }
    if url.scheme != "http" or url.hostname not in ("localhost", "127.0.0.1", "::1") or (
        url.username or url.password or url.query or url.fragment
    ):
        return evidence | {"status": "not_probed"}
    evidence["endpoint_origin"] += f":{url.port}" if url.port else ""
    request_url = urllib.parse.urlunsplit((url.scheme, url.netloc, url.path.rstrip("/") + "/models", "", ""))
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request_url, timeout=4) as response:
            data = json.loads(response.read(1_000_000))
            return evidence | {
                "status": response.status,
                "requested_model_present": any(item.get("id") == MODEL for item in data.get("data", [])),
            }
    except urllib.error.HTTPError as error:
        return evidence | {"status": error.code}
    except (OSError, ValueError) as error:
        return evidence | {"status": type(error).__name__}


def _tiktoken_encoding():
    try:
        import tiktoken
        return tiktoken.get_encoding("o200k_base")
    except Exception:
        return None


_ENCODER = _tiktoken_encoding()


def _count_tokens(text):
    if not text:
        return 0
    if _ENCODER is not None:
        return len(_ENCODER.encode(text, disallowed_special=()))
    return (len(text.encode("utf-8")) + 3) // 4


def _extract_overhead(data):
    instructions_obj = data.get("instructions")
    raw_tools = data.get("tools") or []
    input_items = data.get("input") if isinstance(data.get("input"), list) else []

    system_parts = []
    if isinstance(instructions_obj, str) and instructions_obj:
        system_parts.append(instructions_obj)
    extra_tool_items = []
    env_context_parts = []
    user_indices = [idx for idx, item in enumerate(input_items) if isinstance(item, dict) and item.get("role") == "user"]
    final_user_idx = user_indices[-1] if user_indices else -1

    for idx, item in enumerate(input_items):
        if not isinstance(item, dict):
            continue
        if item.get("type") == "additional_tools":
            extra_tool_items.append(item)
        elif item.get("role") in ("system", "developer"):
            system_parts.append(json.dumps(item, ensure_ascii=False))
        elif item.get("role") == "user" and idx != final_user_idx:
            env_context_parts.append(json.dumps(item, ensure_ascii=False))

    system_text = "\n".join(system_parts)
    env_text = "\n".join(env_context_parts)
    tools_payload = list(raw_tools) + extra_tool_items
    tools_text = json.dumps(tools_payload, ensure_ascii=False) if tools_payload else ""
    tool_count = len(raw_tools) + len(extra_tool_items)

    return {
        "has_tool_definitions": bool(tools_payload),
        "tool_entries_count": tool_count,
        "b09_system_prompt_bytes": len((system_text + ("\n" + env_text if env_text else "")).encode("utf-8")),
        "b09_system_only_bytes": len(system_text.encode("utf-8")),
        "b09_env_context_bytes": len(env_text.encode("utf-8")),
        "b09_system_prompt_tokens": _count_tokens(system_text) + _count_tokens(env_text),
        "b10_tool_schema_bytes": len(tools_text.encode("utf-8")) if tools_text else 0,
        "b10_tool_schema_tokens": _count_tokens(tools_text),
        "tokenizer": "o200k_base" if _ENCODER is not None else "utf8_div4_fallback",
    }


class RejectHandler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def _write(self, status, payload):
        plaintext = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(plaintext)))
        self.end_headers()
        self.wfile.write(plaintext)

    def _write_verify_ok(self, streaming):
        resp_obj = {
            "id": "preflight-verify-1", "object": "response", "model": MODEL, "status": "completed",
            "output": [{"id": "m1", "type": "message", "role": "assistant", "status": "completed",
                        "content": [{"type": "output_text", "text": "ok", "annotations": []}]}],
            "usage": {"input_tokens": 5, "output_tokens": 1, "total_tokens": 6},
        }
        if not streaming:
            self._write(200, resp_obj)
            return
        events = [
            ("response.created", {"type": "response.created", "response": {"id": "preflight-verify-1", "object": "response", "model": MODEL, "status": "in_progress"}}),
            ("response.output_item.added", {"type": "response.output_item.added", "output_index": 0, "item": {"id": "m1", "type": "message", "role": "assistant", "status": "in_progress", "content": []}}),
            ("response.content_part.added", {"type": "response.content_part.added", "item_id": "m1", "output_index": 0, "content_index": 0, "part": {"type": "output_text", "text": "", "annotations": []}}),
            ("response.output_text.delta", {"type": "response.output_text.delta", "item_id": "m1", "output_index": 0, "content_index": 0, "delta": "ok"}),
            ("response.output_text.done", {"type": "response.output_text.done", "item_id": "m1", "output_index": 0, "content_index": 0, "text": "ok"}),
            ("response.output_item.done", {"type": "response.output_item.done", "output_index": 0, "item": resp_obj["output"][0]}),
            ("response.completed", {"type": "response.completed", "response": resp_obj}),
        ]
        body = "".join(f"event: {name}\ndata: {json.dumps(payload)}\n\n" for name, payload in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path in ("/v1/models", "/v1/models/" + MODEL):
            model_obj = {"id": MODEL, "object": "model", "owned_by": "local-preflight"}
            payload = {"object": "list", "data": [model_obj]} if self.path == "/v1/models" else model_obj
            self._write(200, payload)
        else:
            self._write(404, {"error": {"message": "Preflight route is unavailable"}})

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(length)) if 0 < length <= 16 * 1024 * 1024 else {}
            reasoning = data.get("reasoning") or {}
            overhead = _extract_overhead(data)
            is_verify_probe = (
                self.server.allow_cosmew_verify
                and not overhead["has_tool_definitions"]
                and (data.get("max_output_tokens") or 999) <= 64
                and overhead["b09_system_prompt_bytes"] == 0
            )
            self.server.observed.append({
                "path": urllib.parse.urlsplit(self.path).path, "model": data.get("model"),
                "effort": reasoning.get("effort") if isinstance(reasoning, dict) else None,
                "service_tier": data.get("service_tier") or "omitted", "streaming": data.get("stream") is True,
                "is_verify_probe": is_verify_probe,
                **overhead,
            })
            if is_verify_probe:
                self._write_verify_ok(data.get("stream") is True)
                return
        except (ValueError, AttributeError):
            self.server.observed.append({"parse_error": True})
        self._write(400, {"error": {"type": "invalid_request_error", "message": "Deliberate wire preflight rejection"}})


def fixture(root):
    workspace = root / "workspace"
    workspace.mkdir()
    subprocess.run(["git", "init", "-q", str(workspace)], check=True)
    return workspace


def wire(agent):
    with tempfile.TemporaryDirectory(prefix="harness-wire-") as directory:
        root = pathlib.Path(directory)
        workspace = fixture(root)
        env = fresh_environment(root, workspace)
        env["BENCH_WIRE_KEY"] = "bench-preflight-placeholder"
        server = ThreadingHTTPServer(("127.0.0.1", 0), RejectHandler)
        server.observed = []
        server.allow_cosmew_verify = (agent == "cosmew")
        endpoint = f"http://127.0.0.1:{server.server_port}/v1"
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            prepare_route(agent, root, env, endpoint)
            account_setup = None
            if agent == "cosmew":
                cmd = [executable(agent), "auth", "login", "--provider", "openai", "--method", "env",
                       "--env", "BENCH_WIRE_KEY", "--model", MODEL]
                login = subprocess.run(cmd, cwd=workspace, env=env, input="", capture_output=True, text=True, timeout=14)
                account_setup = login.returncode
            cmd = model_command(agent, workspace, FIXED_PROMPT, account="openai")
            process = subprocess.Popen(cmd, cwd=workspace, env=env, stdin=subprocess.DEVNULL,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            try:
                exit_code = process.wait(timeout=22)
            except subprocess.TimeoutExpired:
                exit_code = stop_group(process)
            finally:
                stop_group(process)
            requests = server.observed.copy()
            main_requests = [r for r in requests if not r.get("is_verify_probe")]
            return {
                "harness": agent, "run_id": str(uuid.uuid4()), "requested_model": MODEL,
                "requested_effort": EFFORT, "requested_service_tier": "priority",
                "endpoint": "loopback reject-only Responses listener",
                "auth_setup_exit_code": account_setup, "exit_code": exit_code, "observations": requests,
                "main_turn_request": main_requests[0] if main_requests else None,
                "outbound_model_and_effort_observed": bool(main_requests) and all(
                    request.get("path") == "/v1/responses" and request.get("model") == MODEL
                    and request.get("effort") == EFFORT and request.get("service_tier") == "priority"
                    for request in main_requests
                ),
                "live_provider_verified": False,
            }
        finally:
            server.shutdown()
            worker.join()
            server.server_close()


def tui(agent, repeat, batch_id):
    with tempfile.TemporaryDirectory(prefix="harness-tui-") as directory:
        root = pathlib.Path(directory)
        workspace = fixture(root)
        env = fresh_environment(root, workspace)
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
        samples = []
        visible_ms = None
        emitted_bytes = 0
        resized_at = exit_input_at = None
        text = b""
        status = None
        start = time.monotonic_ns()
        def attach_terminal():
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        process = subprocess.Popen(tui_command(agent, workspace), cwd=workspace, env=env,
                                   stdin=slave, stdout=slave, stderr=slave, start_new_session=True,
                                   preexec_fn=attach_terminal)
        os.close(slave)
        os.set_blocking(master, False)
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(master, selectors.EVENT_READ)
                next_sample_ms = 0
                while elapsed_ms(start) < 8500:
                    for _, _ in selector.select(timeout=0.02):
                        try:
                            fresh = os.read(master, 65536)
                        except (BlockingIOError, OSError):
                            fresh = b""
                        emitted_bytes += len(fresh)
                        if b"\x1b[6n" in fresh:
                            os.write(master, b"\x1b[1;1R")
                        if b"\x1b[?u" in fresh:
                            os.write(master, b"\x1b[?0u")
                        text = (text + fresh)[-131072:]
                        if visible_ms is None and re.search(LANDMARKS[agent], ANSI.sub(b"", text)):
                            visible_ms = elapsed_ms(start)
                    now_ms = elapsed_ms(start)
                    if now_ms >= next_sample_ms and process.poll() is None:
                        samples.append(sample_tree(process.pid, now_ms))
                        next_sample_ms += 200
                    status = process.poll()
                    if status is not None:
                        break
                    if visible_ms is not None and resized_at is None and now_ms - visible_ms >= 1000:
                        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 100, 0, 0))
                        try:
                            os.killpg(process.pid, signal.SIGWINCH)
                        except ProcessLookupError:
                            break
                        resized_at = now_ms
                    if resized_at is not None and exit_input_at is None and now_ms - resized_at >= 750:
                        os.write(master, b"\x03")
                        exit_input_at = now_ms
                    if exit_input_at is not None and now_ms - exit_input_at > 1000:
                        break
        finally:
            os.close(master)
            eventual_code = stop_group(process)
        return {
            "run_id": str(uuid.uuid4()), "batch_id": batch_id, "harness": agent, "repeat": repeat,
            "phase": "pty_fresh_unauthenticated",
            "elapsed_ms": round(elapsed_ms(start), 3), "pty_landmark_ms": visible_ms,
            "resize_input_ms": resized_at, "interrupt_input_ms": exit_input_at,
            "exited_before_cleanup": status is not None, "exit_code": eventual_code, "pty_bytes": emitted_bytes,
            "process_samples": samples, "model_requests": None, "provider_verified": False,
        }


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def cli_startup_bench(repeats=10):
    results = {}
    for agent in AGENTS:
        cli = executable(agent)
        for flag in ("--version", "--help"):
            times = []
            for _ in range(repeats):
                t0 = time.monotonic_ns()
                subprocess.run([cli, flag], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
                times.append(elapsed_ms(t0))
            times.sort()
            results.setdefault(agent, {})[flag] = {
                "n": repeats,
                "median_ms": round(times[repeats // 2], 2),
                "mean_ms": round(sum(times) / repeats, 2),
                "min_ms": round(times[0], 2),
                "max_ms": round(times[-1], 2),
            }
    return results


def main():
    raw = ROOT / "raw-results"
    raw.mkdir(exist_ok=True)
    write_json(raw / "environment.json", inventory())
    write_json(raw / "cli-startup.json", cli_startup_bench(10))
    evidence = {
        "requested_model": MODEL, "requested_effort": EFFORT, "requested_service_tier": "priority",
        "existing_codex_route": local_catalog(), "live_provider_verified": False,
        "live_generation_attempts": 0,
        "constraints": ["Preflight loopback không gọi upstream trả phí."],
        "wire_probes": [],
    }
    overhead_summary = []
    for agent in AGENTS:
        result = wire(agent)
        evidence["wire_probes"].append(result)
        main_req = result.get("main_turn_request") or {}
        overhead_summary.append({
            "harness": agent,
            "outbound_exact": result["outbound_model_and_effort_observed"],
            "tool_entries_count": main_req.get("tool_entries_count"),
            "b09_system_prompt_bytes": main_req.get("b09_system_prompt_bytes"),
            "b09_system_prompt_tokens": main_req.get("b09_system_prompt_tokens"),
            "b10_tool_schema_bytes": main_req.get("b10_tool_schema_bytes"),
            "b10_tool_schema_tokens": main_req.get("b10_tool_schema_tokens"),
            "total_overhead_tokens": (
                (main_req.get("b09_system_prompt_tokens") or 0) + (main_req.get("b10_tool_schema_tokens") or 0)
                if main_req else None
            ),
            "tokenizer": main_req.get("tokenizer"),
        })
        print(agent, "wire exact:", result["outbound_model_and_effort_observed"], "B09+B10:", overhead_summary[-1]["total_overhead_tokens"], "exit:", result["exit_code"], flush=True)
        write_json(raw / "model-verification.json", evidence)
        write_json(raw / "wire-overhead.json", overhead_summary)
    with (raw / "raw-runs.jsonl").open("a") as stream:
        batch_id = str(uuid.uuid4())
        for repeat in range(1, 6):
            for agent in AGENTS[(repeat - 1) % 3:] + AGENTS[:(repeat - 1) % 3]:
                run = tui(agent, repeat, batch_id)
                stream.write(json.dumps(run, ensure_ascii=False) + "\n")
                stream.flush()
                print(agent, repeat, "PTY landmark ms:", run["pty_landmark_ms"], flush=True)


if __name__ == "__main__":
    main()
