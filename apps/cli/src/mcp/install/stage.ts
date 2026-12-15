import {existsSync, lstatSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {join, relative, resolve, sep} from 'node:path';
import type {FileMcpInstallStore} from '@cosmew/persistence';
import {buildIsolatedNpmEnv, resolveEmptyNpmConfig, runNpmCi, runNpmGenerateLockfile} from './runner';
import {
  MAX_GENERATED_LOCKFILE_BYTES,
  type ManagedMcpInstallInput,
  type ManagedMcpInstallation,
  type ManagedMcpInstallerOptions,
  type ResolvedInstallPlan,
} from './types';
import {asRecord, validateInstalledPackage, validateLock} from './validation';

function writeStagingManifest(directory: string, input: ManagedMcpInstallInput): void {
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'cosmew-managed-mcp',
      version: '1.0.0',
      private: true,
      dependencies: {[input.packageName]: input.version},
    }),
    {mode: 0o600, flag: 'wx'},
  );
}

async function prepareValidatedLockfile(params: {
  directory: string;
  input: ManagedMcpInstallInput;
  plan: ResolvedInstallPlan;
  options: ManagedMcpInstallerOptions;
  emptyConfig: string;
  npmEnv: Record<string, string>;
  signal: AbortSignal;
}): Promise<void> {
  const {directory, input, plan, options, emptyConfig, npmEnv, signal} = params;
  const lockPath = join(directory, 'package-lock.json');
  if (plan.lock !== undefined) {
    writeFileSync(lockPath, JSON.stringify(plan.lock), {mode: 0o600, flag: 'wx'});
    return;
  }
  // Generate an isolated lockfile with zero lifecycle scripts, then validate every transitive artifact before installing.
  await runNpmGenerateLockfile({options, directory, emptyConfig, npmEnv, signal});
  signal.throwIfAborted();
  if (existsSync(join(directory, 'node_modules'))) {
    throw new Error('Lockfile generation unexpectedly created node_modules.');
  }
  if (!existsSync(lockPath)) throw new Error('Generated npm lockfile is missing.');
  const lockStat = lstatSync(lockPath);
  if (lockStat.isSymbolicLink() || !lockStat.isFile() || lockStat.size > MAX_GENERATED_LOCKFILE_BYTES) {
    throw new Error('Generated npm lockfile is unsafe or exceeds size limit.');
  }
  const generatedLock = validateLock(input, JSON.parse(readFileSync(lockPath, 'utf8')));
  const lockedTarget = asRecord(asRecord(generatedLock.packages)[`node_modules/${input.packageName}`]);
  if (
    lockedTarget.integrity !== plan.resolvedIntegrity ||
    (plan.expectedTarball !== undefined && lockedTarget.resolved !== plan.expectedTarball)
  ) {
    throw new Error('Pinned package identity or integrity mismatch.');
  }
}

export async function stageAndInstallPackage(params: {
  store: FileMcpInstallStore;
  input: ManagedMcpInstallInput;
  plan: ResolvedInstallPlan;
  options: ManagedMcpInstallerOptions;
  boundedSignal: AbortSignal;
  callerSignal?: AbortSignal;
}): Promise<ManagedMcpInstallation> {
  const {store, input, plan, options, boundedSignal, callerSignal} = params;
  boundedSignal.throwIfAborted();
  const record = store.begin({
    packageName: input.packageName,
    version: input.version,
    integrity: plan.resolvedIntegrity,
  });
  const directory = store.path(record.installationId);
  try {
    writeStagingManifest(directory, input);
    const emptyConfig = resolveEmptyNpmConfig(directory);
    const npmEnv = buildIsolatedNpmEnv(directory);
    await prepareValidatedLockfile({directory, input, plan, options, emptyConfig, npmEnv, signal: boundedSignal});
    await runNpmCi({options, directory, emptyConfig, npmEnv, signal: boundedSignal});
    boundedSignal.throwIfAborted();
    const {executable, relativeBin} = validateInstalledPackage(directory, input);
    boundedSignal.throwIfAborted();
    store.ready(record.installationId, relativeBin);
    return {
      installationId: record.installationId,
      packageName: input.packageName,
      version: input.version,
      integrity: record.integrity,
      bin: relativeBin,
      spec: {transport: 'stdio', command: options.nodeCommand ?? 'node', args: [executable], env: {}},
    };
  } catch (error) {
    store.remove(record.installationId);
    callerSignal?.throwIfAborted();
    throw error;
  }
}

export function resolveStoredExecutable(params: {
  store: FileMcpInstallStore;
  options: ManagedMcpInstallerOptions;
  installationId: string;
  expectedPackage: string;
  expectedVersion: string;
  expectedIntegrity?: string;
}): ManagedMcpInstallation {
  const {store, options, installationId, expectedPackage, expectedVersion, expectedIntegrity} = params;
  const record = store.read(installationId);
  if (
    record.state !== 'ready' ||
    record.packageName !== expectedPackage ||
    record.version !== expectedVersion ||
    (expectedIntegrity && record.integrity !== expectedIntegrity) ||
    !record.bin
  ) {
    throw new Error('Stored MCP installation provenance mismatch or incomplete installation.');
  }
  const packageDirectory = join(store.path(installationId), 'node_modules', record.packageName);
  const executable = resolve(packageDirectory, record.bin);
  const rel = relative(packageDirectory, executable);
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || !/\.(?:js|mjs|cjs)$/.test(executable)) {
    throw new Error('Stored MCP installation executable is missing or unsafe.');
  }
  try {
    const stat = lstatSync(executable);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('Stored MCP installation executable is missing or unsafe.');
    }
    const realRoot = realpathSync(packageDirectory);
    const realExec = realpathSync(executable);
    if (realExec !== realRoot && !realExec.startsWith(realRoot + sep)) {
      throw new Error('Stored MCP installation executable is missing or unsafe.');
    }
  } catch {
    throw new Error('Stored MCP installation executable is missing or unsafe.');
  }
  return {
    installationId: record.installationId,
    packageName: record.packageName,
    version: record.version,
    integrity: record.integrity,
    bin: record.bin,
    spec: {transport: 'stdio', command: options.nodeCommand ?? 'node', args: [executable], env: {}},
  };
}
