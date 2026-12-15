import {parseArgs} from 'node:util';
import {FutrynError, type HookInput, type HookSettingsScope} from '@cosmew/contracts';
import {ask} from '../../shared/input';
import type {HooksManager} from '../main';
import {
  buildDefinitionFromFlags,
  invalidHooksInput,
  parseCategory,
  parseEvent,
  parseScope,
  printSnapshot,
  printTemplates,
  printTestResult,
  writeHookResult,
  writeJson,
  type TextRedact,
} from './format';

const HOOKS_CLI_OPTIONS = {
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
} as const;

export type HooksCliValues = ReturnType<typeof parseHooksCliArgs>['values'];

export interface HooksCliContext {
  manager: HooksManager;
  values: HooksCliValues;
  positionals: string[];
  command: string;
  asJson: boolean;
  redact: TextRedact;
}

export function parseHooksCliArgs(argv: string[]) {
  try {
    return parseArgs({args: argv, allowPositionals: true, strict: true, options: HOOKS_CLI_OPTIONS});
  } catch {
    invalidHooksInput();
  }
}

export function runHooksList(ctx: HooksCliContext): void {
  if (ctx.positionals.length > 1) invalidHooksInput();
  printSnapshot(ctx.manager.snapshot(), Boolean(ctx.values.all), ctx.asJson, ctx.redact);
}

export async function runHooksTemplates(ctx: HooksCliContext): Promise<void> {
  const {manager, values, positionals, command, asJson, redact} = ctx;
  const query = positionals.slice(1).join(' ').trim() || undefined;
  if (command === 'search' && !query && !values.category && !values.event) {
    invalidHooksInput('Usage: cosmew hooks search <query> [--category CAT] [--event EVENT]');
  }
  const category = parseCategory(values.category);
  const event = values.event ? parseEvent(values.event) : undefined;
  const res = await manager.manage({type: 'templates', query, category, event});
  printTemplates(res.templates ?? [], asJson, redact);
}

export async function runHooksInstall(ctx: HooksCliContext): Promise<void> {
  const {manager, values, positionals, asJson, redact} = ctx;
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
  writeHookResult(res, `Installed hook template "${templateId}".`, asJson, redact);
}

export async function runHooksAdd(ctx: HooksCliContext): Promise<void> {
  const {manager, values, positionals, asJson, redact} = ctx;
  if (positionals.length > 1) invalidHooksInput();
  const res = await manager.manage({
    type: 'add',
    scope: parseScope(values.scope, 'user'),
    event: parseEvent(values.event),
    ...(values.matcher?.trim() ? {matcher: values.matcher.trim()} : {}),
    definition: buildDefinitionFromFlags(values),
  });
  writeHookResult(res, 'Hook added.', asJson, redact);
}

export async function runHooksEdit(ctx: HooksCliContext): Promise<void> {
  const {manager, values, positionals, asJson, redact} = ctx;
  const id = positionals[1]?.trim();
  if (!id || positionals.length !== 2) invalidHooksInput('Usage: cosmew hooks edit <id> --event EVENT ...');
  const scope = values.scope ? parseScope(values.scope) : undefined;
  const res = await manager.manage({
    type: 'edit',
    id,
    event: parseEvent(values.event),
    ...(values.matcher?.trim() ? {matcher: values.matcher.trim()} : {}),
    definition: buildDefinitionFromFlags(values),
    ...(scope ? {scope} : {}),
  });
  writeHookResult(res, 'Hook updated.', asJson, redact);
}

export async function runHooksToggle(ctx: HooksCliContext): Promise<void> {
  const {manager, positionals, command, asJson, redact} = ctx;
  const id = positionals[1]?.trim();
  if (!id || positionals.length !== 2) invalidHooksInput(`Usage: cosmew hooks ${command} <id>`);
  const actionType = (command === 'rm' ? 'remove' : command) as 'enable' | 'disable' | 'remove';
  const res = await manager.manage({type: actionType, id});
  writeHookResult(res, `Hook ${actionType}d.`, asJson, redact);
}

export async function runHooksValidate(ctx: HooksCliContext): Promise<void> {
  const {manager, positionals, asJson, redact} = ctx;
  if (positionals.length > 2) invalidHooksInput();
  const id = positionals[1]?.trim() || undefined;
  const res = await manager.manage({type: 'validate', ...(id ? {id} : {})});
  if (asJson) writeJson(res, redact);
  else if (!res.issues?.length) process.stdout.write('All configured hooks passed validation.\n');
  else {
    for (const issue of res.issues) {
      process.stdout.write(
        `[${issue.severity}]${issue.hookId ? ` (${redact(issue.hookId)})` : ''} ${redact(issue.message)}\n`,
      );
    }
  }
  if (!res.ok) process.exitCode = 1;
}

function parseSampleInput(values: HooksCliValues): Partial<HookInput> | undefined {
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
  if (values.tool?.trim()) sampleInput = {...sampleInput, toolName: values.tool.trim()};
  return sampleInput;
}

export async function runHooksTest(ctx: HooksCliContext): Promise<void> {
  const {manager, values, positionals, asJson, redact} = ctx;
  const id = positionals[1]?.trim();
  if (!id || positionals.length !== 2) {
    invalidHooksInput('Usage: cosmew hooks test <id> [--live] [--tool NAME] [--input-json JSON]');
  }
  const sampleInput = parseSampleInput(values);
  const res = await manager.manage({
    type: 'test',
    id,
    live: Boolean(values.live),
    ...(sampleInput ? {sampleInput} : {}),
  });
  if (res.testResult) printTestResult(res.testResult, asJson, redact);
  else if (asJson) writeJson(res, redact);
  if (!res.ok) process.exitCode = 1;
}

async function confirmHooksImport(
  candidates: Array<{origin: string; untrustedWorkspace?: boolean; event: string; matcher?: string; summary: string}>,
  scope: HookSettingsScope,
  redact: TextRedact,
): Promise<boolean> {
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
    return false;
  }
  return true;
}

export async function runHooksImport(ctx: HooksCliContext): Promise<void> {
  const {manager, values, positionals, asJson, redact} = ctx;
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
  if (!values.yes && !(await confirmHooksImport(candidates, scope, redact))) return;

  const imported = await manager.manage({
    type: 'import',
    scope,
    items: candidates.map(c => ({
      event: c.event,
      ...(c.matcher ? {matcher: c.matcher} : {}),
      definition: c.definition,
    })),
  });
  writeHookResult(imported, 'Hooks imported.', asJson, redact);
}
