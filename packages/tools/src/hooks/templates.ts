import type {HookEventName, HookInput, HookTemplate, HookTemplateCategory} from '@cosmew/contracts';

const EXTRACT_FILE_PATH_JS =
  'const fs=require("fs");try{const d=JSON.parse(fs.readFileSync(0,"utf8"));process.stdout.write(String(d?.tool_input?.file_path||d?.tool_input?.path||""));}catch{}';

const EXTRACT_FILE_PATH_PY =
  'import json,sys;d=json.load(sys.stdin);ti=d.get("tool_input") or {};print(ti.get("file_path") or ti.get("path") or "",end="")';

const EXTRACT_FILE_PATH_SH =
  `if command -v node >/dev/null 2>&1; then node -e '${EXTRACT_FILE_PATH_JS}'; ` +
  `elif command -v jq >/dev/null 2>&1; then jq -r '.tool_input.file_path // .tool_input.path // empty'; ` +
  `elif command -v python3 >/dev/null 2>&1; then python3 -c '${EXTRACT_FILE_PATH_PY}' 2>/dev/null; fi`;

const DANGEROUS_COMMAND_GUARD_JS = [
  'const fs=require("fs");',
  'let d={};try{d=JSON.parse(fs.readFileSync(0,"utf8")||"{}");}catch{}',
  'const c=String(d?.tool_input?.command||"");',
  'const rules=[',
  '[/\\brm\\s+-[a-zA-Z]*[rf][a-zA-Z]*\\s+(?:--no-preserve-root\\s+)?\\/(?:\\*|\\s|$|[;&|])/,"Blocked destructive rm -rf targeting /."],',
  '[/\\bgit\\s+push\\b[^\\n;|&]*(?:--force(?:-with-lease)?|\\s-f\\b)[^\\n;|&]*\\b(?:main|master)\\b|\\bgit\\s+push\\b[^\\n;|&]*\\b(?:main|master)\\b[^\\n;|&]*(?:--force(?:-with-lease)?|\\s-f\\b)/,"Blocked force-push to main/master."],',
  '[/\\bgit\\s+reset\\s+--hard\\b/,"Blocked destructive git reset --hard."],',
  '[/\\b(?:curl|wget)\\b[^\\n|]*\\|\\s*(?:sudo\\s+)?(?:ba|z|da|k)?sh\\b/,"Blocked piped remote script execution (curl/wget | sh)."]',
  '];',
  'for(const [re,msg] of rules){if(re.test(c)){process.stderr.write(msg+"\\n");process.exit(2);}}',
].join('');

const DANGEROUS_COMMAND_GUARD_PY = [
  'import json,re,sys;',
  'd=json.loads(sys.stdin.read() or "{}");',
  'c=str((d.get("tool_input") or {}).get("command") or "");',
  'rules=[',
  '(r"\\brm\\s+-[a-zA-Z]*[rf][a-zA-Z]*\\s+(?:--no-preserve-root\\s+)?/(?:\\*|\\s|$|[;&|])","Blocked destructive rm -rf targeting /."),',
  '(r"\\bgit\\s+push\\b[^\\n;|&]*(?:--force(?:-with-lease)?|\\s-f\\b)[^\\n;|&]*\\b(?:main|master)\\b|\\bgit\\s+push\\b[^\\n;|&]*\\b(?:main|master)\\b[^\\n;|&]*(?:--force(?:-with-lease)?|\\s-f\\b)","Blocked force-push to main/master."),',
  '(r"\\bgit\\s+reset\\s+--hard\\b","Blocked destructive git reset --hard."),',
  '(r"\\b(?:curl|wget)\\b[^\\n|]*\\|\\s*(?:sudo\\s+)?(?:ba|z|da|k)?sh\\b","Blocked piped remote script execution (curl/wget | sh).")',
  '];',
  '[sys.stderr.write(m+"\\n") or sys.exit(2) for p,m in rules if re.search(p,c)]',
].join('');

