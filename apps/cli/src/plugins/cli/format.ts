import {parseArgs} from 'node:util';
import {
  FutrynError,
  type InstalledPluginView,
  type PluginCatalogItem,
  type PluginDoctorReport,
  type PluginSnapshot,
} from '@cosmew/contracts';
import {Redactor, registerConfigSecrets, terminalText} from '@cosmew/security';
import {redactJsonValue} from '../../shared/redact-json';

export interface PluginCliValues {
  json?: boolean;
  help?: boolean;
  hash?: string;
  ref?: string;
  branch?: string;
  subpath?: string;
  path?: string;
  category?: string;
  marketplace?: string;
  github?: boolean;
  from?: string;
  all?: boolean;
  yes?: boolean;
}

const PLUGIN_OPTIONS = {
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
} as const;

export function parsePluginCliArgs(argv: string[]): {values: PluginCliValues; positionals: string[]} {
  try {
    return parseArgs({args: argv, allowPositionals: true, strict: true, options: PLUGIN_OPTIONS});
  } catch {
    invalidPluginInput();
  }
}

const NON_SECRET_SHELL_ENV_KEYS = new Set([
  'PWD',
  'OLDPWD',
  'SSH_AUTH_SOCK',
  'TERM_SESSION_ID',
  'DBUS_SESSION_BUS_ADDRESS',
]);

export type TextRedact = (text: string) => string;

export function createPluginRedactor(): TextRedact {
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

export function writeCommandResult(res: {message: string}, asJson: boolean, redact: TextRedact): void {
  if (asJson) writeJson(res, redact);
  else process.stdout.write(`${redact(res.message)}\n`);
}

export function writeTrustReminder(plugin: InstalledPluginView | undefined, redact: TextRedact): void {
  if (!plugin || (plugin.trustState !== 'untrusted' && plugin.trustState !== 'trust-changed')) return;
  process.stdout.write(
    `Run \`cosmew plugin trust ${redact(plugin.id)} --hash ${redact(plugin.contentHash)}\` to approve.\n`,
  );
}

export function invalidPluginInput(message?: string): never {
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

export function formatPluginLine(plugin: InstalledPluginView, redact: TextRedact): string {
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
  for (const grant of plugin.grants) lines.push(`  grant [${redact(grant.kind)}]: ${redact(grant.summary)}`);
  for (const diag of plugin.diagnostics) lines.push(`  ! ${redact(diag)}`);
  return lines.join('\n');
}

export function printSnapshot(snapshot: PluginSnapshot, json: boolean, redact: TextRedact): void {
  if (json) return writeJson(snapshot, redact);
  process.stdout.write(`Plugins directory: ${redact(snapshot.directory)}\n`);
  if (snapshot.plugins.length === 0) {
    process.stdout.write(
      'No plugins installed. Run `cosmew plugin recommended` or `cosmew plugin search <query>` to discover plugins.\n',
    );
  } else {
    for (const plugin of snapshot.plugins) process.stdout.write(`${formatPluginLine(plugin, redact)}\n`);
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
      if (mkt.plugins.length > 12) process.stdout.write(`    ... and ${mkt.plugins.length - 12} more\n`);
    }
  }
  for (const diag of snapshot.diagnostics) process.stdout.write(`Warning: ${redact(diag)}\n`);
}

export function printCatalogEntries(
  entries: readonly PluginCatalogItem[],
  message: string,
  json: boolean,
  redact: TextRedact,
): void {
  if (json) return writeJson({entries, message}, redact);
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

export function printDoctorReports(reports: readonly PluginDoctorReport[], json: boolean, redact: TextRedact): void {
  if (json) return writeJson(reports, redact);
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

export function printMarketplacesOnly(snapshot: PluginSnapshot, json: boolean, redact: TextRedact): void {
  const list = snapshot.marketplaces ?? [];
  if (json) return writeJson(list, redact);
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
