import {basename, join} from 'node:path';
import {FutrynError, type McpManagedServer, type McpManagementResult, type McpManagerSnapshot} from '@cosmew/contracts';
import {parseMcpSnippet, recommendedMcpRecipes, resolveMcpValues, type McpServerSpec} from '@cosmew/mcp';
import {terminalText} from '@cosmew/security';
import {discoverMcpImports} from '../import';
import {buildInvalidServerSnapshot, buildManagedServerSnapshot} from './snapshot-server';
import {getPluginOverrides, readPluginValues} from './store';
import type {McpManagerContext, QueryAction} from './types';

async function resolvePluginSpecValues(
  ctx: McpManagerContext,
  spec: McpServerSpec,
  field: 'env' | 'headers',
  entries: Record<string, string>,
  bearer: string | undefined,
): Promise<Record<string, string>> {
  const overrides = getPluginOverrides(ctx.options.directory, spec.name, field);
  const pluginOnly: Record<string, string> = {};
  const userOverrides: Record<string, string> = {};
  for (const [key, val] of Object.entries(entries)) {
    // Khi đã có bearer OAuth/PAT lưu sẵn cho endpoint này, bỏ qua header Authorization placeholder chưa phân giải của plugin.
    if (field === 'headers' && key.toLowerCase() === 'authorization' && bearer && !Object.hasOwn(overrides, key)) {
      continue;
    }
    if (!Object.hasOwn(overrides, key)) pluginOnly[key] = val;
  }
  for (const [key, val] of Object.entries(overrides)) {
    userOverrides[key] = val;
  }
  // Bất biến bảo mật: các khóa do plugin khai báo không bao giờ ngầm đọc từ process.env của host.
  const readKeyring = (key: string, id: string) => ctx.authStore.readServerValue(spec.name, field, key, id);
  const resolvedPlugin = await resolveMcpValues(pluginOnly, {}, readKeyring, ctx.options.registerSecret);
  const resolvedUser = await resolveMcpValues(userOverrides, process.env, readKeyring, ctx.options.registerSecret);
  return {...resolvedPlugin, ...resolvedUser};
}

export async function resolveMcpSpec(ctx: McpManagerContext, spec: McpServerSpec): Promise<McpServerSpec> {
  const field = spec.transport === 'stdio' ? 'env' : 'headers';
  const entries = spec.transport === 'stdio' ? spec.env : spec.headers;
  let bearer: string | undefined;
  if (spec.transport === 'http') {
    try {
      bearer = (await ctx.auth.bearer(spec.url)) ?? undefined;
    } catch {
      /* Các transport không dùng OAuth vẫn hợp lệ; lỗi hiển thị trong trạng thái xác thực. */
    }
  }
  const values =
    spec.configurationOrigin === 'plugin'
      ? await resolvePluginSpecValues(ctx, spec, field, entries, bearer)
      : await resolveMcpValues(
          entries,
          process.env,
          (key, id) => ctx.authStore.readServerValue(spec.name, field, key, id),
          ctx.options.registerSecret,
        );
  if (spec.transport === 'stdio') return {...spec, env: values};
  if (bearer) return {...spec, headers: {...values, Authorization: `Bearer ${bearer}`}};
  return {...spec, headers: values};
}

export async function buildMcpSnapshot(ctx: McpManagerContext, includeAuth = true): Promise<McpManagerSnapshot> {
  const configPath = join(ctx.options.directory, 'mcp.json');
  try {
    const saved = ctx.read();
    const live = ctx.hub.snapshot();
    const tools = ctx.hub.tools();
    const servers: McpManagedServer[] = [];
    const pluginOverridesDoc = readPluginValues(ctx.options.directory);
    for (const spec of saved.servers) {
      servers.push(
        await buildManagedServerSnapshot({
          ctx,
          spec,
          rawEntry: saved.document.mcpServers[spec.name],
          pluginOverride: spec.configurationOrigin === 'plugin' ? pluginOverridesDoc[spec.name] : undefined,
          observed: live.servers.find(server => server.name === spec.name),
          tools,
          includeAuth,
        }),
      );
    }
    const configuredNames = new Set(servers.map(server => server.name));
    for (const [name, raw] of Object.entries(saved.document.mcpServers)) {
      if (!configuredNames.has(name)) servers.push(buildInvalidServerSnapshot(ctx, name, raw));
    }
    return {
      supported: true,
      configPath,
      servers,
      problems: [...new Set([...saved.problems, ...live.problems])].map(text => ctx.options.redact(text)),
    };
  } catch {
    return {
      supported: true,
      configPath,
      servers: [],
      problems: ['MCP user configuration could not be read. Fix the file before making changes.'],
    };
  }
}

/** Góc nhìn dành cho model. Chỉ đọc metadata cục bộ mà không xác thực, khởi chạy hay liên hệ server. */
export function buildMcpSettingsView(ctx: McpManagerContext) {
  const management = '/mcp';
  try {
    const {servers, problems} = ctx.read();
    const live = new Map(ctx.hub.snapshot().servers.map(server => [server.name, server]));
    const visible = (value: string) => terminalText(ctx.options.redact(value)).slice(0, 128);
    return {
      management,
      addServer: '/mcp add',
      servers: servers.slice(0, 16).map(spec => {
        const observed = live.get(spec.name);
        const executable = spec.transport === 'stdio' ? basename(spec.command.replaceAll('\\', '/')) : undefined;
        return {
          name: visible(spec.name),
          transport: spec.transport,
          connection:
            spec.enabled === false
              ? 'disabled'
              : spec.transport === 'http' && ctx.loggedOut.has(spec.url)
                ? 'needs-auth'
                : (observed?.state ?? 'stopped'),
          toolCount: observed?.tools ?? 0,
          ...(executable ? {executable: visible(executable)} : {}),
        };
      }),
      ...(servers.length > 16 ? {omittedServers: servers.length - 16} : {}),
      ...(problems.length ? {configurationIssues: problems.length} : {}),
    };
  } catch {
    return {management, available: false, message: 'MCP user configuration could not be read.'};
  }
}

export async function runMcpQueryAction(
  ctx: McpManagerContext,
  action: QueryAction,
  signal: AbortSignal | undefined,
  workspace: string,
): Promise<McpManagementResult> {
  if (action.type === 'parse') {
    if (typeof action.text !== 'string') throw new FutrynError('INVALID_INPUT');
    const {candidates, problems} = parseMcpSnippet(action.text);
    return {
      snapshot: await buildMcpSnapshot(ctx, false),
      candidates: candidates.map(ctx.values.preview('parse')),
      problems,
    };
  }
  if (action.type === 'import-scan') {
    const sources = discoverMcpImports(ctx.read().servers, workspace);
    const preview = ctx.values.preview('import-scan');
    const importSources = sources.map(source => ({
      ...source,
      candidates: source.candidates.map(candidate => ({
        ...preview(candidate),
        alreadyConfigured: candidate.alreadyConfigured,
      })),
    }));
    return {snapshot: await buildMcpSnapshot(ctx, false), importSources};
  }
  if (action.type === 'search') {
    const page = await ctx.catalog.search(action.query, {cursor: action.cursor, signal});
    return {snapshot: await buildMcpSnapshot(ctx), ...page};
  }
  return {snapshot: await buildMcpSnapshot(ctx), entries: recommendedMcpRecipes()};
}