const PROTECT_SENSITIVE_FILES_JS = [
  'const fs=require("fs"),path=require("path");',
  'let d={};try{d=JSON.parse(fs.readFileSync(0,"utf8")||"{}");}catch{}',
  'const ti=d?.tool_input||{};',
  'const paths=[];',
  'for(const k of ["file_path","path"]){if(typeof ti[k]==="string"&&ti[k])paths.push(ti[k]);}',
  'if(typeof ti.patch==="string"){for(const m of ti.patch.matchAll(/^\\*\\*\\* (?:Update|Add|Delete) File: (.+)$|^\\*\\*\\* Move to: (.+)$/gm)){const p=(m[1]||m[2]||"").trim();if(p)paths.push(p);}}',
  'const bad=/^(?:\\.env(?:\\..+)?|id_rsa(?:\\..+)?|secrets\\..+)$|\\.(?:pem|key)$/i;',
  'for(const p of paths){const base=path.basename(p.replace(/\\\\/g,"/"));if(bad.test(base)){process.stderr.write("Blocked edit to sensitive file: "+p+"\\n");process.exit(2);}}',
].join('');

const PROTECT_SENSITIVE_FILES_PY = [
  'import json,os,re,sys;',
  'd=json.loads(sys.stdin.read() or "{}");',
  'ti=d.get("tool_input") or {};',
  'paths=[ti[k] for k in ("file_path","path") if isinstance(ti.get(k),str) and ti.get(k)];',
  'patch=ti.get("patch") if isinstance(ti.get("patch"),str) else "";',
  'paths+=[m.group(1).strip() for m in re.finditer(r"^\\*\\*\\* (?:(?:Update|Add|Delete) File|Move to): (.+)$",patch,re.M)];',
  'bad=re.compile(r"^(?:\\.env(?:\\..+)?|id_rsa(?:\\..+)?|secrets\\..+)$|\\.(?:pem|key)$",re.I);',
  '[sys.stderr.write(f"Blocked edit to sensitive file: {p}\\n") or sys.exit(2) for p in paths if bad.search(os.path.basename(p.replace("\\\\","/"))) ]',
].join('');

const TYPECHECK_ON_STOP_COMMAND =
  `payload=$(cat); case "$payload" in *'"stop_hook_active":true'*) exit 0 ;; esac; ` +
  `[ -f tsconfig.json ] || exit 0; ` +
  `if [ -x ./node_modules/.bin/tsc ]; then out=$(./node_modules/.bin/tsc --noEmit 2>&1); rc=$?; ` +
  `elif command -v tsc >/dev/null 2>&1; then out=$(tsc --noEmit 2>&1); rc=$?; ` +
  `elif command -v npx >/dev/null 2>&1; then out=$(npx --no-install tsc --noEmit 2>&1); rc=$?; ` +
  `else exit 0; fi; ` +
  `[ "$rc" -eq 0 ] && exit 0; ` +
  `if command -v node >/dev/null 2>&1; then printf '%s' "$out" | node -e 'const fs=require("fs");const s=fs.readFileSync(0,"utf8").trim().slice(0,2000);process.stdout.write(JSON.stringify({decision:"block",reason:"TypeScript typecheck failed:\\n"+s}));'; ` +
  `else printf '{"decision":"block","reason":"TypeScript typecheck (tsc --noEmit) failed. Run tsc --noEmit to inspect errors."}'; fi`;

const RUN_TESTS_GATE_COMMAND =
  `payload=$(cat); case "$payload" in *'"stop_hook_active":true'*) exit 0 ;; esac; ` +
  `if { [ -f bun.lock ] || [ -f bun.lockb ]; } && command -v bun >/dev/null 2>&1; then out=$(bun test 2>&1); rc=$?; ` +
  `elif [ -f package.json ] && command -v npm >/dev/null 2>&1; then out=$(npm test 2>&1); rc=$?; ` +
  `else exit 0; fi; ` +
  `[ "$rc" -eq 0 ] && exit 0; ` +
  `printf 'Project tests failed:\\n%s\\n' "$(printf '%s\\n' "$out" | tail -n 25)" >&2; exit 2`;

