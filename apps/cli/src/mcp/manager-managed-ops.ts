import {FutrynError, validMcpServerName, type McpManagementResult} from '@cosmew/contracts';
import {mcpImportIdentity} from './import';
import {
  changeServerEntry,
  commitManagedChange,
  existingServerContext,
  readPluginValues,
  removeServerValues,
  removeUnreferencedInstallation,
  saveServerValues,
  writePluginValues,
} from './manager-store';
import {
  MAX_PREVIOUS_INSTALLATIONS,
  parsePreviousInstallations,
  serializeLockfile,
  type ActionFor,
  type McpManagerContext,
  type NamedAction,
  type NamedActionOutcome,
  type PreviousInstallation,
} from './manager-types';
import {mcpEntries as object} from './values';

export async function upsertServer(
  ctx: McpManagerContext,
  action: Extract<NamedAction, {type: 'add' | 'edit'}>,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {name, config} = action;
  if (config.transport !== 'http' && config.transport !== 'stdio') throw new FutrynError('INVALID_INPUT');
  const saved = ctx.read();
  const exists = Object.hasOwn(saved.document.mcpServers, name);
  if (action.type === 'add' && (exists || saved.servers.some(server => server.name === name))) {
    throw new FutrynError('INVALID_INPUT');
  }
  if (action.type === 'edit' && !exists) throw new FutrynError('NOT_FOUND');
  if (
    action.type === 'add' &&
    action.previewOriginName !== undefined &&
    !validMcpServerName(action.previewOriginName)
  ) {
    throw new FutrynError('INVALID_INPUT');
  }
  const previous = object(saved.document.mcpServers[name]);
  const previousMeta = object(previous.cosmew);
  if (action.type === 'edit' && previousMeta.installationId) throw new FutrynError('UNSUPPORTED');
  const baseRaw =
    config.transport === 'http'
      ? {url: config.url, headers: config.headers ?? (config.url === previous.url ? previous.headers : undefined)}
      : {command: config.command, args: config.args ?? [], env: config.env ?? previous.env};
  const catalogId = action.type === 'add' ? action.catalogId : previousMeta.catalogId;
  await saveServerValues(
    ctx,
    name,
    {
      ...baseRaw,
      enabled: config.enabled ?? previous.enabled ?? true,
      cosmew: {
        source: action.type === 'add' ? (action.source ?? 'manual') : (previousMeta.source ?? 'manual'),
        ...(typeof catalogId === 'string' ? {catalogId: catalogId.slice(0, 256)} : {}),
      },
    },
    saved,
    action.secrets,
    signal,
    action.type === 'add' ? action.previewOriginName : undefined,
  );
  return {
    message:
      action.type === 'add'
        ? 'Server added. Connection and authentication are shown separately.'
        : 'Server updated. Connection and authentication are shown separately.',
  };
}

export async function installManagedServer(
  ctx: McpManagerContext,
  action: Extract<NamedAction, {type: 'install'}>,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {name} = action;
  if (ctx.read().servers.some(server => server.name === name)) throw new FutrynError('INVALID_INPUT');
  const installed = await ctx.installer.install(
    {...action, id: name, lockfile: serializeLockfile(action.lockfile)},
    signal,
  );
  try {
    signal?.throwIfAborted();
    changeServerEntry(ctx, name, previous => {
      if (previous) throw new FutrynError('INVALID_INPUT');
      const {transport: _transport, ...config} = installed.spec;
      return {
        ...config,
        enabled: true,
        cosmew: {
          source: action.catalogId ? 'registry' : 'manual',
          catalogId: action.catalogId,
          installationId: installed.installationId,
          packageName: installed.packageName,
          version: installed.version,
          integrity: installed.integrity,
          bin: installed.bin,
          ...(action.bin ? {binName: action.bin} : {}),
        },
      };
    });
  } catch (error) {
    ctx.installer.remove(installed.installationId);
    throw error;
  }
  await ctx.connect(signal);
  return {message: 'Pinned package installed with lifecycle scripts disabled.'};
}

