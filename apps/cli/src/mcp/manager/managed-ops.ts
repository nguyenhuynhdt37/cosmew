import {FutrynError} from '@cosmew/contracts';
import type {ManagedMcpInstallRecord} from '@cosmew/persistence';
import {changeServerEntry, commitManagedChange, existingServerContext, removeUnreferencedInstallation} from './store';
import {
  MAX_PREVIOUS_INSTALLATIONS,
  parsePreviousInstallations,
  serializeLockfile,
  type ActionFor,
  type McpManagerContext,
  type McpServerMetadata,
  type NamedAction,
  type NamedActionOutcome,
  type PreviousInstallation,
} from './types';

function buildPreviousInstallationsHistory(
  currentRecord: ManagedMcpInstallRecord | undefined,
  meta: McpServerMetadata,
  previousList: readonly PreviousInstallation[],
): {kept: PreviousInstallation[]; evicted: PreviousInstallation[]} {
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
  return {
    kept: nextPrevious.slice(0, MAX_PREVIOUS_INSTALLATIONS),
    evicted: nextPrevious.slice(MAX_PREVIOUS_INSTALLATIONS),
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
  const {kept, evicted} = buildPreviousInstallationsHistory(currentRecord, meta, previousList);
  try {
    signal?.throwIfAborted();
    commitManagedChange(
      ctx,
      name,
      installed,
      meta,
      {binName: selectedBinName, previousInstallations: kept},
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
