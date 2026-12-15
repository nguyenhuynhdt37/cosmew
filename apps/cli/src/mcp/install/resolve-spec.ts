import {readBoundedMcpJson} from '@cosmew/mcp';
import type {ManagedMcpInstallInput, ResolvedInstallPlan} from './types';
import {
  asRecord,
  hasBundledDependencies,
  isSupportedIntegrity,
  isValidRegistryTarballUrl,
  validateInstallInput,
  validateLock,
  validateRegistryDependencyMaps,
} from './validation';

function resolvePlanFromLockfile(input: ManagedMcpInstallInput): ResolvedInstallPlan {
  const rawLockfile = input.lockfile!;
  if (rawLockfile.length > 512 * 1024) throw new Error('Lock exceeds size limit.');
  const lock = validateLock(input, JSON.parse(rawLockfile));
  const target = asRecord(asRecord(lock.packages)[`node_modules/${input.packageName}`]);
  return {lock, resolvedIntegrity: String(target.integrity)};
}

function buildZeroDepLock(input: ManagedMcpInstallInput, tarball: string, integrity: string): Record<string, unknown> {
  return validateLock(input, {
    name: 'cosmew-managed-mcp',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: {
      '': {name: 'cosmew-managed-mcp', version: '1.0.0', dependencies: {[input.packageName]: input.version}},
      [`node_modules/${input.packageName}`]: {
        version: input.version,
        resolved: tarball,
        integrity,
      },
    },
  });
}

async function resolvePlanFromRegistry(
  input: ManagedMcpInstallInput,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<ResolvedInstallPlan> {
  const endpoint = new URL(
    `/${encodeURIComponent(input.packageName)}/${encodeURIComponent(input.version)}`,
    'https://registry.npmjs.org',
  );
  const response = await fetcher(endpoint, {
    redirect: 'error',
    signal,
    headers: {Accept: 'application/json'},
  });
  const metadata = asRecord(await readBoundedMcpJson(response, signal));
  if (metadata.name !== input.packageName || metadata.version !== input.version) {
    throw new Error('Package identity mismatch.');
  }
  if (hasBundledDependencies(metadata)) {
    throw new Error('Bundled dependencies are unsupported; supply a complete integrity-pinned npm lock.');
  }
  validateRegistryDependencyMaps(metadata);
  const dist = asRecord(metadata.dist);
  if (!isSupportedIntegrity(dist.integrity)) {
    throw new Error('Package has no supported SHA-512/SHA-256 integrity.');
  }
  if (!isValidRegistryTarballUrl(dist.tarball)) {
    throw new Error('Only integrity-pinned npm registry artifacts are supported.');
  }
  if (input.integrity && dist.integrity !== input.integrity) {
    throw new Error('Pinned package identity or integrity mismatch.');
  }
  const hasDependencies = ['dependencies', 'optionalDependencies', 'peerDependencies'].some(
    key => Object.keys(asRecord(metadata[key])).length > 0,
  );
  const lock = hasDependencies ? undefined : buildZeroDepLock(input, dist.tarball, dist.integrity);
  return {lock, resolvedIntegrity: dist.integrity, expectedTarball: dist.tarball};
}

export async function resolveInstallPlan(
  input: ManagedMcpInstallInput,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<ResolvedInstallPlan> {
  validateInstallInput(input);
  signal.throwIfAborted();
  return input.lockfile !== undefined
    ? resolvePlanFromLockfile(input)
    : resolvePlanFromRegistry(input, fetcher, signal);
}
