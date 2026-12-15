import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {FutrynError, type HookInput} from '@cosmew/contracts';
import {SqliteSettings, openPrivateDatabase} from '@cosmew/persistence';
import {HookExecutor, type CommandRuntime} from '@cosmew/tools';
import {HOOKS_HELP} from '../../help-text';
import {HooksManager, type PluginHooksEntry} from '../../hooks/main';
import {createCommandRuntime} from '../../permissions/commands';
import {FilePermissionSettings} from '../../permissions/main';
import {sandboxConfigFromSettings} from '../../permissions/sandbox-config';
import {PluginManager} from '../../plugins/manager/main';
import {ask} from '../../shared/input';
import {defaultStateDirectory} from '../../shared/paths';
import {
  buildDefinitionFromFlags,
  createHooksRedactor,
  invalidHooksInput,
  parseCategory,
  parseEvent,
  parseScope,
  printSnapshot,
  printTemplates,
  printTestResult,
  writeJson,
} from './hooks-cli-format';

export {HOOKS_HELP};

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
    invalidHooksInput();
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
      if (positionals.length > 1) invalidHooksInput();
      printSnapshot(manager.snapshot(), Boolean(values.all), asJson, redact);
      return;
    }

    if (command === 'templates' || command === 'search' || command === 'browse') {
      const query = positionals.slice(1).join(' ').trim() || undefined;
      if (command === 'search' && !query && !values.category && !values.event) {
        invalidHooksInput('Usage: cosmew hooks search <query> [--category CAT] [--event EVENT]');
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
        invalidHooksInput('Usage: cosmew hooks install <template-id> [--scope user|local|project] [--matcher REGEX]');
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
      if (positionals.length > 1) invalidHooksInput();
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
      if (!id || positionals.length !== 2) invalidHooksInput('Usage: cosmew hooks edit <id> --event EVENT ...');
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
      if (!id || positionals.length !== 2) invalidHooksInput(`Usage: cosmew hooks ${command} <id>`);
      const actionType = command === 'rm' ? 'remove' : command;
      const res = await manager.manage({type: actionType, id});
      if (asJson) writeJson(res, redact);
      else process.stdout.write(`${redact(res.message ?? `Hook ${actionType}d.`)}\n`);
      return;
    }

    if (command === 'validate') {
      if (positionals.length > 2) invalidHooksInput();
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
        invalidHooksInput('Usage: cosmew hooks test <id> [--live] [--tool NAME] [--input-json JSON]');
      }
      let sampleInput: Partial<HookInput> | undefined;
      if (values['input-json']) {
        try {
          const parsedInput: unknown = JSON.parse(values['input-json']);
          if (!parsedInput || typeof parsedInput !== 'object' || Array.isArray(parsedInput)) {
            invalidHooksInput('--input-json must be a JSON object.');
          }
          sampleInput = parsedInput as Partial<HookInput>;
        } catch (err) {
          if (err instanceof FutrynError) throw err;
          invalidHooksInput('--input-json is not valid JSON.');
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
      if (positionals.length > 1) invalidHooksInput();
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
          invalidHooksInput('Importing hooks non-interactively requires --yes after reviewing sources.');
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

    invalidHooksInput(`Unknown hooks subcommand "${command}". Run \`cosmew hooks --help\`.`);
  } finally {
    await hookExecutor.shutdown().catch(() => undefined);
    await runtime?.shutdown?.().catch(() => undefined);
    db.close();
  }
}
