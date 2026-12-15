import {ask} from '../../shared/input';
import type {PluginManager} from '../manager/main';
import {
  invalidPluginInput,
  printCatalogEntries,
  printMarketplacesOnly,
  writeCommandResult,
  writeJson,
  type PluginCliValues,
  type TextRedact,
} from './format';

export interface PluginCliContext {
  manager: PluginManager;
  values: PluginCliValues;
  positionals: string[];
  asJson: boolean;
  ref?: string;
  subpath?: string;
  redact: TextRedact;
}

export async function runPluginRecommended(ctx: PluginCliContext): Promise<void> {
  if (ctx.positionals.length > 1) invalidPluginInput();
  const res = await ctx.manager.manageAsync({type: 'recommended'});
  printCatalogEntries(res.entries ?? [], res.message, ctx.asJson, ctx.redact);
}

export async function runPluginSearch(ctx: PluginCliContext): Promise<void> {
  const {values, positionals, manager, asJson, redact} = ctx;
  const query = positionals.slice(1).join(' ').trim();
  const res = await manager.manageAsync({
    type: 'search',
    query,
    ...(values.category?.trim() ? {category: values.category.trim()} : {}),
    ...(values.marketplace?.trim() ? {marketplace: values.marketplace.trim()} : {}),
    ...(values.github ? {includeGitHub: true} : {}),
  });
  printCatalogEntries(res.entries ?? [], res.message, asJson, redact);
}

export async function runPluginInstall(ctx: PluginCliContext, target: string): Promise<void> {
  const {manager, ref, subpath, asJson, redact} = ctx;
  const res = await manager.manageAsync({
    type: 'install',
    sourcePath: target,
    ...(ref ? {ref} : {}),
    ...(subpath ? {subpath} : {}),
  });
  if (asJson) return writeJson(res, redact);
  process.stdout.write(`${redact(res.message)}\n`);
  if (res.plugin?.grants.length) {
    for (const grant of res.plugin.grants) {
      process.stdout.write(`  grant [${redact(grant.kind)}]: ${redact(grant.summary)}\n`);
    }
    process.stdout.write(
      `Run \`cosmew plugin trust ${redact(res.plugin.id)} --hash ${redact(res.plugin.contentHash)}\` to approve.\n`,
    );
  }
}

async function confirmPluginImport(
  candidates: Array<{origin: string; name: string; hasExecutables?: boolean}>,
  redact: TextRedact,
): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    invalidPluginInput('Importing plugins non-interactively requires --yes after reviewing sources.');
  }
  process.stdout.write(`Found ${candidates.length} plugin(s) to import:\n`);
  for (const item of candidates) {
    const execNote = item.hasExecutables ? ' [requires SHA-256 trust]' : '';
    process.stdout.write(`  - [${redact(item.origin)}] ${redact(item.name)}${execNote}\n`);
  }
  const answer = await ask(`Import ${candidates.length} plugin(s)? [y/N]`);
  if (answer.trim().toLowerCase() !== 'y') {
    process.stdout.write('Cancelled.\n');
    return false;
  }
  return true;
}

export async function runPluginImport(ctx: PluginCliContext): Promise<void> {
  const {manager, values, positionals, asJson, redact} = ctx;
  if (positionals.length > 1) invalidPluginInput();
  const scan = await manager.manageAsync({type: 'import-scan'});
  const sources = (scan.importSources ?? []).filter(src => !values.from || src.id === values.from);
  const candidates = sources.flatMap(src => src.candidates.filter(c => (values.all ? true : !c.alreadyInstalled)));
  if (candidates.length === 0) {
    if (asJson) writeJson({ok: true, imported: 0, importSources: sources}, redact);
    else process.stdout.write('No new plugins discovered in Claude Code, Codex, Cursor, or Gemini.\n');
    return;
  }
  if (!values.yes && !(await confirmPluginImport(candidates, redact))) return;

  const results: Array<{id: string; ok: boolean; message: string}> = [];
  for (const item of candidates) {
    try {
      const res = await manager.manageAsync({
        type: 'import',
        sourcePath: item.sourcePath,
        expectedId: item.id,
        ...(item.marketplace ? {marketplace: item.marketplace} : {}),
      });
      results.push({id: item.id, ok: res.ok, message: res.message});
    } catch (error) {
      results.push({id: item.id, ok: false, message: error instanceof Error ? error.message : 'Import failed.'});
    }
  }
  if (asJson) writeJson({ok: results.every(r => r.ok), results, snapshot: manager.snapshot()}, redact);
  else {
    for (const item of results) {
      process.stdout.write(`${item.ok ? '✔' : '✖'} ${redact(item.id)}: ${redact(item.message)}\n`);
    }
  }
  if (results.some(r => !r.ok)) process.exitCode = 1;
}

export async function runPluginMarketplace(ctx: PluginCliContext): Promise<void> {
  const {manager, positionals, asJson, ref, redact} = ctx;
  const sub = positionals[1] ?? 'list';
  if (sub === 'list') {
    if (positionals.length > 2) invalidPluginInput();
    printMarketplacesOnly(manager.snapshot(), asJson, redact);
    return;
  }
  if (sub === 'add') {
    const source = positionals[2];
    if (!source || positionals.length !== 3) invalidPluginInput();
    writeCommandResult(
      await manager.manageAsync({type: 'marketplace_add', source, ...(ref ? {ref} : {})}),
      asJson,
      redact,
    );
    return;
  }
  if (sub === 'remove' || sub === 'rm') {
    const name = positionals[2];
    if (!name || positionals.length !== 3) invalidPluginInput();
    writeCommandResult(await manager.manageAsync({type: 'marketplace_remove', name}), asJson, redact);
    return;
  }
  if (sub === 'refresh' || sub === 'update') {
    if (positionals.length > 3) invalidPluginInput();
    const name = positionals[2]?.trim() || undefined;
    writeCommandResult(
      await manager.manageAsync({type: 'marketplace_refresh', ...(name ? {name} : {})}),
      asJson,
      redact,
    );
    return;
  }
  invalidPluginInput(`Unknown marketplace subcommand "${sub}".`);
}