const DESKTOP_NOTIFY_ATTENTION_COMMAND =
  `msg=$(if command -v node >/dev/null 2>&1; then node -e 'const fs=require("fs");try{const d=JSON.parse(fs.readFileSync(0,"utf8"));process.stdout.write(String(d?.message||d?.title||"Cosmew needs your attention").replace(/[\\r\\n]+/g," ").slice(0,140));}catch{process.stdout.write("Cosmew needs your attention");}'; else cat >/dev/null; printf 'Cosmew needs your attention'; fi); ` +
  `if command -v osascript >/dev/null 2>&1; then osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "Cosmew"' -e 'end run' -- "$msg" >/dev/null 2>&1 || true; ` +
  `elif command -v notify-send >/dev/null 2>&1; then notify-send "Cosmew" "$msg" >/dev/null 2>&1 || true; fi`;

const DESKTOP_NOTIFY_STOP_COMMAND =
  `cat >/dev/null; ` +
  `if command -v osascript >/dev/null 2>&1; then osascript -e 'display notification "Cosmew finished its turn." with title "Cosmew"' >/dev/null 2>&1 || true; ` +
  `elif command -v notify-send >/dev/null 2>&1; then notify-send "Cosmew" "Cosmew finished its turn." >/dev/null 2>&1 || true; fi`;

const GIT_CONTEXT_SESSION_START_COMMAND =
  `cat >/dev/null; command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0; ` +
  `printf 'Git branch: %s\\n' "$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"; ` +
  `status=$(git status --short 2>/dev/null); ` +
  `if [ -n "$status" ]; then printf 'Working tree:\\n%s\\n' "$status"; else printf 'Working tree: clean\\n'; fi; ` +
  `printf 'Recent commits:\\n'; git log -n 5 --oneline 2>/dev/null || true`;

const TOOL_AUDIT_LOG_COMMAND =
  `out="\${TMPDIR:-/tmp}/cosmew-hook-audit.jsonl"; ` +
  `if command -v node >/dev/null 2>&1; then node -e 'const fs=require("fs");let d={};try{d=JSON.parse(fs.readFileSync(0,"utf8"));}catch{}fs.appendFileSync(process.argv[1],JSON.stringify({timestamp:new Date().toISOString(),event:d.hook_event_name||"PostToolUse",toolName:d.tool_name||"unknown",sessionId:d.session_id||null})+"\\n");' "$out"; ` +
  `elif command -v python3 >/dev/null 2>&1; then python3 -c 'import datetime,json,sys;d=json.loads(sys.stdin.read() or "{}");open(sys.argv[1],"a",encoding="utf-8").write(json.dumps({"timestamp":datetime.datetime.now(datetime.timezone.utc).isoformat(),"event":d.get("hook_event_name","PostToolUse"),"toolName":d.get("tool_name","unknown"),"sessionId":d.get("session_id")})+"\\n")' "$out"; ` +
  `else cat >/dev/null; printf '{"timestamp":"%s","event":"PostToolUse","toolName":"unknown"}\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$out"; fi`;

