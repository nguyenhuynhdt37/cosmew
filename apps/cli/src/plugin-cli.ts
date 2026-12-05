import {parseArgs} from 'node:util';
import {FutrynError, type InstalledPluginView, type PluginSnapshot} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import {defaultStateDirectory} from './bootstrap/paths';
import {PluginManager} from './bootstrap/plugin-manager';
import {PLUGIN_HELP} from './help-text';

export {PLUGIN_HELP};

function invalid(message?: string): never {
  const err = new FutrynError('INVALID_INPUT');
  if (message) err.message = message;
  throw err;
}

function formatSourceBadge(plugin: InstalledPluginView): string {
  const src = plugin.source;
  if (!src) return '';
  if (src.kind === 'marketplace') {
    return ` · @${terminalText(src.marketplace)}${src.commitSha ? `#${src.commitSha.slice(0, 7)}` : ''}`;
  }
  if (src.kind === 'git') {
    return ` · git:${terminalText(src.url)}${src.subpath ? `/${terminalText(src.subpath)}` : ''}${src.commitSha ? `#${src.commitSha.slice(0, 7)}` : ''}`;
  }
  return '';
}

function formatPluginLine(plugin: InstalledPluginView): string {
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
  ]
    .filter(Boolean)
    .join(', ');
  const hash = plugin.contentHash ? plugin.contentHash.slice(0, 12) : 'invalid';
  const fmt = plugin.format ? ` · ${plugin.format}` : '';
  const lines = [
    `${terminalText(plugin.id)}@${terminalText(plugin.version)} [${state} · ${trust}${fmt}] (${assets || 'empty'}) sha256:${hash}${formatSourceBadge(plugin)}`,
  ];
  if (plugin.description) lines.push(`  ${terminalText(plugin.description)}`);
  for (const grant of plugin.grants) {
    lines.push(`  grant [${grant.kind}]: ${terminalText(grant.summary)}`);
  }
  for (const diag of plugin.diagnostics) {
    lines.push(`  ! ${terminalText(diag)}`);
  }
  return lines.join('\n');
}

function printSnapshot(snapshot: PluginSnapshot, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
    return;
  }
  process.stdout.write(`Plugins directory: ${terminalText(snapshot.directory)}\n`);
  if (snapshot.plugins.length === 0) {
    process.stdout.write('No plugins installed. Use `cosmew plugin install <path|owner/repo>` to install a plugin.\n');
  } else {
    for (const plugin of snapshot.plugins) {
      process.stdout.write(`${formatPluginLine(plugin)}\n`);
    }
  }
  if (snapshot.marketplaces?.length) {
    process.stdout.write(`\nMarketplaces (${snapshot.marketplaces.length}):\n`);
    for (const mkt of snapshot.marketplaces) {
      process.stdout.write(
        `  ${terminalText(mkt.name)} [${mkt.format}] (${mkt.plugins.length} plugins) <- ${terminalText(mkt.source)}\n`,
      );
      for (const entry of mkt.plugins.slice(0, 12)) {
        process.stdout.write(
          `    - ${terminalText(entry.name)}@${terminalText(mkt.name)}${entry.description ? `: ${terminalText(entry.description)}` : ''}\n`,
        );
      }
      if (mkt.plugins.length > 12) {
        process.stdout.write(`    ... and ${mkt.plugins.length - 12} more\n`);
      }
    }
  }
  for (const diag of snapshot.diagnostics) {
    process.stdout.write(`Warning: ${terminalText(diag)}\n`);
  }
}

function printMarketplacesOnly(snapshot: PluginSnapshot, json: boolean): void {
  const list = snapshot.marketplaces ?? [];
  if (json) {
    process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
    return;
  }
  if (list.length === 0) {
    process.stdout.write('No plugin marketplaces registered. Use `cosmew plugin marketplace add <owner/repo|path>`.\n');
    return;
  }
  for (const mkt of list) {
    process.stdout.write(
      `${terminalText(mkt.name)} [${mkt.format}] (${mkt.plugins.length} plugins) <- ${terminalText(mkt.source)}\n`,
    );
    for (const entry of mkt.plugins) {
      process.stdout.write(
        `  - ${terminalText(entry.name)}@${terminalText(mkt.name)} (${terminalText(entry.sourceSummary)})${entry.description ? ` — ${terminalText(entry.description)}` : ''}\n`,
      );
    }
  }
}

