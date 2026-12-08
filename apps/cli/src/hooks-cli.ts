import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {
  FutrynError,
  HOOK_EVENTS,
  HOOK_TEMPLATE_CATEGORIES,
  PERMISSION_SETTINGS_SCOPES,
  normalizeHookEventName,
  type HookEventName,
  type HookFailurePolicy,
  type HookHandlerDefinition,
  type HookInput,
  type HookSettingsScope,
  type HookTemplate,
  type HookTemplateCategory,
  type HookTestResult,
  type HooksManagerSnapshot,
  type ManagedHookView,
} from '@cosmew/contracts';
import {SqliteSettings, openPrivateDatabase} from '@cosmew/persistence';
import {Redactor, registerConfigSecrets, terminalText} from '@cosmew/security';
import {HookExecutor, type CommandRuntime} from '@cosmew/tools';
import {createCommandRuntime} from './bootstrap/commands';
import {redactJsonValue} from './bootstrap/headless';
import {HooksManager, type PluginHooksEntry} from './bootstrap/hooks-manager';
import {defaultStateDirectory} from './bootstrap/paths';
import {FilePermissionSettings, sandboxConfigFromSettings} from './bootstrap/permission-settings';
import {PluginManager} from './bootstrap/plugin-manager';
import {HOOKS_HELP} from './help-text';
import {ask} from './input';

export {HOOKS_HELP};

const NON_SECRET_SHELL_ENV_KEYS = new Set([
  'PWD',
  'OLDPWD',
  'SSH_AUTH_SOCK',
  'TERM_SESSION_ID',
  'DBUS_SESSION_BUS_ADDRESS',
]);

type TextRedact = (text: string) => string;

function createHooksRedactor(): TextRedact {
  const redactor = new Redactor();
  const envEntries: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && !NON_SECRET_SHELL_ENV_KEYS.has(key)) envEntries[key] = value;
  }
  registerConfigSecrets(envEntries, secret => redactor.register(secret));
  return text => terminalText(redactor.text(text));
}

function writeJson(value: unknown, redact: TextRedact): void {
  process.stdout.write(`${JSON.stringify(redactJsonValue(value, redact), null, 2)}\n`);
}

function invalid(message?: string): never {
  const err = new FutrynError('INVALID_INPUT');
  if (message) err.message = message;
  throw err;
}

function parseScope(raw: string | undefined, fallback: HookSettingsScope = 'user'): HookSettingsScope {
  if (!raw) return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (!PERMISSION_SETTINGS_SCOPES.includes(trimmed as HookSettingsScope)) {
    invalid(`Invalid scope "${raw}". Expected one of: ${PERMISSION_SETTINGS_SCOPES.join(', ')}.`);
  }
  return trimmed as HookSettingsScope;
}

function parseEvent(raw: string | undefined): HookEventName {
  if (!raw) invalid(`Missing --event. Valid events: ${HOOK_EVENTS.join(', ')}.`);
  const normalized = normalizeHookEventName(raw.trim());
  if (!normalized) invalid(`Unknown hook event "${raw}". Valid events: ${HOOK_EVENTS.join(', ')}.`);
  return normalized;
}

function parseCategory(raw: string | undefined): HookTemplateCategory | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (!HOOK_TEMPLATE_CATEGORIES.includes(lower as HookTemplateCategory)) {
    invalid(`Unknown template category "${raw}". Valid categories: ${HOOK_TEMPLATE_CATEGORIES.join(', ')}.`);
  }
  return lower as HookTemplateCategory;
}

function parsePairs(rawList: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of rawList) {
    const idx = item.indexOf('=');
    if (idx <= 0) invalid(`Invalid header "${item}". Expected Name=Value.`);
    out[item.slice(0, idx).trim()] = item.slice(idx + 1);
  }
  return out;
}

