import {
  FutrynError,
  HOOK_EVENTS,
  HOOK_TEMPLATE_CATEGORIES,
  PERMISSION_SETTINGS_SCOPES,
  normalizeHookEventName,
  type HookEventName,
  type HookFailurePolicy,
  type HookHandlerDefinition,
  type HookSettingsScope,
  type HookTemplate,
  type HookTemplateCategory,
  type HookTestResult,
  type HooksManagerSnapshot,
  type ManagedHookView,
} from '@cosmew/contracts';
import {Redactor, registerConfigSecrets, terminalText} from '@cosmew/security';
import {redactJsonValue} from '../../shared/redact-json';

const NON_SECRET_SHELL_ENV_KEYS = new Set([
  'PWD',
  'OLDPWD',
  'SSH_AUTH_SOCK',
  'TERM_SESSION_ID',
  'DBUS_SESSION_BUS_ADDRESS',
]);

export type TextRedact = (text: string) => string;

export function createHooksRedactor(): TextRedact {
  const redactor = new Redactor();
  const envEntries: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && !NON_SECRET_SHELL_ENV_KEYS.has(key)) envEntries[key] = value;
  }
  registerConfigSecrets(envEntries, secret => redactor.register(secret));
  return text => terminalText(redactor.text(text));
}

export function writeJson(value: unknown, redact: TextRedact): void {
  process.stdout.write(`${JSON.stringify(redactJsonValue(value, redact), null, 2)}\n`);
}

export function writeHookResult(res: {message?: string}, fallback: string, asJson: boolean, redact: TextRedact): void {
  if (asJson) writeJson(res, redact);
  else process.stdout.write(`${redact(res.message ?? fallback)}\n`);
}

export function invalidHooksInput(message?: string): never {
  const err = new FutrynError('INVALID_INPUT');
  if (message) err.message = message;
  throw err;
}

export function parseScope(raw: string | undefined, fallback: HookSettingsScope = 'user'): HookSettingsScope {
  if (!raw) return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (!PERMISSION_SETTINGS_SCOPES.includes(trimmed as HookSettingsScope)) {
    invalidHooksInput(`Invalid scope "${raw}". Expected one of: ${PERMISSION_SETTINGS_SCOPES.join(', ')}.`);
  }
  return trimmed as HookSettingsScope;
}

export function parseEvent(raw: string | undefined): HookEventName {
  if (!raw) invalidHooksInput(`Missing --event. Valid events: ${HOOK_EVENTS.join(', ')}.`);
  const normalized = normalizeHookEventName(raw.trim());
  if (!normalized) invalidHooksInput(`Unknown hook event "${raw}". Valid events: ${HOOK_EVENTS.join(', ')}.`);
  return normalized;
}

export function parseCategory(raw: string | undefined): HookTemplateCategory | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (!HOOK_TEMPLATE_CATEGORIES.includes(lower as HookTemplateCategory)) {
    invalidHooksInput(`Unknown template category "${raw}". Valid categories: ${HOOK_TEMPLATE_CATEGORIES.join(', ')}.`);
  }
  return lower as HookTemplateCategory;
}

function parsePairs(rawList: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of rawList) {
    const idx = item.indexOf('=');
    if (idx <= 0) invalidHooksInput(`Invalid header "${item}". Expected Name=Value.`);
    out[item.slice(0, idx).trim()] = item.slice(idx + 1);
  }
  return out;
}

function parseTimeoutSeconds(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms < 1000) invalidHooksInput('--timeout-ms must be a number >= 1000.');
  return Math.round(ms / 1000);
}

function parseOnFailure(raw: string | undefined): HookFailurePolicy | undefined {
  if (raw === undefined) return undefined;
  const policy = raw.trim().toLowerCase();
  if (policy !== 'continue' && policy !== 'block') invalidHooksInput('--on-failure must be "continue" or "block".');
  return policy;
}

export function buildDefinitionFromFlags(values: {
  command?: string;
  url?: string;
  prompt?: string;
  mcp?: string;
  model?: string;
  'timeout-ms'?: string;
  async?: boolean;
  'on-failure'?: string;
  'status-message'?: string;
  disabled?: boolean;
  header?: string[];
  env?: string[];
}): HookHandlerDefinition {
  const modeCount = [values.command, values.url, values.prompt, values.mcp].filter(Boolean).length;
  if (modeCount !== 1) {
    invalidHooksInput('Specify exactly one handler target: --command, --url, --prompt, or --mcp SERVER:TOOL.');
  }
  const timeout = parseTimeoutSeconds(values['timeout-ms']);
  const onFailure = parseOnFailure(values['on-failure']);
  const shared = {
    ...(values.disabled ? {enabled: false} : {}),
    ...(timeout !== undefined ? {timeout} : {}),
    ...(values['status-message']?.trim() ? {statusMessage: values['status-message'].trim()} : {}),
    ...(onFailure ? {onFailure} : {}),
  };

  if (values.command)
    return {type: 'command', command: values.command, ...shared, ...(values.async ? {async: true} : {})};
  if (values.url) {
    const headers = values.header?.length ? parsePairs(values.header) : undefined;
    const allowedEnvVars = values.env?.length
      ? values.env.flatMap(item => item.split(',').map(v => v.trim())).filter(Boolean)
      : undefined;
    return {
      type: 'http',
      url: values.url,
      ...shared,
      ...(headers ? {headers} : {}),
      ...(allowedEnvVars?.length ? {allowedEnvVars} : {}),
      ...(values.async ? {async: true} : {}),
    };
  }
  if (values.prompt) {
    return {
      type: 'prompt',
      prompt: values.prompt,
      ...shared,
      ...(values.model?.trim() ? {model: values.model.trim()} : {}),
    };
  }
  const rawMcp = values.mcp!;
  const sepIdx = rawMcp.indexOf(':') >= 0 ? rawMcp.indexOf(':') : rawMcp.indexOf('/');
  if (sepIdx <= 0 || sepIdx >= rawMcp.length - 1) {
    invalidHooksInput('--mcp must be formatted as SERVER:TOOL (for example github:create_issue).');
  }
  return {type: 'mcp_tool', server: rawMcp.slice(0, sepIdx).trim(), tool: rawMcp.slice(sepIdx + 1).trim(), ...shared};
}