export async function updateServerValues(
  ctx: McpManagerContext,
  action: Extract<NamedAction, {type: 'set-env' | 'set-headers' | 'secure-env'}>,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {saved, spec, previous} = existingServerContext(ctx, action.name);
  const field = spec.transport === 'http' ? 'headers' : 'env';
  const entries = spec.transport === 'http' ? spec.headers : spec.env;
  const update = action.type === 'set-env' ? action.env : action.type === 'set-headers' ? action.headers : {};
  const secrets = action.type === 'secure-env' ? undefined : action.secrets;
  if (
    (action.type === 'set-env' && field !== 'env') ||
    (action.type === 'set-headers' && field !== 'headers') ||
    object(update) !== update ||
    Object.keys(secrets ?? {}).some(key => !Object.hasOwn(update, key) || update[key] === null)
  ) {
    throw new FutrynError('INVALID_INPUT');
  }
  if (spec.configurationOrigin === 'plugin') {
    const allOverrides = readPluginValues(ctx.options.directory);
    const prevPlugin = allOverrides[action.name] ?? {};
    const currentOverrides = prevPlugin[field] ?? {};
    const mergedOverrides: Record<string, string> = {...currentOverrides};
    for (const [k, v] of Object.entries(update)) {
      if (v === null) delete mergedOverrides[k];
      else mergedOverrides[k] = v;
    }
    if (action.type === 'secure-env') {
      for (const [k, v] of Object.entries(entries)) {
        if (!Object.hasOwn(mergedOverrides, k)) mergedOverrides[k] = v;
      }
    }
    let committed = false;
    try {
      await ctx.values.publish(
        action.name,
        field,
        mcpImportIdentity(spec),
        mergedOverrides,
        prevPlugin,
        secrets,
        published => {
          signal?.throwIfAborted();
          const nextEntry = {...prevPlugin, [field]: published};
          if (Object.keys(published).length === 0) delete nextEntry[field];
          if (!nextEntry.env && !nextEntry.headers) delete allOverrides[action.name];
          else allOverrides[action.name] = nextEntry;
          writePluginValues(ctx.options.directory, allOverrides);
          ctx.options.onChange?.();
          committed = true;
        },
      );
    } finally {
      if (committed) {
        await ctx.connect(signal?.aborted ? undefined : signal);
        await ctx.hub.reconnect(action.name, signal?.aborted ? undefined : signal);
      }
    }
    return {message: 'Plugin MCP configuration values saved securely.'};
  }
  if (!Object.hasOwn(saved.document.mcpServers, action.name)) throw new FutrynError('UNSUPPORTED');
  const values = Object.fromEntries(Object.entries({...entries, ...update}).filter(([, value]) => value !== null));
  await saveServerValues(ctx, action.name, {...previous, [field]: values}, saved, secrets, signal);
  return {message: 'MCP configuration values saved.'};
}

export async function setServerEnabled(
  ctx: McpManagerContext,
  name: string,
  enabled: boolean,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {spec} = existingServerContext(ctx, name);
  if (enabled && spec.transport === 'http') ctx.loggedOut.delete(spec.url);
  changeServerEntry(ctx, name, entry => ({...entry!, enabled}));
  await ctx.connect(signal);
  return {};
}

