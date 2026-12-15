import {lstatSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {FutrynError, type McpManagedServer, type McpManagementResult, type McpManagerSnapshot} from '@cosmew/contracts';
import {
  hasMcpHostReference,
  mcpValueNeedsInput,
  parseMcpSnippet,
  recommendedMcpRecipes,
  resolveMcpValues,
  type McpServerSpec,
} from '@cosmew/mcp';
import {terminalText} from '@cosmew/security';
import {discoverMcpImports} from './import';
import {getPluginOverrides, readPluginValues} from './manager-store';
import {
  parsePreviousInstallations,
  usesGitHubPat,
  type McpManagerContext,
  type McpServerMetadata,
  type QueryAction,
} from './manager-types';
import {mcpEntries as object, mcpValueView} from './values';

export async function resolveMcpSpec(ctx: McpManagerContext, spec: McpServerSpec): Promise<McpServerSpec> {
  const field = spec.transport === 'stdio' ? 'env' : 'headers';
  const entries = spec.transport === 'stdio' ? spec.env : spec.headers;
  let bearer: string | undefined;
  if (spec.transport === 'http') {
    try {
      bearer = (await ctx.auth.bearer(spec.url)) ?? undefined;
    } catch {
      /* Non-OAuth transports remain valid; errors are visible in auth status. */
    }
  }
  let values: Record<string, string>;
  if (spec.configurationOrigin === 'plugin') {
    const overrides = getPluginOverrides(ctx.options.directory, spec.name, field);
    const pluginOnly: Record<string, string> = {};
    const userOverrides: Record<string, string> = {};
    for (const [key, val] of Object.entries(entries)) {
      // When a stored OAuth/PAT bearer exists for this endpoint, drop unresolved plugin placeholder Authorization.
      if (field === 'headers' && key.toLowerCase() === 'authorization' && bearer && !Object.hasOwn(overrides, key)) {
        continue;
      }
      if (!Object.hasOwn(overrides, key)) pluginOnly[key] = val;
    }
    for (const [key, val] of Object.entries(overrides)) {
      userOverrides[key] = val;
    }
    // Security invariant: plugin-declared keys never read ambient host process.env implicitly.
    const resolvedPlugin = await resolveMcpValues(
      pluginOnly,
      {},
      (key, id) => ctx.authStore.readServerValue(spec.name, field, key, id),
      ctx.options.registerSecret,
    );
    const resolvedUser = await resolveMcpValues(
      userOverrides,
      process.env,
      (key, id) => ctx.authStore.readServerValue(spec.name, field, key, id),
      ctx.options.registerSecret,
    );
    values = {...resolvedPlugin, ...resolvedUser};
  } else {
    values = await resolveMcpValues(
      entries,
      process.env,
      (key, id) => ctx.authStore.readServerValue(spec.name, field, key, id),
      ctx.options.registerSecret,
    );
  }
  if (spec.transport === 'stdio') return {...spec, env: values};
  if (bearer) return {...spec, headers: {...values, Authorization: `Bearer ${bearer}`}};
  return {...spec, headers: values};
}

export async function buildMcpSnapshot(ctx: McpManagerContext, includeAuth = true): Promise<McpManagerSnapshot> {
  const configPath = join(ctx.options.directory, 'mcp.json');
  try {
    const saved = ctx.read(),
      live = ctx.hub.snapshot();
    const tools = ctx.hub.tools();
    const servers: McpManagedServer[] = [];
    const pluginOverridesDoc = readPluginValues(ctx.options.directory);
    for (const spec of saved.servers) {
      const entry = object(saved.document.mcpServers[spec.name]);
      const meta = object(entry.cosmew) as McpServerMetadata;
      const pluginOverride = spec.configurationOrigin === 'plugin' ? pluginOverridesDoc[spec.name] : undefined;
      const effectiveEnv = spec.transport === 'stdio' ? {...spec.env, ...(pluginOverride?.env ?? {})} : {};
      const effectiveHeaders = spec.transport === 'http' ? {...spec.headers, ...(pluginOverride?.headers ?? {})} : {};
      const observed = live.servers.find(server => server.name === spec.name);
      const connection =
        spec.enabled === false
          ? 'disabled'
          : ctx.loggedOut.has(spec.transport === 'http' ? spec.url : '')
            ? 'needs-auth'
            : (observed?.state ?? 'stopped');
      let auth: McpManagedServer['auth'] = {state: 'not-required'};
      if (spec.transport === 'http') {
        auth = {state: 'unknown'};
        if (includeAuth)
          try {
            const status = await ctx.auth.status(spec.url);
            auth =
              status.status === 'needs-login'
                ? {
                    state:
                      connection === 'needs-auth' || ctx.oauthRequired.has(spec.url) || status.issue
                        ? 'needs-login'
                        : connection === 'connected'
                          ? 'not-required'
                          : 'unknown',
                  }
                : {state: status.status, ...(status.scopes ? {scopes: status.scopes} : {})};
            if (status.issue) auth = {...auth, issue: status.issue};
          } catch {
            auth = {state: 'unknown'};
          }
        const authHeaderEntry = Object.entries(effectiveHeaders).find(([key]) => key.toLowerCase() === 'authorization');
        if (authHeaderEntry) {
          const [authKey, authVal] = authHeaderEntry;
          const unresolvedPluginAuth =
            spec.configurationOrigin === 'plugin' &&
            !Object.hasOwn(pluginOverride?.headers ?? {}, authKey) &&
            (hasMcpHostReference(authVal) || mcpValueNeedsInput(authVal, authKey));
          if (!unresolvedPluginAuth && !mcpValueNeedsInput(authVal, authKey)) {
            auth = {state: 'authorized'};
          } else if (auth.state === 'unknown') {
            auth = {state: 'needs-login'};
          }
        }
        if (usesGitHubPat(spec)) {
          auth = {
            ...auth,
            ...(connection === 'needs-auth' || auth.state === 'unknown' ? {state: 'needs-login'} : {}),
            method: 'github-pat',
          };
        }
      }
      let installation: McpManagedServer['installation'] =
        spec.transport === 'http' ? {state: 'not-applicable'} : {state: 'unmanaged'};
      if (spec.transport === 'stdio' && meta.installationId) {
        const installed = ctx.installer.list().find(item => item.installationId === meta.installationId);
        let ready =
          installed?.state === 'ready' &&
          installed.packageName === meta.packageName &&
          installed.version === meta.version;
        const expectedRoot = join(
          ctx.options.directory,
          'mcp-packages',
          meta.installationId,
          'node_modules',
          meta.packageName ?? '',
        );
        try {
          const executable = spec.args[0];
          ready = Boolean(
            ready &&
            executable &&
            resolve(executable) === join(expectedRoot, installed!.bin ?? '') &&
            lstatSync(executable).isFile() &&
            !lstatSync(executable).isSymbolicLink(),
          );
        } catch {
          ready = false;
        }
        const previous = parsePreviousInstallations(meta.previousInstallations);
        installation = {
          state: ready ? 'ready' : 'missing',
          id: meta.installationId,
          packageName: meta.packageName,
          version: meta.version,
          ...((installed?.integrity ?? meta.integrity) ? {integrity: installed?.integrity ?? meta.integrity} : {}),
          ...(previous[0]?.version ? {previousVersion: previous[0].version} : {}),
          ...(previous.length ? {rollbackCount: previous.length} : {}),
        };
      }
      const endpoint =
        spec.transport === 'http'
          ? (() => {
              const url = new URL(spec.url);
              return url.origin + url.pathname;
            })()
          : undefined;
      const source =
        spec.configurationOrigin === 'plugin'
          ? 'plugin'
          : ['manual', 'registry', 'recommended', 'plugin'].includes(meta.source ?? '')
            ? meta.source!
            : 'manual';
      const promptCount = ctx.hub.prompts().filter(prompt => prompt.server === spec.name).length;
      const viewValues = (entries: Record<string, string>, userKeys?: Readonly<Record<string, string>>) => {
        const items = mcpValueView(entries, text => terminalText(ctx.options.redact(text)));
        if (spec.configurationOrigin !== 'plugin') return items;
        // Plugin-declared ${VAR} references without a user override are missing until configured by the user.
        return items.map(item =>
          item.kind === 'host-env' && !(userKeys && Object.hasOwn(userKeys, item.key))
            ? {...item, kind: 'missing' as const}
            : item,
        );
      };
      servers.push({
        name: spec.name,
        transport: spec.transport,
        source,
        enabled: spec.enabled !== false,
        connection,
        auth,
        installation,
        toolCount: observed?.tools ?? 0,
        ...(promptCount ? {promptCount} : {}),
        ...(spec.transport === 'stdio' && Object.keys(effectiveEnv).length
          ? {env: viewValues(effectiveEnv, pluginOverride?.env)}
          : {}),
        ...(spec.transport === 'http' && Object.keys(effectiveHeaders).length
          ? {headers: viewValues(effectiveHeaders, pluginOverride?.headers)}
          : {}),
        tools: tools
          .filter(tool => tool.server === spec.name)
          .map(tool => ({name: ctx.options.redact(tool.name), description: ctx.options.redact(tool.description)})),
        ...(endpoint ? {endpoint: ctx.options.redact(endpoint)} : {}),
        ...(observed?.error ? {diagnostic: ctx.options.redact(observed.error)} : {}),
        ...(meta.catalogId ? {catalogId: ctx.options.redact(meta.catalogId)} : {}),
      });
    }
    for (const [name, raw] of Object.entries(saved.document.mcpServers)) {
      if (servers.some(server => server.name === name)) continue;
      const entry = object(raw);
      servers.push({
        name: ctx.options.redact(name),
        transport: typeof entry.url === 'string' ? 'http' : 'stdio',
        source: 'manual',
        enabled: entry.enabled !== false,
        connection: 'failed',
        auth: {state: 'unknown'},
        installation: {state: 'unmanaged'},
        toolCount: 0,
        tools: [],
        diagnostic: 'Invalid or unsupported configuration. Edit or remove this entry.',
      });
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

/** Model-facing projection. Reads local metadata without authenticating, starting or contacting a server. */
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
