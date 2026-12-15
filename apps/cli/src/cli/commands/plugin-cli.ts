import {parseArgs} from 'node:util';
import {FutrynError} from '@cosmew/contracts';
import {PLUGIN_HELP} from '../../help-text';
import {PluginManager} from '../../plugins/manager/main';
import {ask} from '../../shared/input';
import {defaultStateDirectory} from '../../shared/paths';
import {
  createPluginRedactor,
  formatPluginLine,
  invalidPluginInput,
  printCatalogEntries,
  printDoctorReports,
  printMarketplacesOnly,
  printSnapshot,
  writeCommandResult,
  writeJson,
} from './plugin-cli-format';

export {PLUGIN_HELP};

export async function pluginCli(argv: string[], stateDirectory?: string): Promise<void> {
  const redact = createPluginRedactor();
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: {
          json: {type: 'boolean'},
          help: {type: 'boolean', short: 'h'},
          hash: {type: 'string'},
          ref: {type: 'string'},
          branch: {type: 'string'},
          subpath: {type: 'string'},
          path: {type: 'string'},
          category: {type: 'string'},
          marketplace: {type: 'string'},
          github: {type: 'boolean'},
          from: {type: 'string'},
          all: {type: 'boolean'},
          yes: {type: 'boolean'},
        },
      });
    } catch {
      invalidPluginInput();
    }
    const {values, positionals} = parsed;
    const command = positionals[0] ?? 'list';
    if (values.help || command === 'help') {
      process.stdout.write(`Usage: cosmew plugin <command>\n\n${PLUGIN_HELP}`);
      return;
    }

    const manager = new PluginManager({
      directory: stateDirectory ?? defaultStateDirectory(),
      workspace: process.cwd(),
      redact,
    });
    const asJson = Boolean(values.json);
    const ref = (values.ref ?? values.branch)?.trim() || undefined;
    const subpath = (values.subpath ?? values.path)?.trim() || undefined;

    if (command === 'list' || command === 'status') {
      if (positionals.length > 1) invalidPluginInput();
      printSnapshot(manager.snapshot(), asJson, redact);
      return;
    }
    if (command === 'recommended' || command === 'popular') {
      if (positionals.length > 1) invalidPluginInput();
      const res = await manager.manageAsync({type: 'recommended'});
      printCatalogEntries(res.entries ?? [], res.message, asJson, redact);
      return;
    }
    if (command === 'search' || command === 'browse') {
      const query = positionals.slice(1).join(' ').trim();
      const res = await manager.manageAsync({
        type: 'search',
        query,
        ...(values.category?.trim() ? {category: values.category.trim()} : {}),
        ...(values.marketplace?.trim() ? {marketplace: values.marketplace.trim()} : {}),
        ...(values.github ? {includeGitHub: true} : {}),
      });
      printCatalogEntries(res.entries ?? [], res.message, asJson, redact);
      return;
    }
    if (command === 'doctor') {
      if (positionals.length > 2) invalidPluginInput();
      const targetId = positionals[1]?.trim() || undefined;
      const res = await manager.manageAsync({type: 'doctor', ...(targetId ? {id: targetId} : {})});
      printDoctorReports(res.doctor ?? [], asJson, redact);
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (command === 'import') {
      if (positionals.length > 1) invalidPluginInput();
      const scan = await manager.manageAsync({type: 'import-scan'});
      const sources = (scan.importSources ?? []).filter(src => !values.from || src.id === values.from);
      const candidates = sources.flatMap(src => src.candidates.filter(c => (values.all ? true : !c.alreadyInstalled)));
      if (candidates.length === 0) {
        if (asJson) writeJson({ok: true, imported: 0, importSources: sources}, redact);
        else process.stdout.write('No new plugins discovered in Claude Code, Codex, Cursor, or Gemini.\n');
        return;
      }
      if (!values.yes) {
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
          return;
        }
      }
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
          results.push({
            id: item.id,
            ok: false,
            message: error instanceof Error ? error.message : 'Import failed.',
          });
        }
      }
      if (asJson) {
        writeJson({ok: results.every(r => r.ok), results, snapshot: manager.snapshot()}, redact);
      } else {
        for (const item of results) {
          process.stdout.write(`${item.ok ? '✔' : '✖'} ${redact(item.id)}: ${redact(item.message)}\n`);
        }
      }
      if (results.some(r => !r.ok)) process.exitCode = 1;
      return;
    }
    if (command === 'reload') {
      if (positionals.length > 1) invalidPluginInput();
      const res = await manager.manageAsync({type: 'reload'});
      if (asJson) writeJson(res, redact);
      else {
        process.stdout.write(`${redact(res.message)}\n`);
        printSnapshot(res.snapshot, false, redact);
      }
      return;
    }
    if (command === 'update') {
      if (positionals.length > 2) invalidPluginInput();
      const targetId = positionals[1]?.trim() || undefined;
      const res = await manager.manageAsync({type: 'update', ...(targetId ? {id: targetId} : {})});
      if (asJson) writeJson(res, redact);
      else {
        process.stdout.write(`${redact(res.message)}\n`);
        if (res.plugin && (res.plugin.trustState === 'untrusted' || res.plugin.trustState === 'trust-changed')) {
          process.stdout.write(
            `Run \`cosmew plugin trust ${redact(res.plugin.id)} --hash ${redact(res.plugin.contentHash)}\` to approve.\n`,
          );
        }
      }
      return;
    }

    if (command === 'marketplace' || command === 'marketplaces') {
      const sub = positionals[1] ?? 'list';
      if (sub === 'list') {
        if (positionals.length > 2) invalidPluginInput();
        printMarketplacesOnly(manager.snapshot(), asJson, redact);
        return;
      }
      if (sub === 'add') {
        const source = positionals[2];
        if (!source || positionals.length !== 3) invalidPluginInput();
        const res = await manager.manageAsync({type: 'marketplace_add', source, ...(ref ? {ref} : {})});
        writeCommandResult(res, asJson, redact);
        return;
      }
      if (sub === 'remove' || sub === 'rm') {
        const name = positionals[2];
        if (!name || positionals.length !== 3) invalidPluginInput();
        const res = await manager.manageAsync({type: 'marketplace_remove', name});
        writeCommandResult(res, asJson, redact);
        return;
      }
      if (sub === 'refresh' || sub === 'update') {
        if (positionals.length > 3) invalidPluginInput();
        const name = positionals[2]?.trim() || undefined;
        const res = await manager.manageAsync({type: 'marketplace_refresh', ...(name ? {name} : {})});
        writeCommandResult(res, asJson, redact);
        return;
      }
      invalidPluginInput(`Unknown marketplace subcommand "${sub}".`);
    }

    const target = positionals[1];
    if (!target || positionals.length !== 2) invalidPluginInput();

    if (command === 'info' || command === 'get') {
      const plugin = manager.snapshot().plugins.find(p => p.id === target);
      if (!plugin) {
        const err = new FutrynError('NOT_FOUND');
        err.message = `Plugin "${target}" is not installed.`;
        throw err;
      }
      if (asJson) writeJson(plugin, redact);
      else process.stdout.write(`${formatPluginLine(plugin, redact)}\n`);
      return;
    }
    if (command === 'rollback') {
      const res = await manager.manageAsync({type: 'rollback', id: target});
      if (asJson) writeJson(res, redact);
      else {
        process.stdout.write(`${redact(res.message)}\n`);
        if (res.plugin && (res.plugin.trustState === 'untrusted' || res.plugin.trustState === 'trust-changed')) {
          process.stdout.write(
            `Run \`cosmew plugin trust ${redact(res.plugin.id)} --hash ${redact(res.plugin.contentHash)}\` to approve.\n`,
          );
        }
      }
      return;
    }
    if (command === 'install' || command === 'add') {
      const res = await manager.manageAsync({
        type: 'install',
        sourcePath: target,
        ...(ref ? {ref} : {}),
        ...(subpath ? {subpath} : {}),
      });
      if (asJson) writeJson(res, redact);
      else {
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
      return;
    }
    if (command === 'uninstall' || command === 'remove' || command === 'rm') {
      const res = await manager.manageAsync({type: 'uninstall', id: target});
      writeCommandResult(res, asJson, redact);
      return;
    }
    if (command === 'enable') {
      const res = await manager.manageAsync({type: 'enable', id: target});
      writeCommandResult(res, asJson, redact);
      return;
    }
    if (command === 'disable') {
      const res = await manager.manageAsync({type: 'disable', id: target});
      writeCommandResult(res, asJson, redact);
      return;
    }
    if (command === 'revoke' || command === 'untrust') {
      const res = await manager.manageAsync({type: 'revoke', id: target});
      writeCommandResult(res, asJson, redact);
      return;
    }
    if (command === 'trust') {
      const snapshot = manager.snapshot();
      const plugin = snapshot.plugins.find(p => p.id === target);
      if (!plugin) {
        const err = new FutrynError('NOT_FOUND');
        err.message = `Plugin "${target}" is not installed.`;
        throw err;
      }
      const hash = values.hash?.trim() || plugin.contentHash;
      const res = await manager.manageAsync({type: 'trust', id: target, hash});
      if (asJson) writeJson(res, redact);
      else {
        process.stdout.write(`${redact(res.message)}\n`);
        if (res.plugin?.counts.mcpServers) {
          process.stdout.write(
            'Note: MCP servers declared by this plugin are now eligible for connection in the next session or after `/reload-plugins`.\n',
          );
        }
      }
      return;
    }
    invalidPluginInput(`Unknown plugin subcommand "${command}".`);
  } catch (error) {
    if (error instanceof FutrynError) {
      error.message = redact(error.message);
      throw error;
    }
    const err = new FutrynError('INVALID_INPUT');
    err.message = redact(error instanceof Error ? error.message : 'Plugin command failed.');
    throw err;
  }
}
