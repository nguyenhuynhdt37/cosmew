import {randomUUID} from 'node:crypto';
import {lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {FutrynError, validMcpServerName} from '@cosmew/contracts';
import {mcpValueLooksSecret, parseMcpEntry, type McpServerSpec} from '@cosmew/mcp';
import {registerConfigSecrets} from '@cosmew/security';
import {mcpImportIdentity} from '../import';
import type {ManagedMcpInstallation} from '../install/types';
import {
  parsePreviousInstallations,
  type ExistingServerContext,
  type McpManagerContext,
  type McpReadResult,
  type McpServerMetadata,
  type PluginValuesDoc,
  type PreviousInstallation,
} from './types';
import {mcpEntries as object} from './values';

function pluginValuesPath(directory: string): string {
  return join(directory, 'plugin-mcp-values.json');
}

function pickPluginValueMap(rawMap: unknown): Record<string, string> | undefined {
  const rec = object(rawMap);
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === 'string' && k.length > 0 && k.length <= 128 && !/[\r\n\0]/.test(k)) clean[k] = v;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function registerSpecSecrets(specs: readonly McpServerSpec[], registerSecret: (secret: string) => void): void {
  for (const spec of specs) {
    const values = spec.transport === 'http' ? spec.headers : spec.env;
    registerConfigSecrets(values, registerSecret);
    for (const [key, value] of Object.entries(values)) {
      if (mcpValueLooksSecret(key, value)) registerSecret(value);
    }
  }
}

export function mergeExtraMcpSpecs(
  userSpecs: McpServerSpec[],
  extraSpecs?: () => readonly McpServerSpec[],
): McpServerSpec[] {
  const extras = extraSpecs?.() ?? [];
  if (!extras.length) return userSpecs;
  const existing = new Set(userSpecs.map(s => s.name));
  const merged = [...userSpecs];
  for (const extra of extras) {
    if (existing.has(extra.name)) continue;
    existing.add(extra.name);
    merged.push({...extra, configurationOrigin: 'plugin'});
  }
  return merged;
}

export function readPluginValues(directory: string): PluginValuesDoc {
  const path = pluginValuesPath(directory);
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 128 * 1024) return {};
    const parsed = object(JSON.parse(readFileSync(path, 'utf8')));
    const out: PluginValuesDoc = {};
    for (const [serverName, rawServer] of Object.entries(parsed)) {
      if (!validMcpServerName(serverName)) continue;
      const entry = object(rawServer);
      const env = pickPluginValueMap(entry.env);
      const headers = pickPluginValueMap(entry.headers);
      if (env || headers) out[serverName] = {...(env ? {env} : {}), ...(headers ? {headers} : {})};
    }
    return out;
  } catch {
    return {};
  }
}

export function writePluginValues(directory: string, doc: PluginValuesDoc): void {
  const path = pluginValuesPath(directory);
  mkdirSync(dirname(path), {recursive: true, mode: 0o700});
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', {mode: 0o600});
  renameSync(tmp, path);
}

export function getPluginOverrides(
  directory: string,
  serverName: string,
  field: 'env' | 'headers',
): Record<string, string> {
  return readPluginValues(directory)[serverName]?.[field] ?? {};
}

/** Xóa các giá trị keyring/ghi đè đã lưu của một plugin MCP server khi plugin tương ứng bị gỡ cài đặt. */
export async function clearPluginServerValues(ctx: McpManagerContext, serverName: string): Promise<void> {
  if (!validMcpServerName(serverName)) return;
  const all = readPluginValues(ctx.options.directory);
  const previous = all[serverName];
  if (!previous) return;
  delete all[serverName];
  writePluginValues(ctx.options.directory, all);
  await ctx.values.cleanup(serverName, previous);
}

export function changeServerEntry(
  ctx: McpManagerContext,
  name: string,
  update: (entry: Record<string, unknown> | undefined) => Record<string, unknown> | undefined,
): void {
  const saved = ctx.read();
  ctx.store.update(saved.revision, document => {
    const original = Object.hasOwn(document.mcpServers, name) ? object(document.mcpServers[name]) : undefined;
    const entry = update(original);
    if (entry) document.mcpServers[name] = entry;
    else delete document.mcpServers[name];
  });
  ctx.options.onChange?.();
}

export function removeUnreferencedInstallation(ctx: McpManagerContext, installationId: string): void {
  const current = ctx.read();
  const stillReferenced = current.servers.some(other => {
    const m = object(object(current.document.mcpServers[other.name]).cosmew);
    if (m.installationId === installationId) return true;
    return parsePreviousInstallations(m.previousInstallations).some(p => p.installationId === installationId);
  });
  if (!stillReferenced) {
    try {
      ctx.installer.remove(installationId);
    } catch {
      /* đã bị xóa hoặc không tồn tại */
    }
  }
}

