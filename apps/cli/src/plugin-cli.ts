import {parseArgs} from 'node:util';
import {
  FutrynError,
  type InstalledPluginView,
  type PluginCatalogItem,
  type PluginDoctorReport,
  type PluginSnapshot,
} from '@cosmew/contracts';
import {Redactor, registerConfigSecrets, terminalText} from '@cosmew/security';
import {redactJsonValue} from './bootstrap/headless';
import {defaultStateDirectory} from './bootstrap/paths';
import {PluginManager} from './bootstrap/plugin-manager';
import {PLUGIN_HELP} from './help-text';
import {ask} from './input';

export {PLUGIN_HELP};

const NON_SECRET_SHELL_ENV_KEYS = new Set([
  'PWD',
  'OLDPWD',
  'SSH_AUTH_SOCK',
  'TERM_SESSION_ID',
  'DBUS_SESSION_BUS_ADDRESS',
]);

type TextRedact = (text: string) => string;

function createPluginRedactor(): TextRedact {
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

function writeCommandResult(res: {message: string}, asJson: boolean, redact: TextRedact): void {
  if (asJson) writeJson(res, redact);
  else process.stdout.write(`${redact(res.message)}\n`);
}

function invalid(message?: string): never {
  const err = new FutrynError('INVALID_INPUT');
  if (message) err.message = message;
  throw err;
}

function formatSourceBadge(plugin: InstalledPluginView, redact: TextRedact): string {
  const src = plugin.source;
  if (!src) return '';
  if (src.kind === 'marketplace') {
    return ` · @${redact(src.marketplace)}${src.commitSha ? `#${redact(src.commitSha.slice(0, 7))}` : ''}`;
  }
  if (src.kind === 'git') {
    return ` · git:${redact(src.url)}${src.subpath ? `/${redact(src.subpath)}` : ''}${src.commitSha ? `#${redact(src.commitSha.slice(0, 7))}` : ''}`;
  }
  if (src.kind === 'npm') {
    return ` · npm:${redact(src.packageName)}@${redact(src.version)}`;
  }
  return '';
}

function formatPluginLine(plugin: InstalledPluginView, redact: TextRedact): string {
  const state = plugin.enabled ? 'enabled' : 'disabled';
  const trust =
    plugin.trustState === 'no-exec'
      ? 'text-only'
      : plugin.trustState === 'trusted'
        ? 'trusted'
        : plugin.trustState === 'trust-changed'
          ? 'TRUST-CHANGED'
          : 'UNTRUSTED';
  const assets = [
    plugin.counts.skills ? `${plugin.counts.skills} skills` : '',
    plugin.counts.commands ? `${plugin.counts.commands} cmds` : '',
    plugin.counts.agents ? `${plugin.counts.agents} agents` : '',
    plugin.counts.hooks ? `${plugin.counts.hooks} hooks` : '',
    plugin.counts.mcpServers ? `${plugin.counts.mcpServers} mcp` : '',
    plugin.counts.lspServers ? `${plugin.counts.lspServers} lsp` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const hash = plugin.contentHash ? redact(plugin.contentHash.slice(0, 12)) : 'invalid';
  const fmt = plugin.format ? ` · ${redact(plugin.format)}` : '';
  const rb = plugin.rollbackCount ? ` · ${plugin.rollbackCount} rollback` : '';
  const lines = [
    `${redact(plugin.id)}@${redact(plugin.version)} [${state} · ${trust}${fmt}${rb}] (${assets || 'empty'}) sha256:${hash}${formatSourceBadge(plugin, redact)}`,
  ];
  if (plugin.description) lines.push(`  ${redact(plugin.description)}`);
  for (const grant of plugin.grants) {
    lines.push(`  grant [${redact(grant.kind)}]: ${redact(grant.summary)}`);
  }
  for (const diag of plugin.diagnostics) {
    lines.push(`  ! ${redact(diag)}`);
  }
  return lines.join('\n');
}

function printSnapshot(snapshot: PluginSnapshot, json: boolean, redact: TextRedact): void {
  if (json) {
    writeJson(snapshot, redact);
    return;
  }
  process.stdout.write(`Plugins directory: ${redact(snapshot.directory)}\n`);
  if (snapshot.plugins.length === 0) {
    process.stdout.write(
      'No plugins installed. Run `cosmew plugin recommended` or `cosmew plugin search <query>` to discover plugins.\n',
    );
  } else {
    for (const plugin of snapshot.plugins) {
      process.stdout.write(`${formatPluginLine(plugin, redact)}\n`);
    }
  }
  if (snapshot.marketplaces?.length) {
    process.stdout.write(`\nMarketplaces (${snapshot.marketplaces.length}):\n`);
    for (const mkt of snapshot.marketplaces) {
      process.stdout.write(
        `  ${redact(mkt.name)} [${redact(mkt.format)}] (${mkt.plugins.length} plugins) <- ${redact(mkt.source)}\n`,
      );
      for (const entry of mkt.plugins.slice(0, 12)) {
        process.stdout.write(
          `    - ${redact(entry.name)}@${redact(mkt.name)}${entry.description ? `: ${redact(entry.description)}` : ''}\n`,
        );
      }
      if (mkt.plugins.length > 12) {
        process.stdout.write(`    ... and ${mkt.plugins.length - 12} more\n`);
      }
    }
  }
  for (const diag of snapshot.diagnostics) {
    process.stdout.write(`Warning: ${redact(diag)}\n`);
  }
}

function printCatalogEntries(
  entries: readonly PluginCatalogItem[],
  message: string,
  json: boolean,
  redact: TextRedact,
): void {
  if (json) {
    writeJson({entries, message}, redact);
    return;
  }
  if (entries.length === 0) {
    process.stdout.write(`${redact(message || 'No matching plugins found.')}\n`);
    return;
  }
  for (const entry of entries) {
    const badge = entry.installed ? ' [installed]' : '';
    const cat = entry.category ? ` [${redact(entry.category)}]` : '';
    const provides = entry.provides?.length ? ` (${entry.provides.map(redact).join(', ')})` : '';
    process.stdout.write(
      `${redact(entry.displayName || entry.name)} · ${redact(entry.installSpec)}${cat}${provides}${badge}\n`,
    );
    if (entry.description) process.stdout.write(`  ${redact(entry.description)}\n`);
  }
  process.stdout.write('\nInstall with: cosmew plugin install <installSpec>\n');
}

function printDoctorReports(reports: readonly PluginDoctorReport[], json: boolean, redact: TextRedact): void {
  if (json) {
    writeJson(reports, redact);
    return;
  }
  if (reports.length === 0) {
    process.stdout.write('No plugins installed to diagnose.\n');
    return;
  }
  for (const report of reports) {
    const badge = report.status === 'healthy' ? '✔' : report.status === 'warning' ? '⚠' : '✖';
    process.stdout.write(`${badge} ${redact(report.pluginId)} [${report.status}]\n`);
    for (const check of report.checks) {
      const icon = check.status === 'ok' ? '✔' : check.status === 'warn' ? '⚠' : '✖';
      const fix = check.quickFix
        ? ` (fix: ${check.quickFix}${check.targetServer ? `:${redact(check.targetServer)}` : ''})`
        : '';
      process.stdout.write(`  ${icon} [${check.kind}] ${redact(check.summary)}${fix}\n`);
      if (check.detail) process.stdout.write(`      ${redact(check.detail)}\n`);
    }
  }
}

function printMarketplacesOnly(snapshot: PluginSnapshot, json: boolean, redact: TextRedact): void {
  const list = snapshot.marketplaces ?? [];
  if (json) {
    writeJson(list, redact);
    return;
  }
  if (list.length === 0) {
    process.stdout.write('No plugin marketplaces registered. Use `cosmew plugin marketplace add <owner/repo|path>`.\n');
    return;
  }
  for (const mkt of list) {
    process.stdout.write(
      `${redact(mkt.name)} [${redact(mkt.format)}] (${mkt.plugins.length} plugins) <- ${redact(mkt.source)}\n`,
    );
    for (const entry of mkt.plugins) {
      process.stdout.write(
        `  - ${redact(entry.name)}@${redact(mkt.name)} (${redact(entry.sourceSummary)})${entry.description ? ` — ${redact(entry.description)}` : ''}\n`,
      );
    }
  }
}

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
      invalid();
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
      if (positionals.length > 1) invalid();
      printSnapshot(manager.snapshot(), asJson, redact);
      return;
    }
    if (command === 'recommended' || command === 'popular') {
      if (positionals.length > 1) invalid();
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
      if (positionals.length > 2) invalid();
      const targetId = positionals[1]?.trim() || undefined;
      const res = await manager.manageAsync({type: 'doctor', ...(targetId ? {id: targetId} : {})});
      printDoctorReports(res.doctor ?? [], asJson, redact);
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (command === 'import') {
      if (positionals.length > 1) invalid();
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
          invalid('Importing plugins non-interactively requires --yes after reviewing sources.');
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
      if (positionals.length > 1) invalid();
      const res = await manager.manageAsync({type: 'reload'});
      if (asJson) writeJson(res, redact);
      else {
        process.stdout.write(`${redact(res.message)}\n`);
        printSnapshot(res.snapshot, false, redact);
      }
      return;
    }
    if (command === 'update') {
      if (positionals.length > 2) invalid();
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
        if (positionals.length > 2) invalid();
        printMarketplacesOnly(manager.snapshot(), asJson, redact);
        return;
      }
      if (sub === 'add') {
        const source = positionals[2];
        if (!source || positionals.length !== 3) invalid();
        const res = await manager.manageAsync({type: 'marketplace_add', source, ...(ref ? {ref} : {})});
        writeCommandResult(res, asJson, redact);
        return;
      }
      if (sub === 'remove' || sub === 'rm') {
        const name = positionals[2];
        if (!name || positionals.length !== 3) invalid();
        const res = await manager.manageAsync({type: 'marketplace_remove', name});
        writeCommandResult(res, asJson, redact);
        return;
      }
      if (sub === 'refresh' || sub === 'update') {
        if (positionals.length > 3) invalid();
        const name = positionals[2]?.trim() || undefined;
        const res = await manager.manageAsync({type: 'marketplace_refresh', ...(name ? {name} : {})});
        writeCommandResult(res, asJson, redact);
        return;
      }
      invalid(`Unknown marketplace subcommand "${sub}".`);
    }

    const target = positionals[1];
    if (!target || positionals.length !== 2) invalid();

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
    invalid(`Unknown plugin subcommand "${command}".`);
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