export async function pluginCli(argv: string[], stateDirectory?: string): Promise<void> {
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

  const manager = new PluginManager({directory: stateDirectory ?? defaultStateDirectory()});
  const asJson = Boolean(values.json);
  const ref = (values.ref ?? values.branch)?.trim() || undefined;
  const subpath = (values.subpath ?? values.path)?.trim() || undefined;

  if (command === 'list' || command === 'status') {
    if (positionals.length > 1) invalid();
    printSnapshot(manager.snapshot(), asJson);
    return;
  }
  if (command === 'reload') {
    if (positionals.length > 1) invalid();
    const res = await manager.manageAsync({type: 'reload'});
    if (asJson) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else {
      process.stdout.write(`${terminalText(res.message)}\n`);
      printSnapshot(res.snapshot, false);
    }
    return;
  }
  if (command === 'update') {
    if (positionals.length > 2) invalid();
    const targetId = positionals[1]?.trim() || undefined;
    const res = await manager.manageAsync({type: 'update', ...(targetId ? {id: targetId} : {})});
    if (asJson) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else {
      process.stdout.write(`${terminalText(res.message)}\n`);
      if (res.plugin && (res.plugin.trustState === 'untrusted' || res.plugin.trustState === 'trust-changed')) {
        process.stdout.write(
          `Run \`cosmew plugin trust ${terminalText(res.plugin.id)} --hash ${res.plugin.contentHash}\` to approve.\n`,
        );
      }
    }
    return;
  }

  if (command === 'marketplace' || command === 'marketplaces') {
    const sub = positionals[1] ?? 'list';
    if (sub === 'list') {
      if (positionals.length > 2) invalid();
      printMarketplacesOnly(manager.snapshot(), asJson);
      return;
    }
    if (sub === 'add') {
      const source = positionals[2];
      if (!source || positionals.length !== 3) invalid();
      const res = await manager.manageAsync({type: 'marketplace_add', source, ...(ref ? {ref} : {})});
      process.stdout.write(asJson ? `${JSON.stringify(res, null, 2)}\n` : `${terminalText(res.message)}\n`);
      return;
    }
    if (sub === 'remove' || sub === 'rm') {
      const name = positionals[2];
      if (!name || positionals.length !== 3) invalid();
      const res = await manager.manageAsync({type: 'marketplace_remove', name});
      process.stdout.write(asJson ? `${JSON.stringify(res, null, 2)}\n` : `${terminalText(res.message)}\n`);
      return;
    }
    if (sub === 'refresh' || sub === 'update') {
      if (positionals.length > 3) invalid();
      const name = positionals[2]?.trim() || undefined;
      const res = await manager.manageAsync({type: 'marketplace_refresh', ...(name ? {name} : {})});
      process.stdout.write(asJson ? `${JSON.stringify(res, null, 2)}\n` : `${terminalText(res.message)}\n`);
      return;
    }
    invalid(`Unknown marketplace subcommand "${sub}".`);
  }

  const target = positionals[1];
  if (!target || positionals.length !== 2) invalid();

  if (command === 'install' || command === 'add') {
    const res = await manager.manageAsync({
      type: 'install',
      sourcePath: target,
      ...(ref ? {ref} : {}),
      ...(subpath ? {subpath} : {}),
    });
    if (asJson) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else {
      process.stdout.write(`${terminalText(res.message)}\n`);
      if (res.plugin?.grants.length) {
        for (const grant of res.plugin.grants) {
          process.stdout.write(`  grant [${grant.kind}]: ${terminalText(grant.summary)}\n`);
        }
        process.stdout.write(
          `Run \`cosmew plugin trust ${terminalText(res.plugin.id)} --hash ${res.plugin.contentHash}\` to approve.\n`,
        );
      }
    }
    return;
  }
  if (command === 'uninstall' || command === 'remove' || command === 'rm') {
    const res = await manager.manageAsync({type: 'uninstall', id: target});
    process.stdout.write(asJson ? `${JSON.stringify(res, null, 2)}\n` : `${terminalText(res.message)}\n`);
    return;
  }
  if (command === 'enable') {
    const res = await manager.manageAsync({type: 'enable', id: target});
    process.stdout.write(asJson ? `${JSON.stringify(res, null, 2)}\n` : `${terminalText(res.message)}\n`);
    return;
  }
  if (command === 'disable') {
    const res = await manager.manageAsync({type: 'disable', id: target});
    process.stdout.write(asJson ? `${JSON.stringify(res, null, 2)}\n` : `${terminalText(res.message)}\n`);
    return;
  }
  if (command === 'revoke' || command === 'untrust') {
    const res = await manager.manageAsync({type: 'revoke', id: target});
    process.stdout.write(asJson ? `${JSON.stringify(res, null, 2)}\n` : `${terminalText(res.message)}\n`);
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
    if (asJson) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else {
      process.stdout.write(`${terminalText(res.message)}\n`);
      for (const grant of res.plugin?.grants ?? []) {
        process.stdout.write(`  approved [${grant.kind}]: ${terminalText(grant.summary)}\n`);
      }
    }
    return;
  }

  invalid(`Unknown plugin subcommand "${command}".`);
}