export async function removeServerValues(ctx: McpManagerContext, name: string): Promise<void> {
  let previous: Record<string, unknown> | undefined;
  changeServerEntry(ctx, name, entry => {
    previous = entry;
    return undefined;
  });
  await ctx.values.cleanup(name, previous);
}

export async function saveServerValues(
  ctx: McpManagerContext,
  name: string,
  next: Record<string, unknown>,
  saved: McpReadResult,
  secrets: Record<string, string> | undefined,
  signal?: AbortSignal,
  previewOriginName?: string,
): Promise<void> {
  const problems: string[] = [];
  const spec = parseMcpEntry(name, next, problems);
  if (!spec || problems.length) throw new FutrynError('INVALID_INPUT');
  const field = spec.transport === 'http' ? 'headers' : 'env';
  const entries = spec.transport === 'http' ? spec.headers : spec.env;
  const previous = Object.hasOwn(saved.document.mcpServers, name) ? object(saved.document.mcpServers[name]) : undefined;
  let committed = false;
  try {
    await ctx.values.publish(
      name,
      field,
      mcpImportIdentity(spec),
      entries,
      previous,
      secrets,
      values => {
        signal?.throwIfAborted();
        ctx.options.onChange?.();
        ctx.store.update(saved.revision, document => {
          document.mcpServers[name] = {...next, [field]: values};
        });
        committed = true;
      },
      previewOriginName,
    );
  } finally {
    if (committed) await ctx.connect(signal?.aborted ? undefined : signal);
  }
}

export function existingServerContext(ctx: McpManagerContext, name: string): ExistingServerContext {
  const saved = ctx.read();
  const spec = saved.servers.find(server => server.name === name);
  if (!spec) throw new FutrynError('NOT_FOUND');
  const previous = object(saved.document.mcpServers[name]);
  const meta = object(previous.cosmew) as McpServerMetadata;
  const originalIdentity = JSON.stringify(spec);
  const ensureCurrent = () => {
    if (JSON.stringify(ctx.read().servers.find(server => server.name === name)) !== originalIdentity) {
      throw new FutrynError('POLICY');
    }
  };
  return {saved, spec, previous, meta, ensureCurrent};
}

export function commitManagedChange(
  ctx: McpManagerContext,
  name: string,
  pkg: ManagedMcpInstallation,
  meta: Pick<McpServerMetadata, 'source' | 'catalogId'>,
  extra: {binName?: string; previousInstallations?: PreviousInstallation[]},
  ensureCurrent: () => void,
): void {
  ensureCurrent();
  changeServerEntry(ctx, name, entry => {
    if (!entry) throw new FutrynError('NOT_FOUND');
    const {transport: _transport, ...config} = pkg.spec;
    return {
      ...config,
      env: object(entry.env),
      enabled: entry.enabled !== false,
      cosmew: {
        source: meta.source ?? 'manual',
        ...(meta.catalogId ? {catalogId: meta.catalogId} : {}),
        installationId: pkg.installationId,
        packageName: pkg.packageName,
        version: pkg.version,
        integrity: pkg.integrity,
        bin: pkg.bin,
        ...(extra.binName ? {binName: extra.binName} : {}),
        ...(extra.previousInstallations ? {previousInstallations: extra.previousInstallations} : {}),
      },
    };
  });
}

/** Chỉ thay đổi argv. So sánh spec người dùng đã chọn và cập nhật revision một cách nguyên tử. */
export async function updateUserStdioArgs(
  ctx: McpManagerContext,
  expected: Extract<McpServerSpec, {transport: 'stdio'}>,
  args: string[],
): Promise<boolean> {
  const {name} = expected;
  if (!validMcpServerName(name) || ctx.changing.has(name)) throw new FutrynError('POLICY');
  ctx.changing.add(name);
  try {
    const saved = ctx.read();
    const current = saved.servers.find(spec => spec.name === name);
    if (!current || current.configurationOrigin === 'plugin' || JSON.stringify(current) !== JSON.stringify(expected))
      throw new FutrynError('POLICY');
    const entry = {...object(saved.document.mcpServers[name]), args};
    const problems: string[] = [];
    if (parseMcpEntry(name, entry, problems)?.transport !== 'stdio' || problems.length)
      throw new FutrynError('INVALID_INPUT');
    if (JSON.stringify(args) !== JSON.stringify(expected.args)) {
      ctx.store.update(saved.revision, document => {
        document.mcpServers[name] = entry;
      });
      // Thay thế một spec đã đổi sẽ dừng tiến trình cũ và kết nối spec mới.
      await ctx.connect();
    } else {
      await ctx.hub.reconnect(name);
    }
    return ctx.hub.servers().some(server => server.name === name);
  } finally {
    ctx.changing.delete(name);
  }
}