function formatHookLine(hook: ManagedHookView, redact: TextRedact): string {
  const icon =
    hook.status === 'active' || hook.status === 'plugin-active'
      ? '●'
      : hook.status === 'disabled' || hook.status === 'plugin-disabled'
        ? '◯'
        : '⚠';
  const matcher = hook.matcher ? `(${redact(hook.matcher)})` : '';
  const flags = hook.flags.length ? ` [${hook.flags.map(redact).join(', ')}]` : '';
  const origin = hook.pluginId ? `plugin:${redact(hook.pluginId)}` : hook.scope;
  const line1 = `${icon} ${redact(hook.id)} · [${origin}] ${hook.event}${matcher} · ${hook.status}${flags}`;
  const line2 = `  ${hook.handlerType}: ${redact(hook.command)} (${Math.round(hook.timeoutMs / 1000)}s)`;
  return `${line1}\n${line2}`;
}

export function printSnapshot(
  snapshot: HooksManagerSnapshot,
  showAll: boolean,
  asJson: boolean,
  redact: TextRedact,
): void {
  if (asJson) return writeJson(snapshot, redact);
  process.stdout.write(`User hooks config: ${redact(snapshot.userConfigPath)}\n`);
  const visible = showAll
    ? snapshot.hooks
    : snapshot.hooks.filter(h => h.status === 'active' || h.status === 'plugin-active' || h.status === 'untrusted');
  if (visible.length === 0) {
    process.stdout.write(
      'No hooks configured. Run `cosmew hooks templates` to browse ready-to-use presets, or `cosmew hooks add --event ...`.\n',
    );
  } else {
    for (const hook of visible) process.stdout.write(`${formatHookLine(hook, redact)}\n`);
  }
  process.stdout.write(
    `Summary: ${snapshot.activeCount} active, ${snapshot.disabledCount} disabled, ${snapshot.untrustedRepoCount} untrusted repo, ${snapshot.untrustedPluginCount} untrusted plugin.\n`,
  );
  for (const diag of snapshot.diagnostics) process.stdout.write(`Warning: ${redact(diag)}\n`);
}

export function printTemplates(templates: readonly HookTemplate[], asJson: boolean, redact: TextRedact): void {
  if (asJson) return writeJson(templates, redact);
  if (templates.length === 0) {
    process.stdout.write('No hook templates matched your query.\n');
    return;
  }
  for (const tpl of templates) {
    const installedBadge = tpl.installed ? ' [installed]' : '';
    const matcher = tpl.matcher ? `(${redact(tpl.matcher)})` : '';
    process.stdout.write(
      `${redact(tpl.id)} [${tpl.category}] · ${tpl.event}${matcher}${installedBadge}\n  ${redact(tpl.name)} — ${redact(tpl.description)}\n`,
    );
  }
  process.stdout.write('\nInstall a template: cosmew hooks install <template-id> [--scope user|local]\n');
}

export function printTestResult(result: HookTestResult, asJson: boolean, redact: TextRedact): void {
  if (asJson) return writeJson(result, redact);
  process.stdout.write(`Mode: ${result.mode}${result.sandboxed ? ' (sandboxed)' : ''}\n`);
  process.stdout.write(`Matcher: ${result.matched ? 'MATCHED' : 'NOT MATCHED'} (${redact(result.matchReason)})\n`);
  process.stdout.write(`Valid: ${result.valid ? 'yes' : 'no'}\n`);
  if (result.executed) {
    const verdict = result.blocked ? `BLOCKED${result.reason ? ` (${redact(result.reason)})` : ''}` : 'ALLOWED';
    process.stdout.write(`Execution: ${verdict} · exit=${result.exitCode ?? 'n/a'} · ${result.durationMs ?? 0}ms\n`);
  }
  if (result.additionalContext) process.stdout.write(`Additional context: ${redact(result.additionalContext)}\n`);
  if (result.stdout) process.stdout.write(`Stdout:\n${redact(result.stdout)}\n`);
  if (result.stderr) process.stdout.write(`Stderr:\n${redact(result.stderr)}\n`);
  for (const issue of result.issues) process.stdout.write(`  [${issue.severity}] ${redact(issue.message)}\n`);
}