export async function updateManagedServer(
  ctx: McpManagerContext,
  action: ActionFor<NamedAction, 'update'>,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {name} = action;
  const {spec, meta, ensureCurrent} = existingServerContext(ctx, name);
  if (spec.transport !== 'stdio' || !meta.installationId || !meta.packageName) throw new FutrynError('UNSUPPORTED');
  const previousList = parsePreviousInstallations(meta.previousInstallations);
  const currentRecord = ctx.installer.list().find(item => item.installationId === meta.installationId);
  const selectedBinName = action.bin ?? meta.binName;
  const installed = await ctx.installer.install(
    {
      id: name,
      packageName: meta.packageName,
      version: action.version,
      integrity: action.integrity,
      bin: selectedBinName,
      lockfile: serializeLockfile(action.lockfile),
    },
    signal,
  );
  const nextPrevious: PreviousInstallation[] = [
    ...(currentRecord
      ? [
          {
            installationId: currentRecord.installationId,
            packageName: currentRecord.packageName,
            version: currentRecord.version,
            integrity: currentRecord.integrity,
            ...(currentRecord.bin ? {bin: currentRecord.bin} : {}),
            ...(meta.binName ? {binName: meta.binName} : {}),
            updatedAt: new Date().toISOString(),
          },
        ]
      : []),
    ...previousList.filter(item => item.installationId !== currentRecord?.installationId),
  ];
  const keptPrevious = nextPrevious.slice(0, MAX_PREVIOUS_INSTALLATIONS);
  const evicted = nextPrevious.slice(MAX_PREVIOUS_INSTALLATIONS);
  try {
    signal?.throwIfAborted();
    commitManagedChange(
      ctx,
      name,
      installed,
      meta,
      {binName: selectedBinName, previousInstallations: keptPrevious},
      ensureCurrent,
    );
  } catch (error) {
    ctx.installer.remove(installed.installationId);
    throw error;
  }
  await ctx.connect(signal);
  for (const stale of evicted) {
    removeUnreferencedInstallation(ctx, stale.installationId);
  }
  return {
    message: `Updated ${name} (${installed.packageName}) from ${meta.version ?? 'unknown'} to ${installed.version}.`,
  };
}

export async function rollbackManagedServer(
  ctx: McpManagerContext,
  name: string,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {spec, meta, ensureCurrent} = existingServerContext(ctx, name);
  if (spec.transport !== 'stdio' || !meta.installationId || !meta.packageName) throw new FutrynError('UNSUPPORTED');
  const previousList = parsePreviousInstallations(meta.previousInstallations);
  const target = previousList[0];
  if (!target) throw new FutrynError('NOT_FOUND');
  const restored = ctx.installer.resolveExecutable(
    target.installationId,
    target.packageName,
    target.version,
    target.integrity,
  );
  const discardedId = meta.installationId;
  signal?.throwIfAborted();
  commitManagedChange(
    ctx,
    name,
    restored,
    meta,
    {
      binName: target.binName,
      ...(previousList.length > 1 ? {previousInstallations: previousList.slice(1)} : {}),
    },
    ensureCurrent,
  );
  await ctx.connect(signal);
  if (discardedId !== restored.installationId) {
    removeUnreferencedInstallation(ctx, discardedId);
  }
  return {message: `Rolled back ${name} (${restored.packageName}) to ${restored.version}.`};
}

export async function removeServer(
  ctx: McpManagerContext,
  name: string,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const saved = ctx.read();
  const spec = saved.servers.find(server => server.name === name);
  if (!spec) {
    if (Object.hasOwn(saved.document.mcpServers, name)) {
      await removeServerValues(ctx, name);
      await ctx.connect(signal);
      return {message: 'Invalid server entry removed.'};
    }
    throw new FutrynError('NOT_FOUND');
  }
  const {meta, ensureCurrent} = existingServerContext(ctx, name);
  let logout: McpManagementResult['logout'];
  await ctx.hub.setEnabled(name, false, signal);
  if (
    spec.transport === 'http' &&
    !saved.servers.some(other => other.name !== name && other.transport === 'http' && other.url === spec.url)
  ) {
    logout = await ctx.auth.logout(spec.url);
  }
  ensureCurrent();
  await removeServerValues(ctx, name);
  await ctx.connect(signal);
  const candidates = [
    ...(meta.installationId ? [meta.installationId] : []),
    ...parsePreviousInstallations(meta.previousInstallations).map(item => item.installationId),
  ];
  for (const id of new Set(candidates)) removeUnreferencedInstallation(ctx, id);
  return {
    logout,
    message:
      spec.transport === 'http'
        ? 'Server removed. Data kept by the remote service was not deleted.'
        : 'Server removed.',
  };
}
