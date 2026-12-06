import {AsyncLocalStorage} from 'node:async_hooks';
import {spawn} from 'node:child_process';
import {lookup} from 'node:dns/promises';
import {mkdirSync} from 'node:fs';
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {isIP} from 'node:net';
import {join} from 'node:path';
import {
  domainAllowed,
  FutrynError,
  HOOK_NO_MCP_EVENTS,
  HOOK_NO_MODEL_EVAL_EVENTS,
  HOOK_SHORT_TIMEOUT_EVENTS,
  HOOK_UNBLOCKABLE_EVENTS,
  validateHookHttpUrl,
  type CommandOutcome,
  type CommandRequest,
  type CommandRuntime,
  type CommandSandbox,
  type ConfiguredHook,
  type HookAgentPort,
  type HookEventName,
  type HookInput,
  type HookMcpPort,
  type HookOutcome,
  type HookPort,
  type HookPromptPort,
  type HookRanEvent,
  type HooksSnapshot,
  type PermissionMode,
  type PermissionSettingsSnapshot,
} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS, matchesHookEventMatcher} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, type SandboxConfig} from '../context';
import {clipBytes} from '../limits';
import {filterPublicResolvedAddresses, isPublicAddress, pinnedLookup, type ResolvedAddress} from '../ssrf-guard';

const MAX_HOOK_OUTPUT_BYTES = 32 * 1024;
const MAX_HOOK_ERROR_BYTES = 4 * 1024;
const MAX_HOOK_CONTEXT_BYTES = 16 * 1024;
const DEFAULT_HOOK_CONTEXT_BYTES = 8 * 1024;
const MAX_HOOK_REASON_BYTES = 4 * 1024;
const MAX_HOOK_TOOL_RESULT_BYTES = 16 * 1024;
const MAX_HOOK_SUMMARY_CHARS = 200;
const MAX_CONCURRENT_ASYNC_HOOKS = 8;
const MAX_SHORT_EVENT_TIMEOUT_MS = 5_000;
const HOOK_OUTPUT_DRAIN_MS = 500;
const PLAIN_TEXT_CONTEXT_EVENTS = new Set<HookEventName>([
  'UserPromptSubmit',
  'SessionStart',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
]);

const SAFE_ENV_EXACT = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'TERM',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SHELL',
  'PWD',
  'TZ',
  'CI',
  'NODE_ENV',
  'BUN_INSTALL',
  'GOPATH',
  'GOROOT',
  'CARGO_HOME',
  'RUSTUP_HOME',
  'VIRTUAL_ENV',
  'PYENV_ROOT',
  'NVM_DIR',
  'VOLTA_HOME',
  'PNPM_HOME',
  'COLORTERM',
  'NO_COLOR',
]);

const SENSITIVE_ENV_PATTERN =
  /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE|CERT|OPENAI|ANTHROPIC|GEMINI|CLAUDE|AWS_|AZURE_|GCP_|GOOGLE_API|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|DOCKER_AUTH)/i;

export interface HookExecutorOptions {
  workspace: string;
  stateDirectory?: string;
  getSettings(): PermissionSettingsSnapshot;
  getPermissionMode(): PermissionMode;
  redact(text: string): string;
  beforeCommand?(): void;
  /** Optional OS sandbox runtime (or lazy getter) used when `sandbox.enabled` is true (never silently bypassed). */
  commands?: CommandRuntime | (() => CommandRuntime | undefined);
  getSandboxConfig?(): SandboxConfig;
  /** Test seam for host POSIX shell path; defaults to `/bin/sh`. */
  shell?: string;
  /** Trusted plugin hooks merged alongside user/project settings hooks (ADR 0125). */
  extraHooks?: () => readonly ConfiguredHook[];
  /** Number of plugin hooks currently ignored because their plugin is untrusted or modified. */
  extraUntrustedHooksCount?: () => number;
  /** Installed plugin hook counts grouped by lifecycle event (including disabled/untrusted entries). */
  extraInstalledHooksByEvent?: () => Partial<Record<HookEventName, number>>;
  /** Diagnostics collected while parsing or validating plugin hooks. */
  extraDiagnostics?: () => readonly string[];
  /** Trusted MCP execution port for `type: "mcp_tool"` hooks (ADR 0164). */
  mcp?: HookMcpPort;
  /** Returns true when `mcp__server__tool` is explicitly denied by permission rules. */
  isMcpToolDenied?: (qualifiedToolName: string) => boolean;
  /** Single-turn LLM evaluator port for `type: "prompt"` hooks (ADR 0165). */
  promptEvaluator?: HookPromptPort;
  /** Read-only diagnostic subagent evaluator port for `type: "agent"` hooks (ADR 0165). */
  agentEvaluator?: HookAgentPort;
  /** Optional DNS lookup override for testing `type: "http"` SSRF enforcement cleanly. */
  resolveHost?: (host: string) => Promise<ResolvedAddress[]>;
  /** Optional environment map override for testing header variable interpolation. */
  env?: NodeJS.ProcessEnv;
}

interface RawHookRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  errorSummary?: string;
}

interface StdinCapableCommandRuntime extends CommandRuntime {
  runWithStdin(request: CommandRequest, stdin: string, signal?: AbortSignal): Promise<CommandOutcome>;
}

function hasPipeStdinRuntime(runtime: CommandRuntime): runtime is StdinCapableCommandRuntime {
  return typeof (runtime as Partial<StdinCapableCommandRuntime>).runWithStdin === 'function';
}

function shellSingleQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function clipJsonStrings(value: unknown, maxChars: number, depth = 0): unknown {
  if (typeof value === 'string') {
    return value.length > maxChars ? value.slice(0, maxChars) : value;
  }
  if (depth > 4) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 20).map(item => clipJsonStrings(item, maxChars, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = clipJsonStrings(v, maxChars, depth + 1);
    }
    return out;
  }
  return value;
}

function compactSandboxPayloadJson(rawJson: string, wrap: (json: string) => string): string | null {
  if (wrap('{}').length > MAX_COMMAND_CHARS) return null;
  let parsed: Record<string, unknown>;
  try {
    const candidate = JSON.parse(rawJson);
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return '{}';
    parsed = candidate as Record<string, unknown>;
  } catch {
    return '{}';
  }
  for (const limit of [8192, 2048, 512, 128, 32]) {
    const clipped = JSON.stringify(clipJsonStrings(parsed, limit));
    if (wrap(clipped).length <= MAX_COMMAND_CHARS) return clipped;
  }
  const reduced: Record<string, unknown> = {...parsed};
  for (const key of ['tool_response', 'last_assistant_message', 'tool_input', 'prompt', 'error', 'message']) {
    delete reduced[key];
    const encoded = JSON.stringify(reduced);
    if (wrap(encoded).length <= MAX_COMMAND_CHARS) return encoded;
  }
  const minimal = JSON.stringify({
    hook_event_name: parsed.hook_event_name,
    ...(typeof parsed.session_id === 'string' ? {session_id: parsed.session_id.slice(0, 128)} : {}),
    ...(typeof parsed.tool_name === 'string' ? {tool_name: parsed.tool_name.slice(0, 128)} : {}),
    truncated: true,
  });
  return wrap(minimal).length <= MAX_COMMAND_CHARS ? minimal : '{}';
}

