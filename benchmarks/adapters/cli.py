"""Launch only installed native CLI entry points with fresh per-run state."""
from __future__ import annotations

import json
import os
import pathlib
import shutil

MODEL = "gpt-6-sol"
EFFORT = "medium"
AGENTS = ("cosmew", "opencode", "codex")


def executable(agent):
    path = shutil.which(agent)
    if not path:
        raise FileNotFoundError(agent)
    return path


def fresh_environment(root, workspace):
    state = root / "state"
    scratch = root / "tmp"
    state.mkdir(mode=0o700)
    scratch.mkdir(mode=0o700)
    (state / ".codex").mkdir(mode=0o700)
    env = {
        "PATH": os.environ["PATH"], "HOME": str(state), "USER": "benchmark",
        "TMPDIR": str(scratch), "PWD": str(workspace), "TERM": "xterm-256color",
        "LANG": "en_US.UTF-8", "COLUMNS": "120", "LINES": "40",
        "CODEX_HOME": str(state / ".codex"), "COSMEW_HOME": str(state / ".cosmew"),
        "COSMEW_STANDALONE": "1", "OPENCODE_DISABLE_AUTOUPDATE": "1",
        "XDG_CONFIG_HOME": str(state / ".config"), "XDG_DATA_HOME": str(state / ".local/share"),
        "XDG_STATE_HOME": str(state / ".local/state"), "XDG_CACHE_HOME": str(state / ".cache"),
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0",
    }
    return env


def prepare_route(agent, root, env, endpoint):
    """Configure Responses through an explicitly named provider and an env-only credential."""
    if agent == "cosmew":
        state = pathlib.Path(env["COSMEW_HOME"])
        state.mkdir(mode=0o700, exist_ok=True)
        (state / "config.toml").write_text(
            "[model_providers.openai]\n"
            "name = \"OpenAI Benchmark\"\n"
            f"base_url = {json.dumps(endpoint)}\nwire_api = \"responses\"\n"
            f"catalog = \"manual\"\nmodels = [\"{MODEL}\"]\n"
            "env_key = \"BENCH_WIRE_KEY\"\n"
        )
        return
    if agent == "opencode":
        config = root / "opencode.json"
        config.write_text(json.dumps({
            "autoupdate": False,
            "small_model": f"openai/{MODEL}#{EFFORT}",
            "agent": {
                "title": {"disable": True},
                "summary": {"disable": True},
            },
            "provider": {"openai": {
                "npm": "@ai-sdk/openai", "options": {"baseURL": endpoint},
                "models": {MODEL: {
                    "id": MODEL, "name": "GPT-6-Sol", "reasoning": True, "tool_call": True,
                    "limit": {"context": 272000, "input": 272000, "output": 128000},
                    "options": {"serviceTier": "priority"},
                    "variants": {
                        EFFORT: {"reasoningEffort": EFFORT, "serviceTier": "priority"},
                        "fast": {"reasoningEffort": EFFORT, "serviceTier": "priority"},
                    },
                }},
            }},
        }))
        env["OPENCODE_CONFIG"] = str(config)
        env["OPENCODE_DISABLE_MODELS_FETCH"] = "1"
        env["OPENAI_API_KEY"] = env["BENCH_WIRE_KEY"]
        return
    state = pathlib.Path(env["CODEX_HOME"])
    state.mkdir(mode=0o700, exist_ok=True)
    (state / "config.toml").write_text(
        "model_provider = \"benchmark\"\nweb_search = \"disabled\"\nmcp_servers = {}\n"
        "[model_providers.benchmark]\nname = \"Benchmark Responses\"\n"
        f"base_url = {json.dumps(endpoint)}\nwire_api = \"responses\"\n"
        "env_key = \"BENCH_WIRE_KEY\"\nsupports_websockets = false\n"
        "request_max_retries = 0\nstream_max_retries = 0\n"
    )


def model_command(agent, workspace, prompt, account=None):
    cli = executable(agent)
    if agent == "cosmew":
        return [cli, "exec", "--cd", str(workspace), "--json", "--account", account or "openai",
                "--model", MODEL, "--effort", EFFORT, "--fast", "--permission-mode", "acceptEdits",
                "--allowedTools", "Bash(python3 -m unittest:*)", "--allowedTools", "Bash(git status:*)",
                "--allowedTools", "Bash(git diff:*)", "--", prompt]
    if agent == "opencode":
        return [cli, "run", "--standalone", "--format", "json", "--auto", "--thinking",
                "--model", f"openai/{MODEL}#{EFFORT}", "--", prompt]
    return [cli, "--ask-for-approval", "never", "exec", "--sandbox", "workspace-write",
            "--disable", "daemon_auto_start", "--disable", "multi_agent",
            "--ephemeral", "--json", "--cd", str(workspace), "--model", MODEL,
            "-c", f'model_reasoning_effort="{EFFORT}"', "-c", 'service_tier="priority"',
            "-c", "mcp_servers={}", "--", prompt]


def tui_command(agent, workspace):
    cli = executable(agent)
    if agent == "cosmew":
        return [cli, "tui", "--standalone"]
    if agent == "opencode":
        return [cli, "--standalone", str(workspace)]
    return [cli, "--cd", str(workspace), "--disable", "daemon_auto_start",
            "--sandbox", "read-only", "--ask-for-approval", "never"]