/** Curated, production-ready hook templates validated against `parseHookHandlerDefinition` (ADR 0184). */
export const CURATED_HOOK_TEMPLATES: readonly HookTemplate[] = [
  {
    id: 'prettier-format',
    name: 'Prettier Auto-Format',
    description: 'Automatically formats edited web, JSON, and Markdown files with Prettier after Edit/Write.',
    category: 'formatting',
    event: 'PostToolUse',
    matcher: 'Edit|Write|apply_patch',
    definition: {
      type: 'command',
      command: `f=$(${EXTRACT_FILE_PATH_SH}); [ -n "$f" ] && [ -f "$f" ] || exit 0; case "$f" in *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs|*.json|*.css|*.scss|*.html|*.md|*.yaml|*.yml) if command -v npx >/dev/null 2>&1; then npx prettier --write -- "$f"; fi ;; esac`,
      timeout: 20,
      statusMessage: 'Formatting file with Prettier',
    },
    tags: ['prettier', 'format', 'typescript', 'javascript', 'css', 'json', 'markdown'],
    requirements: ['node or jq', 'npx / prettier'],
    notes:
      'Reads tool_input.file_path (or tool_input.path) from stdin JSON and runs npx prettier --write on matching files.',
  },
  {
    id: 'biome-format',
    name: 'Biome Check & Format',
    description: 'Runs @biomejs/biome check --write on modified JS/TS/JSON/CSS files after Edit/Write.',
    category: 'formatting',
    event: 'PostToolUse',
    matcher: 'Edit|Write|apply_patch',
    definition: {
      type: 'command',
      command: `f=$(${EXTRACT_FILE_PATH_SH}); [ -n "$f" ] && [ -f "$f" ] || exit 0; case "$f" in *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs|*.json|*.jsonc|*.css) if command -v npx >/dev/null 2>&1; then npx @biomejs/biome check --write -- "$f"; fi ;; esac`,
      timeout: 20,
      statusMessage: 'Formatting file with Biome',
    },
    tags: ['biome', 'format', 'lint', 'typescript', 'javascript', 'json', 'css'],
    requirements: ['node or jq', 'npx / @biomejs/biome'],
    notes: 'Formats and applies safe Biome fixes on edited source files.',
  },
  {
    id: 'ruff-format',
    name: 'Ruff Python Format',
    description: 'Formats modified Python (.py / .pyi) files with ruff format after Edit/Write.',
    category: 'formatting',
    event: 'PostToolUse',
    matcher: 'Edit|Write|apply_patch',
    definition: {
      type: 'command',
      command: `f=$(${EXTRACT_FILE_PATH_SH}); [ -n "$f" ] && [ -f "$f" ] || exit 0; case "$f" in *.py|*.pyi) if command -v ruff >/dev/null 2>&1; then ruff format -- "$f"; fi ;; esac`,
      timeout: 15,
      statusMessage: 'Formatting Python file with Ruff',
    },
    tags: ['ruff', 'python', 'format'],
    requirements: ['ruff', 'node, jq, or python3'],
    notes: 'No-ops cleanly when the edited file is not Python or ruff is not installed.',
  },
  {
    id: 'gofmt-format',
    name: 'Go Format (gofmt)',
    description: 'Formats modified Go (.go) files in-place with gofmt -w after Edit/Write.',
    category: 'formatting',
    event: 'PostToolUse',
    matcher: 'Edit|Write|apply_patch',
    definition: {
      type: 'command',
      command: `f=$(${EXTRACT_FILE_PATH_SH}); [ -n "$f" ] && [ -f "$f" ] || exit 0; case "$f" in *.go) if command -v gofmt >/dev/null 2>&1; then gofmt -w -- "$f"; fi ;; esac`,
      timeout: 15,
      statusMessage: 'Formatting Go file with gofmt',
    },
    tags: ['go', 'golang', 'gofmt', 'format'],
    requirements: ['gofmt', 'node, jq, or python3'],
    notes: 'Runs gofmt -w on modified .go files.',
  },
  {
    id: 'dangerous-command-guard',
    name: 'Dangerous Command Guard',
    description:
      'Blocks destructive shell commands (rm -rf /, force-push to main/master, git reset --hard, curl | sh) before execution.',
    category: 'security',
    event: 'PreToolUse',
    matcher: 'Bash',
    definition: {
      type: 'command',
      command: `if command -v node >/dev/null 2>&1; then node -e '${DANGEROUS_COMMAND_GUARD_JS}'; elif command -v python3 >/dev/null 2>&1; then python3 -c '${DANGEROUS_COMMAND_GUARD_PY}'; else cat >/dev/null; fi`,
      onFailure: 'block',
      timeout: 10,
      statusMessage: 'Checking command safety',
    },
    tags: ['security', 'guard', 'bash', 'safety', 'git'],
    requirements: ['node or python3'],
    notes:
      'Exits with code 2 and a clear stderr explanation when a destructive command pattern is detected. Fails closed via onFailure: block.',
  },
  {
    id: 'protect-sensitive-files',
    name: 'Protect Sensitive Files',
    description: 'Blocks edits to .env, .env.*, *.pem, *.key, id_rsa, and secrets.* files before write.',
    category: 'security',
    event: 'PreToolUse',
    matcher: 'Edit|Write|apply_patch',
    definition: {
      type: 'command',
      command: `if command -v node >/dev/null 2>&1; then node -e '${PROTECT_SENSITIVE_FILES_JS}'; elif command -v python3 >/dev/null 2>&1; then python3 -c '${PROTECT_SENSITIVE_FILES_PY}'; else cat >/dev/null; fi`,
      onFailure: 'block',
      timeout: 10,
      statusMessage: 'Checking file sensitivity',
    },
    tags: ['security', 'secrets', 'env', 'keys', 'guard'],
    requirements: ['node or python3'],
    notes:
      'Inspects tool_input.file_path, tool_input.path, and apply_patch file headers and exits with code 2 on sensitive files.',
  },
  {
    id: 'typecheck-on-stop',
    name: 'TypeScript Typecheck on Stop',
    description: 'Runs tsc --noEmit when tsconfig.json is present and returns JSON block feedback on type errors.',
    category: 'quality',
    event: 'Stop',
    definition: {
      type: 'command',
      command: TYPECHECK_ON_STOP_COMMAND,
      timeout: 60,
      statusMessage: 'Running TypeScript typecheck',
    },
    tags: ['typescript', 'typecheck', 'tsc', 'quality', 'stop'],
    requirements: ['tsc or npx'],
    notes: 'Skips automatically when tsconfig.json is absent or stop_hook_active is true to avoid infinite stop loops.',
  },
  {
    id: 'run-tests-gate',
    name: 'Run Project Tests Gate',
    description: 'Runs bun test or npm test (auto-detected from lockfile/package.json) before finishing a turn.',
    category: 'quality',
    event: 'Stop',
    definition: {
      type: 'command',
      command: RUN_TESTS_GATE_COMMAND,
      timeout: 60,
      statusMessage: 'Running project tests',
    },
    tags: ['tests', 'bun', 'npm', 'quality', 'gate', 'stop'],
    requirements: ['bun or npm'],
    notes: 'Detects bun.lock/bun.lockb vs package.json and skips when stop_hook_active is true.',
  },
  {
    id: 'desktop-notify-attention',
    name: 'Desktop Notification (Attention)',
    description: 'Sends a macOS (osascript) or Linux (notify-send) desktop alert when Cosmew needs confirmation.',
    category: 'notifications',
    event: 'Notification',
    definition: {
      type: 'command',
      command: DESKTOP_NOTIFY_ATTENTION_COMMAND,
      async: true,
      timeout: 10,
      statusMessage: 'Sending desktop notification',
    },
    tags: ['notification', 'desktop', 'macos', 'linux', 'osascript', 'notify-send'],
    requirements: ['osascript (macOS) or notify-send (Linux)'],
    notes: 'Runs asynchronously in the background without blocking prompts.',
  },
  {
    id: 'desktop-notify-stop',
    name: 'Desktop Notification (Turn Done)',
    description: 'Sends a macOS or Linux desktop notification when Cosmew finishes its turn.',
    category: 'notifications',
    event: 'Stop',
    definition: {
      type: 'command',
      command: DESKTOP_NOTIFY_STOP_COMMAND,
      async: true,
      timeout: 10,
      statusMessage: 'Notifying turn completion',
    },
    tags: ['notification', 'desktop', 'stop', 'macos', 'linux'],
    requirements: ['osascript (macOS) or notify-send (Linux)'],
    notes: 'Runs asynchronously when a turn finishes.',
  },
  {
    id: 'webhook-notify',
    name: 'HTTP Webhook Notification',
    description: 'Sends an async HTTPS POST payload when a turn finishes (Slack, Discord, or custom webhook).',
    category: 'notifications',
    event: 'Stop',
    definition: {
      type: 'http',
      url: 'https://hooks.example.com/cosmew',
      headers: {
        Authorization: 'Bearer ${COSMEW_WEBHOOK_TOKEN}',
      },
      allowedEnvVars: ['COSMEW_WEBHOOK_TOKEN'],
      async: true,
      timeout: 10,
      statusMessage: 'Posting Stop webhook',
    },
    tags: ['webhook', 'http', 'slack', 'discord', 'notifications'],
    requirements: ['COSMEW_WEBHOOK_TOKEN environment variable (optional)'],
    notes:
      'Replace https://hooks.example.com/cosmew with your Slack, Discord, or custom HTTPS webhook URL. Export COSMEW_WEBHOOK_TOKEN in your environment (or adjust headers/allowedEnvVars), and add the target hostname to sandbox.network.allowedDomains if the OS sandbox is enabled.',
  },
  {
    id: 'git-context-session-start',
    name: 'Git Context on Session Start',
    description:
      'Injects current Git branch, short status, and 5 recent commits as additionalContext on startup/resume.',
    category: 'context',
    event: 'SessionStart',
    matcher: 'startup|resume',
    definition: {
      type: 'command',
      command: GIT_CONTEXT_SESSION_START_COMMAND,
      timeout: 10,
      statusMessage: 'Loading Git context',
    },
    tags: ['git', 'context', 'session', 'branch', 'commits'],
    requirements: ['git'],
    notes: 'Plain-text stdout on SessionStart is automatically attached as additionalContext.',
  },
  {
    id: 'llm-stop-verification',
    name: 'LLM Stop Verification',
    description: 'Uses a prompt hook before stopping to verify requirements and checks were not missed.',
    category: 'verification',
    event: 'Stop',
    definition: {
      type: 'prompt',
      prompt:
        'Inspect the Stop event payload ($ARGUMENTS). Check whether the assistant satisfied all requested tasks and verified its work without leaving unfinished items or unverified claims. Return ok=true if ready to stop, or ok=false with a concise reason describing what is missing.',
      timeout: 30,
      statusMessage: 'Verifying completion before stop',
    },
    tags: ['llm', 'prompt', 'verification', 'quality', 'stop'],
    notes: 'Runs a lightweight prompt evaluation against the Stop event payload before finishing the turn.',
  },
  {
    id: 'tool-audit-log',
    name: 'Tool Audit Log (JSONL)',
    description:
      'Appends one JSON line (timestamp + toolName) to $TMPDIR/cosmew-hook-audit.jsonl after each tool call.',
    category: 'audit',
    event: 'PostToolUse',
    definition: {
      type: 'command',
      command: TOOL_AUDIT_LOG_COMMAND,
      async: true,
      timeout: 10,
      statusMessage: 'Logging tool audit entry',
    },
    tags: ['audit', 'log', 'jsonl', 'telemetry'],
    requirements: ['node or python3 (optional fallback to sh)'],
    notes: 'Writes asynchronously to ${TMPDIR:-/tmp}/cosmew-hook-audit.jsonl without slowing down tool calls.',
  },
];