function pluginDataDirectory(stateDirectory: string | undefined, pluginId: string | undefined): string | undefined {
  if (!stateDirectory || !pluginId) return undefined;
  return join(stateDirectory, 'plugin-data', pluginId);
}

function ensurePluginDataDirectory(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  try {
    mkdirSync(dir, {recursive: true, mode: 0o700});
  } catch {
    /* best effort directory creation */
  }
  return dir;
}

function expandPluginDataPlaceholders(text: string, pluginDataDir: string | undefined): string {
  if (!pluginDataDir) return text;
  return text
    .replaceAll('${PLUGIN_DATA}', pluginDataDir)
    .replaceAll('${CLAUDE_PLUGIN_DATA}', pluginDataDir)
    .replaceAll('${CODEX_PLUGIN_DATA}', pluginDataDir)
    .replaceAll('${COSMEW_PLUGIN_DATA}', pluginDataDir);
}

function expandPluginDataDeep(value: unknown, pluginDataDir: string | undefined, depth = 0): unknown {
  if (!pluginDataDir || depth > 6) return value;
  if (typeof value === 'string') return expandPluginDataPlaceholders(value, pluginDataDir);
  if (Array.isArray(value)) return value.map(item => expandPluginDataDeep(item, pluginDataDir, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = expandPluginDataDeep(v, pluginDataDir, depth + 1);
    }
    return out;
  }
  return value;
}

function sanitizeHookEnv(
  workspace: string,
  input: HookInput,
  hook: ConfiguredHook,
  pluginDataDir: string | undefined,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof value !== 'string') continue;
    if (SENSITIVE_ENV_PATTERN.test(key)) continue;
    if (SAFE_ENV_EXACT.has(key) || key.startsWith('LC_') || key.startsWith('XDG_')) {
      env[key] = value;
    }
  }
  env.COSMEW_HOOK_EVENT = input.event;
  env.COSMEW_PROJECT_DIR = workspace;
  env.CLAUDE_PROJECT_DIR = workspace;
  env.CODEX_PROJECT_DIR = workspace;
  if (input.sessionId) env.COSMEW_SESSION_ID = input.sessionId;
  if (input.turnId) env.COSMEW_TURN_ID = input.turnId;
  if (input.agentId) env.COSMEW_AGENT_ID = input.agentId;
  if (hook.scope === 'plugin' && hook.pluginRoot) {
    env.PLUGIN_ROOT = hook.pluginRoot;
    env.CLAUDE_PLUGIN_ROOT = hook.pluginRoot;
    env.CODEX_PLUGIN_ROOT = hook.pluginRoot;
    env.COSMEW_PLUGIN_ROOT = hook.pluginRoot;
  }
  if (hook.scope === 'plugin' && pluginDataDir) {
    env.PLUGIN_DATA = pluginDataDir;
    env.CLAUDE_PLUGIN_DATA = pluginDataDir;
    env.CODEX_PLUGIN_DATA = pluginDataDir;
    env.COSMEW_PLUGIN_DATA = pluginDataDir;
  }
  return env;
}

function redactPayloadValue(value: unknown, redact: (text: string) => string, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.slice(0, 100).map(item => redactPayloadValue(item, redact, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      out[redact(key)] = redactPayloadValue(entry, redact, depth + 1);
    }
    return out;
  }
  return value;
}

function buildHookPayloadJson(workspace: string, input: HookInput, redact: (text: string) => string): string {
  const payload: Record<string, unknown> = {
    hook_event_name: input.event,
    cwd: redact(input.cwd ?? workspace),
    ...(input.sessionId ? {session_id: input.sessionId} : {}),
    ...(input.turnId ? {turn_id: input.turnId} : {}),
    ...(input.model ? {model: redact(input.model)} : {}),
    ...(input.permissionMode ? {permission_mode: input.permissionMode} : {}),
    ...(input.toolName ? {tool_name: input.toolName} : {}),
    ...(input.toolUseId ? {tool_use_id: input.toolUseId} : {}),
    ...(input.toolInput !== undefined ? {tool_input: redactPayloadValue(input.toolInput, redact)} : {}),
    ...(input.toolResult
      ? {
          tool_response: {
            status: input.toolResult.status,
            ...(input.toolResult.code ? {code: input.toolResult.code} : {}),
            content: clipBytes(redact(input.toolResult.content), MAX_HOOK_TOOL_RESULT_BYTES).text,
          },
        }
      : {}),
    ...(input.prompt !== undefined ? {prompt: clipBytes(redact(input.prompt), MAX_HOOK_TOOL_RESULT_BYTES).text} : {}),
    ...(input.stopHookActive !== undefined ? {stop_hook_active: input.stopHookActive} : {}),
    ...(input.agentId ? {agent_id: input.agentId} : {}),
    ...(input.agentType ? {agent_type: redact(input.agentType)} : {}),
    ...(input.source ? {source: input.source} : {}),
    ...(input.reason ? {reason: input.reason} : {}),
    ...(input.trigger ? {trigger: input.trigger} : {}),
    ...(input.lastAssistantMessage !== undefined
      ? {last_assistant_message: clipBytes(redact(input.lastAssistantMessage), MAX_HOOK_TOOL_RESULT_BYTES).text}
      : {}),
    ...(input.errorMessage !== undefined
      ? {error: clipBytes(redact(input.errorMessage), MAX_HOOK_TOOL_RESULT_BYTES).text}
      : {}),
    ...(input.permissionReason ? {permission_reason: redact(input.permissionReason)} : {}),
    ...(input.permissionTarget ? {permission_target: redact(input.permissionTarget)} : {}),
    ...(input.notificationType ? {notification_type: input.notificationType} : {}),
    ...(input.notificationTitle ? {title: redact(input.notificationTitle)} : {}),
    ...(input.notificationMessage !== undefined
      ? {message: clipBytes(redact(input.notificationMessage), MAX_HOOK_REASON_BYTES).text}
      : {}),
    ...(input.samplingKind ? {sampling_kind: input.samplingKind} : {}),
    ...(input.modelRequestStatus ? {status: input.modelRequestStatus} : {}),
    ...(input.errorCode ? {error_code: input.errorCode} : {}),
    ...(input.tokenUsage ? {token_usage: input.tokenUsage} : {}),
    ...(input.configSource && !input.source ? {source: input.configSource} : {}),
    ...(input.configFilePath ? {file_path: redact(input.configFilePath)} : {}),
    ...(input.worktreePath ? {worktree_path: redact(input.worktreePath)} : {}),
    ...(input.worktreeBranch ? {worktree_branch: redact(input.worktreeBranch)} : {}),
    ...(input.toolBatch
      ? {
          tool_batch: {
            count: input.toolBatch.count,
            tool_names: input.toolBatch.toolNames.slice(0, 50).map(name => redact(name)),
            failed_count: input.toolBatch.failedCount,
          },
        }
      : {}),
  };
  return JSON.stringify(payload).replaceAll('\u0000', '');
}

function hookDisplayName(hook: ConfiguredHook): string {
  const cmd = hook.command.replace(/\s+/g, ' ').trim();
  const head = cmd.length > 48 ? cmd.slice(0, 45) + '...' : cmd;
  return `${hook.scope}:${hook.matcher ? `${hook.matcher}:` : ''}${head}`;
}

function summarize(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_HOOK_SUMMARY_CHARS ? oneLine.slice(0, MAX_HOOK_SUMMARY_CHARS - 3) + '...' : oneLine;
}

