import {lstatSync} from 'node:fs';
import {join, resolve} from 'node:path';
import type {McpManagedServer, McpManagedValue} from '@cosmew/contracts';
import {
  hasMcpHostReference,
  mcpValueNeedsInput,
  type McpServerSpec,
  type McpServerStatus,
  type McpToolRecord,
} from '@cosmew/mcp';
import {terminalText} from '@cosmew/security';
import {
  parsePreviousInstallations,
  usesGitHubPat,
  type McpManagerContext,
  type McpServerMetadata,
  type PluginValuesDoc,
} from './types';
import {mcpEntries as object, mcpValueView} from './values';

type PluginOverrideEntry = PluginValuesDoc[string] | undefined;

function resolveServerConnection(
  ctx: McpManagerContext,
  spec: McpServerSpec,
  observed: McpServerStatus | undefined,
): McpManagedServer['connection'] {
  if (spec.enabled === false) return 'disabled';
  if (spec.transport === 'http' && ctx.loggedOut.has(spec.url)) return 'needs-auth';
  return observed?.state ?? 'stopped';
}

async function resolveOAuthServerAuth(
  ctx: McpManagerContext,
  url: string,
  connection: McpManagedServer['connection'],
): Promise<McpManagedServer['auth']> {
  try {
    const status = await ctx.auth.status(url);
    const base: McpManagedServer['auth'] =
      status.status === 'needs-login'
        ? {
            state:
              connection === 'needs-auth' || ctx.oauthRequired.has(url) || status.issue
                ? 'needs-login'
                : connection === 'connected'
                  ? 'not-required'
                  : 'unknown',
          }
        : {state: status.status, ...(status.scopes ? {scopes: status.scopes} : {})};
    return status.issue ? {...base, issue: status.issue} : base;
  } catch {
    return {state: 'unknown'};
  }
}

async function resolveHttpServerAuth(params: {
  ctx: McpManagerContext;
  spec: Extract<McpServerSpec, {transport: 'http'}>;
  effectiveHeaders: Record<string, string>;
  pluginOverride: PluginOverrideEntry;
  connection: McpManagedServer['connection'];
  includeAuth: boolean;
}): Promise<McpManagedServer['auth']> {
  const {ctx, spec, effectiveHeaders, pluginOverride, connection, includeAuth} = params;
  let auth: McpManagedServer['auth'] = includeAuth
    ? await resolveOAuthServerAuth(ctx, spec.url, connection)
    : {state: 'unknown'};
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
  if (!usesGitHubPat(spec)) return auth;
  return {
    ...auth,
    ...(connection === 'needs-auth' || auth.state === 'unknown' ? {state: 'needs-login'} : {}),
    method: 'github-pat',
  };
}

function resolveServerInstallation(
  ctx: McpManagerContext,
  spec: McpServerSpec,
  meta: McpServerMetadata,
): McpManagedServer['installation'] {
  if (spec.transport === 'http') return {state: 'not-applicable'};
  if (!meta.installationId) return {state: 'unmanaged'};
  const installed = ctx.installer.list().find(item => item.installationId === meta.installationId);
  let ready =
    installed?.state === 'ready' && installed.packageName === meta.packageName && installed.version === meta.version;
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
  const integrity = installed?.integrity ?? meta.integrity;
  return {
    state: ready ? 'ready' : 'missing',
    id: meta.installationId,
    packageName: meta.packageName,
    version: meta.version,
    ...(integrity ? {integrity} : {}),
    ...(previous[0]?.version ? {previousVersion: previous[0].version} : {}),
    ...(previous.length ? {rollbackCount: previous.length} : {}),
  };
}

function formatServerValueViews(
  ctx: McpManagerContext,
  spec: McpServerSpec,
  entries: Record<string, string>,
  userKeys?: Readonly<Record<string, string>>,
): McpManagedValue[] {
  const items = mcpValueView(entries, text => terminalText(ctx.options.redact(text)));
  if (spec.configurationOrigin !== 'plugin') return items;
  // Các tham chiếu ${VAR} do plugin khai báo mà chưa có ghi đè từ người dùng sẽ coi là thiếu cho tới khi người dùng cấu hình.
  return items.map(item =>
    item.kind === 'host-env' && !(userKeys && Object.hasOwn(userKeys, item.key))
      ? {...item, kind: 'missing' as const}
      : item,
  );
}

function resolveServerSource(spec: McpServerSpec, meta: McpServerMetadata): McpManagedServer['source'] {
  if (spec.configurationOrigin === 'plugin') return 'plugin';
  return ['manual', 'registry', 'recommended', 'plugin'].includes(meta.source ?? '') ? meta.source! : 'manual';
}

export async function buildManagedServerSnapshot(params: {
  ctx: McpManagerContext;
  spec: McpServerSpec;
  rawEntry: unknown;
  pluginOverride: PluginOverrideEntry;
  observed: McpServerStatus | undefined;
  tools: readonly McpToolRecord[];
  includeAuth: boolean;
}): Promise<McpManagedServer> {
  const {ctx, spec, rawEntry, pluginOverride, observed, tools, includeAuth} = params;
  const meta = object(object(rawEntry).cosmew) as McpServerMetadata;
  const effectiveEnv = spec.transport === 'stdio' ? {...spec.env, ...(pluginOverride?.env ?? {})} : {};
  const effectiveHeaders = spec.transport === 'http' ? {...spec.headers, ...(pluginOverride?.headers ?? {})} : {};
  const connection = resolveServerConnection(ctx, spec, observed);
  const auth: McpManagedServer['auth'] =
    spec.transport === 'http'
      ? await resolveHttpServerAuth({ctx, spec, effectiveHeaders, pluginOverride, connection, includeAuth})
      : {state: 'not-required'};
  const installation = resolveServerInstallation(ctx, spec, meta);
  const endpoint =
    spec.transport === 'http'
      ? (() => {
          const url = new URL(spec.url);
          return url.origin + url.pathname;
        })()
      : undefined;
  const promptCount = ctx.hub.prompts().filter(prompt => prompt.server === spec.name).length;
  return {
    name: spec.name,
    transport: spec.transport,
    source: resolveServerSource(spec, meta),
    enabled: spec.enabled !== false,
    connection,
    auth,
    installation,
    toolCount: observed?.tools ?? 0,
    ...(promptCount ? {promptCount} : {}),
    ...(spec.transport === 'stdio' && Object.keys(effectiveEnv).length
      ? {env: formatServerValueViews(ctx, spec, effectiveEnv, pluginOverride?.env)}
      : {}),
    ...(spec.transport === 'http' && Object.keys(effectiveHeaders).length
      ? {headers: formatServerValueViews(ctx, spec, effectiveHeaders, pluginOverride?.headers)}
      : {}),
    tools: tools
      .filter(tool => tool.server === spec.name)
      .map(tool => ({name: ctx.options.redact(tool.name), description: ctx.options.redact(tool.description)})),
    ...(endpoint ? {endpoint: ctx.options.redact(endpoint)} : {}),
    ...(observed?.error ? {diagnostic: ctx.options.redact(observed.error)} : {}),
    ...(meta.catalogId ? {catalogId: ctx.options.redact(meta.catalogId)} : {}),
  };
}

export function buildInvalidServerSnapshot(ctx: McpManagerContext, name: string, raw: unknown): McpManagedServer {
  const entry = object(raw);
  return {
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
  };
}
