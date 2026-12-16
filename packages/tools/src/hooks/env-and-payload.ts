import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import type {ConfiguredHook, HookInput} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS} from '@cosmew/security';
import {isInjectedNodeEnv} from '../exec/node-env';
import {clipBytes} from '../limits';
import {MAX_HOOK_REASON_BYTES, MAX_HOOK_SUMMARY_CHARS, MAX_HOOK_TOOL_RESULT_BYTES} from './types';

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

export function shellSingleQuote(value: string): string {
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

export function compactSandboxPayloadJson(rawJson: string, wrap: (json: string) => string): string | null {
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

export function pluginDataDirectory(
  stateDirectory: string | undefined,
  pluginId: string | undefined,
): string | undefined {
  if (!stateDirectory || !pluginId) return undefined;
  return join(stateDirectory, 'plugin-data', pluginId);
}

export function ensurePluginDataDirectory(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  try {
    mkdirSync(dir, {recursive: true, mode: 0o700});
  } catch {
    /* tạo thư mục theo cơ chế cố gắng hết sức */
  }
  return dir;
}

export function expandPluginDataPlaceholders(text: string, pluginDataDir: string | undefined): string {
  if (!pluginDataDir) return text;
  return text
    .replaceAll('${PLUGIN_DATA}', pluginDataDir)
    .replaceAll('${CLAUDE_PLUGIN_DATA}', pluginDataDir)
    .replaceAll('${CODEX_PLUGIN_DATA}', pluginDataDir)
    .replaceAll('${COSMEW_PLUGIN_DATA}', pluginDataDir);
}

export function expandPluginDataDeep(value: unknown, pluginDataDir: string | undefined, depth = 0): unknown {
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

export function buildSandboxedHookEnv(
  workspace: string,
  input: HookInput,
  hook: ConfiguredHook,
  pluginDataDir: string | undefined,
): Record<string, string> {
  const env: Record<string, string> = {
    COSMEW_HOOK_EVENT: input.event,
    COSMEW_PROJECT_DIR: workspace,
    CLAUDE_PROJECT_DIR: workspace,
    CODEX_PROJECT_DIR: workspace,
  };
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

export function formatPosixEnvExports(env: Record<string, string>): string {
  const assignments: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key) || value.includes('\u0000')) continue;
    assignments.push(`${key}=${shellSingleQuote(value)}`);
  }
  return assignments.join(' ');
}

export function sanitizeHookEnv(
  workspace: string,
  input: HookInput,
  hook: ConfiguredHook,
  pluginDataDir: string | undefined,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  const dropNodeEnv = isInjectedNodeEnv(sourceEnv);
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof value !== 'string') continue;
    if (key === 'NODE_ENV' && dropNodeEnv) continue;
    if (SENSITIVE_ENV_PATTERN.test(key)) continue;
    if (SAFE_ENV_EXACT.has(key) || key.startsWith('LC_') || key.startsWith('XDG_')) {
      env[key] = value;
    }
  }
  return {...env, ...buildSandboxedHookEnv(workspace, input, hook, pluginDataDir)};
}

export function redactPayloadValue(value: unknown, redact: (text: string) => string, depth = 0): unknown {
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

export function buildHookPayloadJson(workspace: string, input: HookInput, redact: (text: string) => string): string {
  const payload: Record<string, unknown> = {
    hook_event_name: input.event,
    cwd: redact(input.cwd ?? workspace),
    ...(input.sessionId ? {session_id: input.sessionId} : {}),
    ...(input.turnId ? {turn_id: input.turnId} : {}),
    ...(input.model ? {model: redact(input.model)} : {}),
    ...(input.providerId ? {provider_id: redact(input.providerId)} : {}),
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

export function hookDisplayName(hook: ConfiguredHook): string {
  const cmd = hook.command.replace(/\s+/g, ' ').trim();
  const head = cmd.length > 48 ? cmd.slice(0, 45) + '...' : cmd;
  return `${hook.scope}:${hook.matcher ? `${hook.matcher}:` : ''}${head}`;
}

export function summarize(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_HOOK_SUMMARY_CHARS ? oneLine.slice(0, MAX_HOOK_SUMMARY_CHARS - 3) + '...' : oneLine;
}