/** True when a plain-text hook echoed a valid JSON stdin object before appending plain text context. */
function isPlainTextWithLeadingJson(trimmedStdout: string): boolean {
  if (!trimmedStdout.startsWith('{')) return false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < trimmedStdout.length; i++) {
    const ch = trimmedStdout[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const rest = trimmedStdout.slice(i + 1).trim();
        if (!rest) return false;
        try {
          const parsed = JSON.parse(trimmedStdout.slice(0, i + 1));
          return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
        } catch {
          return false;
        }
      }
    }
  }
  return false;
}

function matcherTargetForInput(input: HookInput): string | undefined {
  switch (input.event) {
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PermissionRequest':
      return input.toolName;
    case 'Notification':
      return input.notificationType;
    case 'SessionStart':
      return input.source;
    case 'SessionEnd':
      return input.reason;
    case 'PreCompact':
    case 'PostCompact':
      return input.trigger;
    case 'SubagentStart':
    case 'SubagentStop':
      return input.agentType;
    case 'ConfigChange':
      return input.configSource;
    default:
      return undefined;
  }
}

function parseHookJsonOutput(rawStdout: string): {
  blocked: boolean;
  reason?: string;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
} | null {
  const trimmed = rawStdout.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const specific =
    obj.hookSpecificOutput && typeof obj.hookSpecificOutput === 'object' && !Array.isArray(obj.hookSpecificOutput)
      ? (obj.hookSpecificOutput as Record<string, unknown>)
      : undefined;
  const nestedDecision =
    specific?.decision && typeof specific.decision === 'object' && !Array.isArray(specific.decision)
      ? (specific.decision as Record<string, unknown>)
      : undefined;
  // Security invariant: hooks may only block, add context, or suggest updatedInput (which is always
  // re-prepared and re-authorized by ToolOrchestrator); "allow" decisions never grant permissions.
  const blocked =
    obj.decision === 'block' ||
    obj.continue === false ||
    obj.ok === false ||
    specific?.permissionDecision === 'deny' ||
    nestedDecision?.behavior === 'deny';
  const reason = [nestedDecision?.message, specific?.permissionDecisionReason, obj.reason, obj.stopReason].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );
  const contextParts = [specific?.additionalContext, obj.additionalContext, obj.systemMessage].filter(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );
  const updatedInput =
    !blocked &&
    specific?.updatedInput &&
    typeof specific.updatedInput === 'object' &&
    !Array.isArray(specific.updatedInput)
      ? (specific.updatedInput as Record<string, unknown>)
      : undefined;
  return {
    blocked,
    ...(reason ? {reason: reason.trim()} : {}),
    ...(contextParts.length ? {additionalContext: contextParts.join('\n')} : {}),
    ...(updatedInput ? {updatedInput} : {}),
  };
}

function expandHttpHeaderEnvVars(
  template: string,
  allowedEnvVars: ReadonlySet<string>,
  sourceEnv: NodeJS.ProcessEnv,
): string {
  return template
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_match, braced, bare) => {
      const varName = (braced ?? bare) as string;
      if (!allowedEnvVars.has(varName)) return '';
      const rawValue = sourceEnv[varName];
      return typeof rawValue === 'string' ? rawValue : '';
    })
    .replace(/[\r\n\u0000]/g, '');
}

function postJsonPinned(
  url: URL,
  address: ResolvedAddress,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new FutrynError('CANCELLED'));
      return;
    }
    let settled = false;
    const finishResolve = (value: {status: number; body: string}) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const bodyBuffer = Buffer.from(body, 'utf8');
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        agent: false,
        signal,
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(bodyBuffer.byteLength),
          Accept: 'application/json, text/plain;q=0.8',
          'Accept-Encoding': 'identity',
          'User-Agent': 'cosmew-hook/0.1.0',
        },
        lookup: pinnedLookup(address),
      },
      response => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          finishResolve({status, body: ''});
          response.destroy();
          return;
        }
        const limit = status >= 200 && status < 300 ? MAX_HOOK_OUTPUT_BYTES : MAX_HOOK_ERROR_BYTES;
        const chunks: Buffer[] = [];
        let total = 0;
        response.on('data', (chunk: Buffer) => {
          if (total < limit) {
            const remaining = limit - total;
            chunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
            total += Math.min(chunk.length, remaining);
          }
        });
        response.on('end', () => finishResolve({status, body: Buffer.concat(chunks).toString('utf8')}));
        response.on('error', error => finishReject(error));
        response.on('aborted', () => finishReject(new Error('HTTP hook response aborted')));
      },
    );
    request.on('error', error => finishReject(error));
    request.write(bodyBuffer);
    request.end();
  });
}

/**
 * Executes trusted lifecycle hooks across all 5 handler types (`command`, `mcp_tool`, `http`,
 * `prompt`, `agent`) (ADR 0120, ADR 0164, ADR 0165).
 * - Never runs hooks from untrusted repository or plugin settings.
 * - Disabled in `plan` mode (read-only invariant).
 * - Respects `sandbox.enabled` & `sandbox.network.allowedDomains` without silent bypasses.
 * - Never grants permissions or bypasses dispatcher policy/approval checks.
 */
export class HookExecutor implements HookPort {
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly backgroundAborts = new Set<AbortController>();
  private shuttingDown = false;
  private readonly causalDepth = new AsyncLocalStorage<{mcpDepth: number; evalDepth: number}>();

  constructor(private readonly options: HookExecutorOptions) {}