function buildDefinitionFromFlags(values: {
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
  const modes = [
    values.command ? 'command' : null,
    values.url ? 'http' : null,
    values.prompt ? 'prompt' : null,
    values.mcp ? 'mcp_tool' : null,
  ].filter(Boolean);
  if (modes.length !== 1) {
    invalid('Specify exactly one handler target: --command, --url, --prompt, or --mcp SERVER:TOOL.');
  }

  let timeout: number | undefined;
  if (values['timeout-ms'] !== undefined) {
    const ms = Number(values['timeout-ms']);
    if (!Number.isFinite(ms) || ms < 1000) invalid('--timeout-ms must be a number >= 1000.');
    timeout = Math.round(ms / 1000);
  }

  let onFailure: HookFailurePolicy | undefined;
  if (values['on-failure'] !== undefined) {
    const policy = values['on-failure'].trim().toLowerCase();
    if (policy !== 'continue' && policy !== 'block') invalid('--on-failure must be "continue" or "block".');
    onFailure = policy;
  }

  const shared = {
    ...(values.disabled ? {enabled: false} : {}),
    ...(timeout !== undefined ? {timeout} : {}),
    ...(values['status-message']?.trim() ? {statusMessage: values['status-message'].trim()} : {}),
    ...(onFailure ? {onFailure} : {}),
  };

  if (values.command) {
    return {
      type: 'command',
      command: values.command,
      ...shared,
      ...(values.async ? {async: true} : {}),
    };
  }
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
    invalid('--mcp must be formatted as SERVER:TOOL (for example github:create_issue).');
  }
  return {
    type: 'mcp_tool',
    server: rawMcp.slice(0, sepIdx).trim(),
    tool: rawMcp.slice(sepIdx + 1).trim(),
    ...shared,
  };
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

function printSnapshot(snapshot: HooksManagerSnapshot, showAll: boolean, asJson: boolean, redact: TextRedact): void {
  if (asJson) {
    writeJson(snapshot, redact);
    return;
  }
  process.stdout.write(`User hooks config: ${redact(snapshot.userConfigPath)}\n`);
  const visible = showAll
    ? snapshot.hooks
    : snapshot.hooks.filter(h => h.status === 'active' || h.status === 'plugin-active' || h.status === 'untrusted');
  if (visible.length === 0) {
    process.stdout.write(
      'No hooks configured. Run `cosmew hooks templates` to browse ready-to-use presets, or `cosmew hooks add --event ...`.\n',
    );
  } else {
    for (const hook of visible) {
      process.stdout.write(`${formatHookLine(hook, redact)}\n`);
    }
  }
  process.stdout.write(
    `Summary: ${snapshot.activeCount} active, ${snapshot.disabledCount} disabled, ${snapshot.untrustedRepoCount} untrusted repo, ${snapshot.untrustedPluginCount} untrusted plugin.\n`,
  );
  for (const diag of snapshot.diagnostics) {
    process.stdout.write(`Warning: ${redact(diag)}\n`);
  }
}

function printTemplates(templates: readonly HookTemplate[], asJson: boolean, redact: TextRedact): void {
  if (asJson) {
    writeJson(templates, redact);
    return;
  }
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

function printTestResult(result: HookTestResult, asJson: boolean, redact: TextRedact): void {
  if (asJson) {
    writeJson(result, redact);
    return;
  }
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
  for (const issue of result.issues) {
    process.stdout.write(`  [${issue.severity}] ${redact(issue.message)}\n`);
  }
}

export interface HooksCliOptions {
  stateDirectory?: string;
  workspace?: string;
  pluginHooks?: () => PluginHooksEntry[];
}

export async function hooksCli(argv: string[], cliOptions: HooksCliOptions = {}): Promise<void> {
  const redact = createHooksRedactor();
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        json: {type: 'boolean'},
        help: {type: 'boolean', short: 'h'},
        all: {type: 'boolean'},
        event: {type: 'string'},
        category: {type: 'string'},
        matcher: {type: 'string'},
        scope: {type: 'string'},
        command: {type: 'string'},
        url: {type: 'string'},
        prompt: {type: 'string'},
        mcp: {type: 'string'},
        model: {type: 'string'},
        'timeout-ms': {type: 'string'},
        async: {type: 'boolean'},
        'on-failure': {type: 'string'},
        'status-message': {type: 'string'},
        disabled: {type: 'boolean'},
        header: {type: 'string', multiple: true},
        env: {type: 'string', multiple: true},
        live: {type: 'boolean'},
        tool: {type: 'string'},
        'input-json': {type: 'string'},
        from: {type: 'string'},
        'include-workspace': {type: 'boolean'},
        yes: {type: 'boolean'},
      },
    });
  } catch {
    invalid();
  }

  const {values, positionals} = parsed;
  const command = (positionals[0] ?? 'list').toLowerCase();
  const asJson = Boolean(values.json);

  if (values.help || command === 'help') {
    process.stdout.write(`Usage: cosmew hooks <command>\n\n${HOOKS_HELP}`);
    return;
  }

  const stateDirectory = cliOptions.stateDirectory ?? defaultStateDirectory();
  const workspace = resolve(cliOptions.workspace ?? process.cwd());
  const db = openPrivateDatabase(stateDirectory);
  const settingsStore = new SqliteSettings(db);
  const permissionSettings = new FilePermissionSettings({
    workspace,
    stateDirectory,
    store: settingsStore,
  });
  let runtime: CommandRuntime | undefined;
  const hookExecutor = new HookExecutor({
    workspace,
    stateDirectory,
    getSettings: () => permissionSettings.snapshot(),
    getPermissionMode: () => 'default',
    redact,
    commands: () => {
      runtime ??= createCommandRuntime(workspace, stateDirectory);
      return runtime;
    },
    getSandboxConfig: () =>
      sandboxConfigFromSettings(permissionSettings.snapshot(), 'default', workspace, process.env.HOME ?? homedir()),
  });

  const pluginHooks =
    cliOptions.pluginHooks ??
    (() => new PluginManager({directory: stateDirectory, workspace, redact}).allPluginHooks());
  const manager = new HooksManager({
    permissionSettings,
    hookExecutor,
    workspace,
    getPermissionMode: () => 'default',
    pluginHooks,
    redact,
  });

  try {
    if (command === 'list' || command === 'status') {
      if (positionals.length > 1) invalid();
      printSnapshot(manager.snapshot(), Boolean(values.all), asJson, redact);
      return;
    }

    if (command === 'templates' || command === 'search' || command === 'browse') {
      const query = positionals.slice(1).join(' ').trim() || undefined;
      if (command === 'search' && !query && !values.category && !values.event) {
        invalid('Usage: cosmew hooks search <query> [--category CAT] [--event EVENT]');
      }
      const category = parseCategory(values.category);
      const event = values.event ? parseEvent(values.event) : undefined;
      const res = await manager.manage({type: 'templates', query, category, event});
      printTemplates(res.templates ?? [], asJson, redact);
      return;
    }

    if (command === 'install') {
      const templateId = positionals[1]?.trim();
      if (!templateId || positionals.length !== 2) {
        invalid('Usage: cosmew hooks install <template-id> [--scope user|local|project] [--matcher REGEX]');
      }
      const listed = await manager.manage({type: 'templates'});
      const template = (listed.templates ?? []).find(item => item.id === templateId);
      if (!template) {
        const err = new FutrynError('NOT_FOUND');
        err.message = `Unknown hook template "${templateId}". Run \`cosmew hooks templates\` to list available templates.`;
        throw err;
      }
      const scope = parseScope(values.scope, 'user');
      const matcher = values.matcher?.trim() || template.matcher;
      const res = await manager.manage({
        type: 'add',
        scope,
        event: template.event,
        ...(matcher ? {matcher} : {}),
        definition: template.definition,
      });
      if (asJson) writeJson(res, redact);
      else process.stdout.write(`${redact(res.message ?? `Installed hook template "${templateId}".`)}\n`);
      return;
    }

    if (command === 'add') {
      if (positionals.length > 1) invalid();
      const scope = parseScope(values.scope, 'user');
      const event = parseEvent(values.event);
      const definition = buildDefinitionFromFlags(values);
      const res = await manager.manage({
        type: 'add',
        scope,
        event,
        ...(values.matcher?.trim() ? {matcher: values.matcher.trim()} : {}),
        definition,
      });
      if (asJson) writeJson(res, redact);
      else process.stdout.write(`${redact(res.message ?? 'Hook added.')}\n`);
      return;
    }

    if (command === 'edit') {
      const id = positionals[1]?.trim();
      if (!id || positionals.length !== 2) invalid('Usage: cosmew hooks edit <id> --event EVENT ...');
      const event = parseEvent(values.event);
      const definition = buildDefinitionFromFlags(values);
      const scope = values.scope ? parseScope(values.scope) : undefined;
      const res = await manager.manage({
        type: 'edit',
        id,
        event,
        ...(values.matcher?.trim() ? {matcher: values.matcher.trim()} : {}),
        definition,
        ...(scope ? {scope} : {}),
      });
      if (asJson) writeJson(res, redact);
      else process.stdout.write(`${redact(res.message ?? 'Hook updated.')}\n`);
      return;
    }

    if (command === 'enable' || command === 'disable' || command === 'remove' || command === 'rm') {
      const id = positionals[1]?.trim();
      if (!id || positionals.length !== 2) invalid(`Usage: cosmew hooks ${command} <id>`);
      const actionType = command === 'rm' ? 'remove' : command;
      const res = await manager.manage({type: actionType, id});
      if (asJson) writeJson(res, redact);
      else process.stdout.write(`${redact(res.message ?? `Hook ${actionType}d.`)}\n`);
      return;
    }

    if (command === 'validate') {
      if (positionals.length > 2) invalid();
      const id = positionals[1]?.trim() || undefined;
      const res = await manager.manage({type: 'validate', ...(id ? {id} : {})});
      if (asJson) {
        writeJson(res, redact);
      } else if (!res.issues?.length) {
        process.stdout.write('All configured hooks passed validation.\n');
      } else {
        for (const issue of res.issues) {
          process.stdout.write(
            `[${issue.severity}]${issue.hookId ? ` (${redact(issue.hookId)})` : ''} ${redact(issue.message)}\n`,
          );
        }
      }
      if (!res.ok) process.exitCode = 1;
      return;
    }

    if (command === 'test') {
      const id = positionals[1]?.trim();
      if (!id || positionals.length !== 2) {
        invalid('Usage: cosmew hooks test <id> [--live] [--tool NAME] [--input-json JSON]');
      }
      let sampleInput: Partial<HookInput> | undefined;
      if (values['input-json']) {
        try {
          const parsedInput: unknown = JSON.parse(values['input-json']);
          if (!parsedInput || typeof parsedInput !== 'object' || Array.isArray(parsedInput)) {
            invalid('--input-json must be a JSON object.');
          }
          sampleInput = parsedInput as Partial<HookInput>;
        } catch (err) {
          if (err instanceof FutrynError) throw err;
          invalid('--input-json is not valid JSON.');
        }
      }
      if (values.tool?.trim()) {
        sampleInput = {...sampleInput, toolName: values.tool.trim()};
      }
      const res = await manager.manage({
        type: 'test',
        id,
        live: Boolean(values.live),
        ...(sampleInput ? {sampleInput} : {}),
      });
      if (res.testResult) printTestResult(res.testResult, asJson, redact);
      else if (asJson) writeJson(res, redact);
      if (!res.ok) process.exitCode = 1;
      return;
    }

    if (command === 'import') {
      if (positionals.length > 1) invalid();
      const includeWorkspace = Boolean(values['include-workspace'] || values.from === 'claude-project');
      const scan = await manager.manage({type: 'import-scan', includeWorkspace});
      const sources = (scan.importSources ?? []).filter(src => !values.from || src.id === values.from);
      const candidates = sources.flatMap(src => src.candidates.filter(c => !c.alreadyConfigured));
      if (candidates.length === 0) {
        if (asJson) writeJson({ok: true, imported: 0, sources}, redact);
        else process.stdout.write('No new hooks found to import.\n');
        return;
      }
      const scope = parseScope(values.scope, 'user');
      if (!values.yes) {
        if (!process.stdin.isTTY || !process.stdout.isTTY) {
          invalid('Importing hooks non-interactively requires --yes after reviewing sources.');
        }
        process.stdout.write(`Found ${candidates.length} hook(s) to import into ${scope} settings:\n`);
        for (const item of candidates) {
          const warn = item.untrustedWorkspace ? ' [UNTRUSTED WORKSPACE]' : '';
          process.stdout.write(
            `  - [${redact(item.origin)}]${warn} ${item.event}${item.matcher ? `(${redact(item.matcher)})` : ''}: ${redact(item.summary)}\n`,
          );
        }
        const answer = await ask(`Import ${candidates.length} hook(s) into ${scope} settings? [y/N]`);
        if (answer.trim().toLowerCase() !== 'y') {
          process.stdout.write('Cancelled.\n');
          return;
        }
      }
      const imported = await manager.manage({
        type: 'import',
        scope,
        items: candidates.map(c => ({
          event: c.event,
          ...(c.matcher ? {matcher: c.matcher} : {}),
          definition: c.definition,
        })),
      });
      if (asJson) writeJson(imported, redact);
      else process.stdout.write(`${redact(imported.message ?? 'Hooks imported.')}\n`);
      return;
    }

    invalid(`Unknown hooks subcommand "${command}". Run \`cosmew hooks --help\`.`);
  } finally {
    await hookExecutor.shutdown().catch(() => undefined);
    await runtime?.shutdown?.().catch(() => undefined);
    db.close();
  }
}