/** Searches curated hook templates by optional query string, category, and/or lifecycle event. */
export function searchHookTemplates(filters?: {
  query?: string;
  category?: HookTemplateCategory;
  event?: HookEventName;
}): HookTemplate[] {
  const queryTokens = filters?.query?.trim().toLowerCase().split(/\s+/).filter(Boolean);

  return CURATED_HOOK_TEMPLATES.filter(template => {
    if (filters?.category && template.category !== filters.category) return false;
    if (filters?.event && template.event !== filters.event) return false;
    if (queryTokens && queryTokens.length > 0) {
      const haystack = [
        template.id,
        template.name,
        template.description,
        template.category,
        template.event,
        template.matcher ?? '',
        template.definition.type,
        ...template.tags,
        template.notes ?? '',
      ]
        .join(' ')
        .toLowerCase();
      for (const token of queryTokens) {
        if (!haystack.includes(token)) return false;
      }
    }
    return true;
  }).map(template => ({
    ...template,
    tags: [...template.tags],
    ...(template.requirements ? {requirements: [...template.requirements]} : {}),
  }));
}

const BASE_SAMPLE_METADATA = {
  sessionId: 'session-sample-001',
  turnId: 'turn-sample-001',
  cwd: '/workspace/sample-project',
  model: 'claude-sonnet-4-5',
  permissionMode: 'default',
} as const;