  private abortBackground(): void {
    if (this.backgroundAborts.size === 0) return;
    for (const controller of [...this.backgroundAborts]) {
      try {
        controller.abort();
      } catch {
        /* ignore abort errors */
      }
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.abortBackground();
    if (this.backgroundTasks.size > 0) {
      await Promise.allSettled([...this.backgroundTasks]);
    }
  }

  snapshot(): HooksSnapshot {
    const settings = this.options.getSettings();
    const mode = this.options.getPermissionMode();
    const enabled = mode !== 'plan';
    const combinedHooks = [...(settings.hooks ?? []), ...(this.options.extraHooks?.() ?? [])];
    const hooks = combinedHooks.map(hook => ({
      scope: hook.scope,
      ...(hook.pluginId ? {pluginId: hook.pluginId} : {}),
      event: hook.event,
      ...(hook.matcher ? {matcher: hook.matcher} : {}),
      ...(hook.handlerType ? {handlerType: hook.handlerType} : {}),
      command: this.options.redact(hook.command),
      ...(hook.async ? {async: true} : {}),
      ...(hook.statusMessage ? {statusMessage: this.options.redact(hook.statusMessage)} : {}),
      ...(hook.onFailure ? {onFailure: hook.onFailure} : {}),
      timeoutMs: hook.timeoutMs,
    }));
    const untrustedRepoCount = settings.untrustedHooksCount ?? 0;
    const untrustedPluginCount = this.options.extraUntrustedHooksCount?.() ?? 0;
    const installedCounts: Partial<Record<HookEventName, number>> = {};
    for (const hook of settings.hooks ?? []) {
      installedCounts[hook.event] = (installedCounts[hook.event] ?? 0) + 1;
    }
    const extraCounts = this.options.extraInstalledHooksByEvent?.();
    if (extraCounts) {
      for (const [ev, count] of Object.entries(extraCounts) as [HookEventName, number][]) {
        if (count > 0) installedCounts[ev] = (installedCounts[ev] ?? 0) + count;
      }
    } else {
      for (const hook of this.options.extraHooks?.() ?? []) {
        installedCounts[hook.event] = (installedCounts[hook.event] ?? 0) + 1;
      }
    }
    const settingsHookDiags = (settings.diagnostics ?? [])
      .filter(line => /hook/i.test(line))
      .map(line => this.options.redact(line));
    const extraDiags = (this.options.extraDiagnostics?.() ?? []).map(line => this.options.redact(line));
    const diagnostics = [...new Set([...settingsHookDiags, ...extraDiags])].slice(0, 16);

    return {
      supported: true,
      enabled,
      ...(!enabled ? {disabledReason: 'Hooks are disabled in plan mode (read-only).'} : {}),
      hooks,
      untrustedPendingCount: untrustedRepoCount + untrustedPluginCount,
      ...(Object.keys(installedCounts).length ? {installedCounts} : {}),
      ...(untrustedRepoCount > 0 ? {untrustedRepoCount} : {}),
      ...(untrustedPluginCount > 0 ? {untrustedPluginCount} : {}),
      ...(diagnostics.length ? {diagnostics} : {}),
    };
  }

  async run(input: HookInput, signal?: AbortSignal): Promise<HookOutcome> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (this.options.getPermissionMode() === 'plan') {
      this.abortBackground();
      return {action: 'continue', events: []};
    }
    if (this.shuttingDown && input.event !== 'SessionEnd' && input.event !== 'Interrupt') {
      return {action: 'continue', events: []};
    }
    const settings = this.options.getSettings();
    const settingsHooks = settings.hooks;
    const extraHooks = this.options.extraHooks?.();
    if (!settingsHooks?.length && !extraHooks?.length) return {action: 'continue', events: []};

    let matcherTarget: string | undefined;
    let hasMatcherTarget = false;
    let matched: ConfiguredHook[] | undefined;
    const collectMatches = (hooks: readonly ConfiguredHook[] | undefined) => {
      if (!hooks?.length) return;
      for (let i = 0; i < hooks.length; i++) {
        const hook = hooks[i]!;
        if (hook.event !== input.event) continue;
        if (!hasMatcherTarget) {
          matcherTarget = matcherTargetForInput(input);
          hasMatcherTarget = true;
        }
        if (matchesHookEventMatcher(hook.event, hook.matcher, matcherTarget)) {
          (matched ??= []).push(hook);
        }
      }
    };
    collectMatches(settingsHooks);
    collectMatches(extraHooks);
    if (!matched) return {action: 'continue', events: []};

    let currentInput = input;
    let payloadJson: string | undefined;
    const getPayloadJson = () =>
      (payloadJson ??= buildHookPayloadJson(this.options.workspace, currentInput, this.options.redact));
    const events: HookRanEvent[] = [];
    const contexts: string[] = [];
    let latestUpdatedInput: Record<string, unknown> | undefined;
    const canBlock = !HOOK_UNBLOCKABLE_EVENTS.has(input.event);
    const combinedContext = () =>
      contexts.length ? clipBytes(contexts.join('\n\n'), MAX_HOOK_CONTEXT_BYTES).text : undefined;

    const handleFailure = (hook: ConfiguredHook, name: string, reasonText: string): HookOutcome | undefined => {
      const clipped = clipBytes(this.options.redact(reasonText), MAX_HOOK_REASON_BYTES).text;
      const shouldBlock = canBlock && hook.onFailure === 'block';
      events.push({
        type: 'hook.ran',
        event: input.event,
        name,
        summary: summarize(shouldBlock ? `Blocked: ${clipped}` : clipped),
        ...(shouldBlock ? {blocked: true} : {}),
      });
      if (!shouldBlock) return undefined;
      const additionalContext = combinedContext();
      return {
        action: 'block',
        reason: clipped,
        ...(additionalContext ? {additionalContext} : {}),
        events,
      };
    };

    for (const hook of matched) {
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      const name = this.options.redact(hookDisplayName(hook));
      const effectiveTimeoutMs = HOOK_SHORT_TIMEOUT_EVENTS.has(input.event)
        ? Math.min(hook.timeoutMs, MAX_SHORT_EVENT_TIMEOUT_MS)
        : hook.timeoutMs;
      const pluginDataDir =
        hook.scope === 'plugin' ? pluginDataDirectory(this.options.stateDirectory, hook.pluginId) : undefined;
      const handlerType = hook.handlerType ?? 'command';
      const depthState = this.causalDepth.getStore();
      const inCausalRecursion = Boolean(depthState && (depthState.evalDepth > 0 || depthState.mcpDepth > 0));

      if (handlerType === 'mcp_tool') {
        if (HOOK_NO_MCP_EVENTS.has(input.event)) {
          events.push({
            type: 'hook.ran',
            event: input.event,
            name,
            summary: `Skipped mcp_tool hook on ${input.event}.`,
          });
          continue;
        }
        const raw = await this.runMcpHook(hook, getPayloadJson, effectiveTimeoutMs, pluginDataDir, signal);
        if (signal?.aborted) throw new FutrynError('CANCELLED');
        const outcome = this.processHookResult(
          hook,
          input,
          name,
          raw,
          canBlock,
          events,
          contexts,
          handleFailure,
          combinedContext,
        );
        if (outcome.blockedOutcome) return outcome.blockedOutcome;
        if (outcome.updatedInput && input.event === 'PreToolUse') {
          latestUpdatedInput = outcome.updatedInput;
          currentInput = {...currentInput, toolInput: latestUpdatedInput};
          payloadJson = undefined;
        }
        continue;
      }

      if (handlerType === 'http') {
        if (inCausalRecursion) {
          const blocked = handleFailure(hook, name, 'Skipped recursive HTTP hook.');
          if (blocked) return blocked;
          continue;
        }
        const effectiveHook = effectiveTimeoutMs === hook.timeoutMs ? hook : {...hook, timeoutMs: effectiveTimeoutMs};
        if (effectiveHook.async) {
          if (this.shuttingDown) continue;
          if (this.backgroundTasks.size >= MAX_CONCURRENT_ASYNC_HOOKS) {
            events.push({
              type: 'hook.ran',
              event: input.event,
              name,
              summary: 'Skipped async HTTP hook: concurrent background limit reached.',
            });
            continue;
          }
          const bgController = new AbortController();
          this.backgroundAborts.add(bgController);
          const taskPayload = getPayloadJson();
          let bgTask!: Promise<void>;
          bgTask = (async () => {
            try {
              await this.runHttpHook(
                effectiveHook,
                () => taskPayload,
                effectiveTimeoutMs,
                pluginDataDir,
                settings.sandbox,
                bgController.signal,
              );
            } catch {
              /* background HTTP hook errors must not crash the host */
            } finally {
              this.backgroundAborts.delete(bgController);
              this.backgroundTasks.delete(bgTask);
            }
          })();
          this.backgroundTasks.add(bgTask);
          events.push({
            type: 'hook.ran',
            event: input.event,
            name,
            summary: summarize(
              effectiveHook.statusMessage ? this.options.redact(effectiveHook.statusMessage) : 'Running in background',
            ),
          });
          continue;
        }
        const raw = await this.runHttpHook(
          effectiveHook,
          getPayloadJson,
          effectiveTimeoutMs,
          pluginDataDir,
          settings.sandbox,
          signal,
        );
        if (signal?.aborted) throw new FutrynError('CANCELLED');
        const outcome = this.processHookResult(
          effectiveHook,
          input,
          name,
          raw,
          canBlock,
          events,
          contexts,
          handleFailure,
          combinedContext,
        );
        if (outcome.blockedOutcome) return outcome.blockedOutcome;
        if (outcome.updatedInput && input.event === 'PreToolUse') {
          latestUpdatedInput = outcome.updatedInput;
          currentInput = {...currentInput, toolInput: latestUpdatedInput};
          payloadJson = undefined;
        }
        continue;
      }

      if (handlerType === 'prompt' || handlerType === 'agent') {
        if (HOOK_NO_MODEL_EVAL_EVENTS.has(input.event)) {
          events.push({
            type: 'hook.ran',
            event: input.event,
            name,
            summary: `Skipped ${handlerType} hook on ${input.event}.`,
          });
          continue;
        }
        const effectiveHook = effectiveTimeoutMs === hook.timeoutMs ? hook : {...hook, timeoutMs: effectiveTimeoutMs};
        const raw = await this.runModelEvalHook(
          handlerType,
          effectiveHook,
          getPayloadJson,
          effectiveTimeoutMs,
          pluginDataDir,
          signal,
        );
        if (signal?.aborted) throw new FutrynError('CANCELLED');
        const outcome = this.processHookResult(
          effectiveHook,
          input,
          name,
          raw,
          canBlock,
          events,
          contexts,
          handleFailure,
          combinedContext,
        );
        if (outcome.blockedOutcome) return outcome.blockedOutcome;
        continue;
      }

      const rawCommand = process.platform === 'win32' && hook.commandWindows ? hook.commandWindows : hook.command;
      const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
      const effectiveCommand = expandPluginDataPlaceholders(rawCommand, preparedDataDir);
      const effectiveHook =
        effectiveCommand === hook.command && effectiveTimeoutMs === hook.timeoutMs
          ? hook
          : {...hook, command: effectiveCommand, timeoutMs: effectiveTimeoutMs};

      if (inCausalRecursion) {
        const blocked = handleFailure(effectiveHook, name, 'Skipped recursive command hook.');
        if (blocked) return blocked;
        continue;
      }

      if (effectiveHook.async) {
        if (this.shuttingDown) continue;
        if (this.backgroundTasks.size >= MAX_CONCURRENT_ASYNC_HOOKS) {
          events.push({
            type: 'hook.ran',
            event: input.event,
            name,
            summary: 'Skipped async hook: concurrent background limit reached.',
          });
          continue;
        }
        this.options.beforeCommand?.();
        const bgController = new AbortController();
        this.backgroundAborts.add(bgController);
        const taskPayload = getPayloadJson();
        const taskInput = currentInput;
        let bgTask!: Promise<void>;
        bgTask = (async () => {
          try {
            if (settings.sandbox.enabled) {
              await this.runSandboxed(effectiveHook, () => taskPayload, bgController.signal);
            } else {
              await this.runDirect(effectiveHook, taskInput, taskPayload, preparedDataDir, bgController.signal);
            }
          } catch {
            /* background hook errors must not crash the host */
          } finally {
            this.backgroundAborts.delete(bgController);
            this.backgroundTasks.delete(bgTask);
          }
        })();
        this.backgroundTasks.add(bgTask);
        events.push({
          type: 'hook.ran',
          event: input.event,
          name,
          summary: summarize(
            effectiveHook.statusMessage ? this.options.redact(effectiveHook.statusMessage) : 'Running in background',
          ),
        });
        continue;
      }

      this.options.beforeCommand?.();
      const raw = settings.sandbox.enabled
        ? await this.runSandboxed(effectiveHook, getPayloadJson, signal)
        : await this.runDirect(effectiveHook, currentInput, getPayloadJson(), preparedDataDir, signal);
      if (signal?.aborted) throw new FutrynError('CANCELLED');

      const outcome = this.processHookResult(
        effectiveHook,
        input,
        name,
        raw,
        canBlock,
        events,
        contexts,
        handleFailure,
        combinedContext,
      );
      if (outcome.blockedOutcome) return outcome.blockedOutcome;
      if (outcome.updatedInput && input.event === 'PreToolUse') {
        latestUpdatedInput = outcome.updatedInput;
        currentInput = {...currentInput, toolInput: latestUpdatedInput};
        payloadJson = undefined;
      }
    }

    const combined = combinedContext();
    return {
      action: 'continue',
      ...(combined ? {additionalContext: combined} : {}),
      ...(latestUpdatedInput ? {updatedInput: latestUpdatedInput} : {}),
      events,
    };
  }

  private processHookResult(
    hook: ConfiguredHook,
    input: HookInput,
    name: string,
    raw: RawHookRun,
    canBlock: boolean,
    events: HookRanEvent[],
    contexts: string[],
    handleFailure: (hook: ConfiguredHook, name: string, reasonText: string) => HookOutcome | undefined,
    combinedContext: () => string | undefined,
  ): {blockedOutcome?: HookOutcome; updatedInput?: Record<string, unknown>} {
    if (raw.errorSummary) {
      return {blockedOutcome: handleFailure(hook, name, raw.errorSummary)};
    }

    if (raw.timedOut) {
      const seconds = Math.max(1, Math.round(hook.timeoutMs / 1000));
      return {blockedOutcome: handleFailure(hook, name, `Timed out after ${seconds}s`)};
    }

    const safeStdout = this.options.redact(raw.stdout);
    const safeStderr = this.options.redact(raw.stderr);

    if (raw.exitCode === 2) {
      const parsed = parseHookJsonOutput(safeStdout);
      const reason = clipBytes(
        parsed?.reason || safeStderr.trim() || safeStdout.trim() || `Blocked by ${input.event} hook.`,
        MAX_HOOK_REASON_BYTES,
      ).text;
      if (!canBlock) {
        events.push({
          type: 'hook.ran',
          event: input.event,
          name,
          summary: summarize(reason),
        });
        return {};
      }
      events.push({
        type: 'hook.ran',
        event: input.event,
        name,
        summary: summarize(`Blocked: ${reason}`),
        blocked: true,
      });
      const additionalContext = combinedContext();
      return {
        blockedOutcome: {
          action: 'block',
          reason,
          ...(additionalContext ? {additionalContext} : {}),
          events,
        },
      };
    }

    if (raw.exitCode === 0) {
      const trimmedStdout = safeStdout.trim();
      const parsed = parseHookJsonOutput(safeStdout);
      const isLeadingJsonPlusText =
        parsed === null && PLAIN_TEXT_CONTEXT_EVENTS.has(input.event) && isPlainTextWithLeadingJson(trimmedStdout);
      const invalidJsonIgnored =
        parsed === null &&
        trimmedStdout.length > 0 &&
        !isLeadingJsonPlusText &&
        (trimmedStdout.startsWith('{') || !PLAIN_TEXT_CONTEXT_EVENTS.has(input.event));
      if (parsed?.blocked && canBlock) {
        const reason = clipBytes(parsed.reason || `Blocked by ${input.event} hook.`, MAX_HOOK_REASON_BYTES).text;
        events.push({
          type: 'hook.ran',
          event: input.event,
          name,
          summary: summarize(`Blocked: ${reason}`),
          blocked: true,
        });
        const additionalContext = combinedContext();
        return {
          blockedOutcome: {
            action: 'block',
            reason,
            ...(additionalContext ? {additionalContext} : {}),
            events,
          },
        };
      }
      const rawAdded =
        parsed?.additionalContext ??
        (parsed === null &&
        trimmedStdout &&
        PLAIN_TEXT_CONTEXT_EVENTS.has(input.event) &&
        (!trimmedStdout.startsWith('{') || isLeadingJsonPlusText)
          ? trimmedStdout
          : undefined);
      const perHookLimit = Math.min(MAX_HOOK_CONTEXT_BYTES, hook.additionalContextLimit ?? DEFAULT_HOOK_CONTEXT_BYTES);
      const added = rawAdded ? clipBytes(rawAdded, perHookLimit).text : undefined;
      if (added) contexts.push(added);
      const okSummary = added
        ? summarize(added)
        : parsed?.blocked && parsed.reason
          ? summarize(parsed.reason)
          : invalidJsonIgnored
            ? 'Invalid JSON output ignored'
            : hook.statusMessage
              ? summarize(this.options.redact(hook.statusMessage))
              : 'ok';
      events.push({
        type: 'hook.ran',
        event: input.event,
        name,
        summary: okSummary,
      });
      return parsed?.updatedInput ? {updatedInput: parsed.updatedInput} : {};
    }

    const detail = safeStderr.trim() || safeStdout.trim();
    const failureMsg = `Exited with code ${raw.exitCode ?? 'unknown'}${detail ? `: ${detail}` : ''}`;
    return {blockedOutcome: handleFailure(hook, name, failureMsg)};
  }