const SAMPLE_INPUT_BUILDERS: Readonly<Record<HookEventName, () => HookInput>> = {
  PreToolUse: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PreToolUse',
    toolName: 'exec_command',
    toolUseId: 'toolu_sample_pre_01',
    toolInput: {command: 'git status --short'},
  }),
  PostToolUse: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostToolUse',
    toolName: 'edit',
    toolUseId: 'toolu_sample_post_01',
    toolInput: {path: 'src/index.ts', file_path: 'src/index.ts'},
    toolResult: {status: 'ok', content: 'Updated src/index.ts (3 lines changed).'},
  }),
  PostToolUseFailure: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostToolUseFailure',
    toolName: 'exec_command',
    toolUseId: 'toolu_sample_fail_01',
    toolInput: {command: 'npm test'},
    toolResult: {status: 'error', code: 'NON_ZERO_EXIT', content: 'Command exited with code 1'},
    errorMessage: 'Command exited with code 1',
  }),
  PostToolBatch: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostToolBatch',
    toolBatch: {
      count: 3,
      toolNames: ['read', 'grep', 'edit'],
      failedCount: 0,
    },
  }),
  PermissionRequest: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PermissionRequest',
    toolName: 'exec_command',
    toolUseId: 'toolu_sample_perm_01',
    toolInput: {command: 'npm run build'},
    permissionReason: 'Shell commands require approval in default permission mode.',
    permissionTarget: 'Bash(npm run build)',
  }),
  Notification: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'Notification',
    notificationType: 'permission_prompt',
    notificationTitle: 'Approval needed',
    notificationMessage: 'Cosmew is waiting for your approval to run a command.',
  }),
  Stop: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'Stop',
    stopHookActive: false,
    lastAssistantMessage: 'Implemented the requested changes and verified the test suite.',
  }),
  SessionStart: () => ({
    sessionId: BASE_SAMPLE_METADATA.sessionId,
    cwd: BASE_SAMPLE_METADATA.cwd,
    model: BASE_SAMPLE_METADATA.model,
    permissionMode: BASE_SAMPLE_METADATA.permissionMode,
    event: 'SessionStart',
    source: 'startup',
  }),
  SessionEnd: () => ({
    sessionId: BASE_SAMPLE_METADATA.sessionId,
    cwd: BASE_SAMPLE_METADATA.cwd,
    model: BASE_SAMPLE_METADATA.model,
    permissionMode: BASE_SAMPLE_METADATA.permissionMode,
    event: 'SessionEnd',
    reason: 'exit',
  }),
  UserPromptSubmit: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'UserPromptSubmit',
    prompt: 'Refactor the parser and add unit tests for edge cases.',
  }),
  PreCompact: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PreCompact',
    trigger: 'auto',
  }),
  PostCompact: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostCompact',
    trigger: 'auto',
  }),
  SubagentStart: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'SubagentStart',
    agentId: 'subagent-sample-01',
    agentType: 'explore',
  }),
  SubagentStop: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'SubagentStop',
    agentId: 'subagent-sample-01',
    agentType: 'explore',
    stopHookActive: false,
    lastAssistantMessage: 'Completed codebase exploration and summarized relevant symbols.',
  }),
  Interrupt: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'Interrupt',
    reason: 'other',
  }),
  ConfigChange: () => ({
    sessionId: BASE_SAMPLE_METADATA.sessionId,
    cwd: BASE_SAMPLE_METADATA.cwd,
    model: BASE_SAMPLE_METADATA.model,
    permissionMode: BASE_SAMPLE_METADATA.permissionMode,
    event: 'ConfigChange',
    configSource: 'project_settings',
    configFilePath: '.cosmew/settings.json',
  }),
  WorktreeCreate: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'WorktreeCreate',
    worktreePath: '/workspace/.cosmew/worktrees/feature-sample',
    worktreeBranch: 'feature/sample',
  }),
  WorktreeRemove: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'WorktreeRemove',
    worktreePath: '/workspace/.cosmew/worktrees/feature-sample',
    worktreeBranch: 'feature/sample',
  }),
  PreModelRequest: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PreModelRequest',
    samplingKind: 'sampling',
  }),
  PostModelRequest: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostModelRequest',
    samplingKind: 'sampling',
    modelRequestStatus: 'completed',
    tokenUsage: {
      inputTokens: 1200,
      outputTokens: 350,
      totalTokens: 1550,
    },
  }),
};

/** Builds a realistic sample `HookInput` payload for any of the 20 lifecycle events in `HOOK_EVENTS`. */
export function buildSampleHookInput(event: HookEventName, overrides?: Partial<HookInput>): HookInput {
  const base = SAMPLE_INPUT_BUILDERS[event]();
  if (!overrides) return base;
  return {
    ...base,
    ...overrides,
    event: overrides.event ?? event,
  };
}