  private async runMcpHook(
    hook: ConfiguredHook,
    getPayloadJson: () => string,
    timeoutMs: number,
    pluginDataDir: string | undefined,
    signal?: AbortSignal,
  ): Promise<RawHookRun> {
    const depthState = this.causalDepth.getStore() ?? {mcpDepth: 0, evalDepth: 0};
    if (depthState.mcpDepth > 0 || depthState.evalDepth > 0) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: 'Skipped recursive MCP hook.',
      };
    }
    if (!this.options.mcp || !hook.mcpServer || !hook.mcpTool) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: 'Skipped: MCP hook runtime is unavailable.',
      };
    }
    const qualified = `mcp__${hook.mcpServer}__${hook.mcpTool}`;
    if (this.options.isMcpToolDenied?.(qualified)) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: `Skipped: ${qualified} is denied by permission rules.`,
      };
    }
    const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
    const expandedInput = (expandPluginDataDeep(hook.mcpInput ?? {}, preparedDataDir) as Record<string, unknown>) ?? {};
    let eventPayload: unknown = {};
    try {
      eventPayload = JSON.parse(getPayloadJson());
    } catch {
      /* fallback empty event payload */
    }
    const args: Record<string, unknown> = {
      ...expandedInput,
      hook_event: eventPayload,
    };

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, {once: true});

    try {
      const result = await this.causalDepth.run({...depthState, mcpDepth: depthState.mcpDepth + 1}, () =>
        this.options.mcp!.callTool(hook.mcpServer!, hook.mcpTool!, args, controller.signal),
      );
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      if (timedOut) {
        return {exitCode: null, stdout: '', stderr: '', timedOut: true};
      }
      if (result.isError) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: clipBytes(result.text || 'MCP hook tool returned an error.', MAX_HOOK_OUTPUT_BYTES).text,
          timedOut: false,
        };
      }
      const stdoutRaw = result.structuredContent !== undefined ? JSON.stringify(result.structuredContent) : result.text;
      return {
        exitCode: 0,
        stdout: clipBytes(stdoutRaw, MAX_HOOK_OUTPUT_BYTES).text,
        stderr: '',
        timedOut: false,
      };
    } catch (error) {
      if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
        throw new FutrynError('CANCELLED');
      }
      if (timedOut) {
        return {exitCode: null, stdout: '', stderr: '', timedOut: true};
      }
      const message = error instanceof Error && error.message ? error.message : 'MCP hook call failed.';
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: message,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async runHttpHook(
    hook: ConfiguredHook,
    getPayloadJson: () => string,
    timeoutMs: number,
    pluginDataDir: string | undefined,
    sandbox: {enabled: boolean; allowedDomains: readonly string[]},
    signal?: AbortSignal,
  ): Promise<RawHookRun> {
    const depthState = this.causalDepth.getStore();
    if (depthState && (depthState.mcpDepth > 0 || depthState.evalDepth > 0)) {
      return {exitCode: null, stdout: '', stderr: '', timedOut: false, errorSummary: 'Skipped recursive HTTP hook.'};
    }
    const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
    const rawUrl = expandPluginDataPlaceholders(hook.httpUrl ?? hook.command, preparedDataDir).trim();
    const urlCheck = validateHookHttpUrl(rawUrl);
    if (!urlCheck.ok) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: `Blocked HTTP hook: ${urlCheck.reason}.`,
      };
    }
    const {url, loopback} = urlCheck;
    const cleanHost = url.hostname
      .replace(/^\[|\]$/g, '')
      .toLowerCase()
      .replace(/\.+$/, '');
    if (sandbox.enabled && !loopback && !domainAllowed(cleanHost, sandbox.allowedDomains)) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: `Skipped HTTP hook: host "${cleanHost}" is not in sandbox.network.allowedDomains.`,
      };
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref?.();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, {once: true});

    const resolveHost = this.options.resolveHost ?? (host => lookup(host, {all: true, verbatim: true}));
    const resolveWithSignal = async (host: string): Promise<ResolvedAddress[]> => {
      if (controller.signal.aborted) {
        throw signal?.aborted ? new FutrynError('CANCELLED') : new Error('DNS resolution timed out.');
      }
      return await new Promise<ResolvedAddress[]>((resolveDns, rejectDns) => {
        const onCancel = () => {
          rejectDns(signal?.aborted ? new FutrynError('CANCELLED') : new Error('DNS resolution timed out.'));
        };
        controller.signal.addEventListener('abort', onCancel, {once: true});
        resolveHost(host).then(
          res => {
            controller.signal.removeEventListener('abort', onCancel);
            resolveDns(res);
          },
          err => {
            controller.signal.removeEventListener('abort', onCancel);
            rejectDns(err);
          },
        );
      });
    };

    try {
      let addresses: ResolvedAddress[];
      if (loopback) {
        if (cleanHost === '127.0.0.1') {
          addresses = [{address: '127.0.0.1', family: 4}];
        } else if (cleanHost === '::1') {
          addresses = [{address: '::1', family: 6}];
        } else {
          try {
            const resolved = await resolveWithSignal(cleanHost);
            if (resolved.some(addr => addr.address !== '127.0.0.1' && addr.address !== '::1')) {
              return {
                exitCode: null,
                stdout: '',
                stderr: '',
                timedOut: false,
                errorSummary: 'Blocked HTTP hook SSRF policy (localhost resolved to non-loopback address).',
              };
            }
            addresses = resolved.length
              ? resolved
              : [
                  {address: '127.0.0.1', family: 4},
                  {address: '::1', family: 6},
                ];
          } catch (error) {
            if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
              throw new FutrynError('CANCELLED');
            }
            if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
            addresses = [
              {address: '127.0.0.1', family: 4},
              {address: '::1', family: 6},
            ];
          }
        }
      } else if (isIP(cleanHost) !== 0) {
        if (!isPublicAddress(cleanHost)) {
          return {
            exitCode: null,
            stdout: '',
            stderr: '',
            timedOut: false,
            errorSummary: 'Blocked HTTP hook SSRF policy (non-public IP).',
          };
        }
        addresses = [{address: cleanHost, family: isIP(cleanHost)}];
      } else {
        let resolved: ResolvedAddress[];
        try {
          resolved = await resolveWithSignal(cleanHost);
        } catch (error) {
          if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
            throw new FutrynError('CANCELLED');
          }
          if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
          return {
            exitCode: null,
            stdout: '',
            stderr: '',
            timedOut: false,
            errorSummary: `HTTP hook DNS resolution failed for "${cleanHost}".`,
          };
        }
        const checked = filterPublicResolvedAddresses(cleanHost, resolved);
        if (!checked.ok) {
          return {
            exitCode: null,
            stdout: '',
            stderr: '',
            timedOut: false,
            errorSummary:
              checked.reason === 'no-public'
                ? 'Blocked HTTP hook SSRF policy (no public IP address).'
                : 'Blocked HTTP hook SSRF policy (private or non-public address).',
          };
        }
        addresses = checked.addresses;
      }

      const allowSet = new Set(hook.allowedEnvVars ?? []);
      const sourceEnv = this.options.env ?? process.env;
      const headers: Record<string, string> = {};
      for (const [key, rawTemplate] of Object.entries(hook.httpHeaders ?? {})) {
        const lower = key.toLowerCase();
        if (
          lower === 'host' ||
          lower === 'content-length' ||
          lower === 'transfer-encoding' ||
          lower === 'connection' ||
          lower === 'accept-encoding'
        ) {
          continue;
        }
        const withPluginData = expandPluginDataPlaceholders(rawTemplate, preparedDataDir);
        headers[key] = expandHttpHeaderEnvVars(withPluginData, allowSet, sourceEnv);
      }

      const payloadJson = getPayloadJson();
      let lastError: unknown;
      for (const addr of addresses) {
        if (signal?.aborted) throw new FutrynError('CANCELLED');
        if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
        try {
          const response = await postJsonPinned(url, addr, headers, payloadJson, controller.signal);
          if (signal?.aborted) throw new FutrynError('CANCELLED');
          if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
          if (response.status >= 300 && response.status < 400) {
            return {
              exitCode: 1,
              stdout: '',
              stderr: `HTTP hook redirect (${response.status}) is not allowed.`,
              timedOut: false,
            };
          }
          if (response.status >= 200 && response.status < 300) {
            return {
              exitCode: 0,
              stdout: clipBytes(response.body, MAX_HOOK_OUTPUT_BYTES).text,
              stderr: '',
              timedOut: false,
            };
          }
          const detail = clipBytes(response.body.replace(/\s+/g, ' ').trim(), MAX_HOOK_ERROR_BYTES).text;
          return {
            exitCode: 1,
            stdout: '',
            stderr: `HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
            timedOut: false,
          };
        } catch (error) {
          lastError = error;
          if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
            throw new FutrynError('CANCELLED');
          }
          if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
        }
      }
      const msg = lastError instanceof Error && lastError.message ? lastError.message : 'HTTP hook request failed.';
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: msg,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async runModelEvalHook(
    kind: 'prompt' | 'agent',
    hook: ConfiguredHook,
    getPayloadJson: () => string,
    timeoutMs: number,
    pluginDataDir: string | undefined,
    signal?: AbortSignal,
  ): Promise<RawHookRun> {
    const depthState = this.causalDepth.getStore() ?? {mcpDepth: 0, evalDepth: 0};
    if (depthState.evalDepth > 0 || depthState.mcpDepth > 0) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: `Skipped recursive ${kind} hook.`,
      };
    }
    const evaluator = kind === 'prompt' ? this.options.promptEvaluator : this.options.agentEvaluator;
    if (!evaluator) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: `Skipped: ${kind} hook evaluator is unavailable.`,
      };
    }
    const payloadJson = getPayloadJson();
    const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
    const basePrompt = expandPluginDataPlaceholders(hook.promptTemplate ?? hook.command, preparedDataDir);
    const interpolatedPrompt = basePrompt.includes('$ARGUMENTS')
      ? basePrompt.replaceAll('$ARGUMENTS', payloadJson)
      : `${basePrompt}\n\nEvent JSON:\n${payloadJson}`;

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref?.();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, {once: true});

    try {
      const evaluation = await this.causalDepth.run({...depthState, evalDepth: depthState.evalDepth + 1}, () =>
        evaluator.evaluate(
          {
            prompt: interpolatedPrompt,
            eventPayloadJson: payloadJson,
            ...(hook.hookModel ? {model: hook.hookModel} : {}),
          },
          controller.signal,
        ),
      );
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
      if (evaluation.ok) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ok: true}),
          stderr: '',
          timedOut: false,
        };
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          decision: 'block',
          reason: evaluation.reason?.trim() || `Blocked by ${kind} hook.`,
        }),
        stderr: '',
        timedOut: false,
      };
    } catch (error) {
      if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
        throw new FutrynError('CANCELLED');
      }
      if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
      const message = error instanceof Error && error.message ? error.message : `${kind} hook evaluation failed.`;
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: message,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async runSandboxed(
    hook: ConfiguredHook,
    getPayloadJson: () => string,
    signal?: AbortSignal,
  ): Promise<RawHookRun> {
    const depthState = this.causalDepth.getStore();
    if (depthState && (depthState.mcpDepth > 0 || depthState.evalDepth > 0)) {
      return {exitCode: null, stdout: '', stderr: '', timedOut: false, errorSummary: 'Skipped recursive command hook.'};
    }
    const runtime = typeof this.options.commands === 'function' ? this.options.commands() : this.options.commands;
    if (!runtime) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: 'Skipped: sandbox is enabled but no sandbox runtime is available.',
      };
    }
    const availability = runtime.availability();
    if (!availability.ok) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: `Skipped: sandbox unavailable (${availability.reason}).`,
      };
    }
    const modes = runtime.capabilities?.().modes ?? ['read-only'];
    const sandboxCfg = this.options.getSandboxConfig?.() ?? DEFAULT_SANDBOX_CONFIG;
    const desired: CommandSandbox['mode'] = sandboxCfg.readOnly ? 'read-only' : 'workspace-write';
    const mode: CommandSandbox['mode'] | undefined = modes.includes(desired)
      ? desired
      : modes.includes('read-only')
        ? 'read-only'
        : undefined;
    if (!mode) {
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: 'Skipped: sandbox runtime cannot enforce a confined mode for hooks.',
      };
    }
    let stdout = '';
    let stderr = '';
    const payloadJson = getPayloadJson();
    const timeoutMs = Math.min(1_800_000, Math.max(1000, Math.round(hook.timeoutMs)));
    const sandbox: CommandSandbox = {
      mode,
      network: false,
      writableRoots: sandboxCfg.additionalDirectories,
      denyRead: sandboxCfg.denyRead,
      denyWrite: sandboxCfg.denyWrite,
    };
    const onOutput = (chunk: {stream: 'stdout' | 'stderr'; text: string}) => {
      if (chunk.stream === 'stdout') {
        if (Buffer.byteLength(stdout) < MAX_HOOK_OUTPUT_BYTES) stdout += chunk.text;
      } else if (Buffer.byteLength(stderr) < MAX_HOOK_OUTPUT_BYTES) {
        stderr += chunk.text;
      }
    };
    const runViaStdin = hasPipeStdinRuntime(runtime);
    const wrapCommand = (json: string) =>
      `printf '%s' ${shellSingleQuote(json)} | sh -c ${shellSingleQuote(hook.command)}`;
    let fallbackCommand: string | undefined;
    if (!runViaStdin) {
      fallbackCommand = wrapCommand(payloadJson);
      if (fallbackCommand.length > MAX_COMMAND_CHARS) {
        const compacted = compactSandboxPayloadJson(payloadJson, wrapCommand);
        if (!compacted) {
          return {
            exitCode: null,
            stdout: '',
            stderr: '',
            timedOut: false,
            errorSummary: 'Hook command exceeds sandbox command length limit.',
          };
        }
        fallbackCommand = wrapCommand(compacted);
      }
    }
    try {
      const outcome = runViaStdin
        ? await runtime.runWithStdin(
            {
              command: hook.command,
              cwd: this.options.workspace,
              timeoutMs,
              maxOutputBytes: MAX_HOOK_OUTPUT_BYTES,
              shell: 'sh',
              sandbox,
              onOutput,
            },
            payloadJson,
            signal,
          )
        : await runtime.run(
            {
              command: fallbackCommand!,
              cwd: this.options.workspace,
              timeoutMs,
              maxOutputBytes: MAX_HOOK_OUTPUT_BYTES,
              shell: 'sh',
              sandbox,
              onOutput,
            },
            signal,
          );
      if (outcome.kind === 'cancelled') throw new FutrynError('CANCELLED');
      if (outcome.sandboxFailed) {
        return {
          exitCode: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          errorSummary: 'Skipped: sandbox failed to launch hook.',
        };
      }
      if (!stdout && !stderr && outcome.output) stdout = outcome.output;
      return {
        exitCode: outcome.exitCode,
        stdout: clipBytes(stdout, MAX_HOOK_OUTPUT_BYTES).text,
        stderr: clipBytes(stderr, MAX_HOOK_OUTPUT_BYTES).text,
        timedOut: outcome.kind === 'timeout',
      };
    } catch (error) {
      if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
        throw new FutrynError('CANCELLED');
      }
      return {
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorSummary: 'Hook execution failed inside sandbox.',
      };
    }
  }

  private async runDirect(
    hook: ConfiguredHook,
    input: HookInput,
    payloadJson: string,
    pluginDataDir: string | undefined,
    signal?: AbortSignal,
  ): Promise<RawHookRun> {
    const depthState = this.causalDepth.getStore();
    if (depthState && (depthState.mcpDepth > 0 || depthState.evalDepth > 0)) {
      return {exitCode: null, stdout: '', stderr: '', timedOut: false, errorSummary: 'Skipped recursive command hook.'};
    }
    const shell = this.options.shell ?? (process.platform === 'win32' ? 'cmd.exe' : '/bin/sh');
    const argv =
      process.platform === 'win32' && !this.options.shell ? [shell, '/c', hook.command] : [shell, '-c', hook.command];
    const posix = process.platform !== 'win32';
    return await new Promise<RawHookRun>(resolveRun => {
      let proc: ReturnType<typeof spawn>;
      try {
        proc = spawn(argv[0]!, argv.slice(1), {
          cwd: this.options.workspace,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: sanitizeHookEnv(this.options.workspace, input, hook, pluginDataDir),
          detached: posix,
        });
      } catch {
        resolveRun({
          exitCode: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          errorSummary: 'Failed to start hook shell process.',
        });
        return;
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let stdoutEnded = !proc.stdout;
      let stderrEnded = !proc.stderr;
      let exited = false;
      let exitCode: number | null = null;
      let timedOut = false;
      let settled = false;
      let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
      let drainTimer: ReturnType<typeof setTimeout> | undefined;

      const collect = (chunks: Buffer[], totalRef: 'out' | 'err', chunk: Buffer) => {
        const current = totalRef === 'out' ? stdoutBytes : stderrBytes;
        if (current >= MAX_HOOK_OUTPUT_BYTES) return;
        const remaining = MAX_HOOK_OUTPUT_BYTES - current;
        const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
        chunks.push(slice);
        if (totalRef === 'out') stdoutBytes += slice.byteLength;
        else stderrBytes += slice.byteLength;
      };

      const killProcessTree = (sig: NodeJS.Signals) => {
        if (posix && proc.pid) {
          try {
            process.kill(-proc.pid, sig);
            return;
          } catch {
            /* fall back to direct pid */
          }
        }
        try {
          proc.kill(sig);
        } catch {
          /* already exited */
        }
      };

      const finish = (override?: RawHookRun) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(forceKillTimer);
        clearTimeout(drainTimer);
        signal?.removeEventListener('abort', onAbort);
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        if (override) {
          resolveRun(override);
          return;
        }
        if (signal?.aborted) {
          resolveRun({exitCode: null, stdout: '', stderr: '', timedOut: false, errorSummary: '__CANCELLED__'});
          return;
        }
        resolveRun({
          exitCode,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          timedOut,
        });
      };

      const maybeFinish = () => {
        if (exited && stdoutEnded && stderrEnded) finish();
      };

      const terminate = () => {
        killProcessTree('SIGTERM');
        if (!forceKillTimer) {
          forceKillTimer = setTimeout(() => {
            killProcessTree('SIGKILL');
            finish();
          }, 250);
          forceKillTimer.unref?.();
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, hook.timeoutMs);
      timer.unref?.();

      const onAbort = () => terminate();
      if (signal?.aborted) {
        onAbort();
      } else {
        signal?.addEventListener('abort', onAbort, {once: true});
      }

      proc.stdout?.on('data', (chunk: Buffer) => collect(stdoutChunks, 'out', chunk));
      proc.stderr?.on('data', (chunk: Buffer) => collect(stderrChunks, 'err', chunk));
      proc.stdout?.once('end', () => {
        stdoutEnded = true;
        maybeFinish();
      });
      proc.stderr?.once('end', () => {
        stderrEnded = true;
        maybeFinish();
      });
      proc.stdout?.once('error', () => {
        stdoutEnded = true;
        maybeFinish();
      });
      proc.stderr?.once('error', () => {
        stderrEnded = true;
        maybeFinish();
      });

      proc.once('error', () => {
        finish({
          exitCode: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          errorSummary: 'Failed to start hook shell process.',
        });
      });

      proc.once('exit', code => {
        exited = true;
        exitCode = code;
        maybeFinish();
        if (!settled && !drainTimer) {
          // Bound orphan pipe inheritance after the shell leader exits.
          drainTimer = setTimeout(() => finish(), HOOK_OUTPUT_DRAIN_MS);
          drainTimer.unref?.();
        }
      });

      if (proc.stdin) {
        proc.stdin.on('error', () => {
          /* hook closed stdin early */
        });
        try {
          proc.stdin.end(payloadJson);
        } catch {
          /* hook closed stdin early */
        }
      }
    }).then(res => {
      if (res.errorSummary === '__CANCELLED__' || signal?.aborted) {
        throw new FutrynError('CANCELLED');
      }
      return res;
    });
  }
}
