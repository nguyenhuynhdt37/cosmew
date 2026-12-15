import {existsSync, lstatSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {join, relative, resolve, sep} from 'node:path';
import {FileMcpInstallStore} from '@cosmew/persistence';
import {MCP_EXACT_VERSION, MCP_NPM_NAME, readBoundedMcpJson} from '@cosmew/mcp';
import {
  MAX_GENERATED_LOCKFILE_BYTES,
  asRecord,
  defaultInstallRunner,
  hasBundledDependencies,
  isSupportedIntegrity,
  isValidRegistryTarballUrl,
  resolveEmptyNpmConfig,
  validateInstalledPackage,
  validateLock,
  validateRegistryDependencyMaps,
  type ManagedMcpInstallInput,
  type ManagedMcpInstallRunner,
  type ManagedMcpInstallation,
  type ManagedMcpInstallerOptions,
} from './install-helpers';

export {
  resolveEmptyNpmConfig,
  type ManagedMcpInstallInput,
  type ManagedMcpInstallRunner,
  type ManagedMcpInstallation,
  type ManagedMcpInstallerOptions,
};

/** Human manager composition only. Never registered as a model tool or called during discovery. */
export function createManagedMcpInstaller(options: ManagedMcpInstallerOptions) {
  const store = new FileMcpInstallStore(options.stateDirectory);
  const fetcher = options.fetcher ?? fetch;
  return {
    async install(input: ManagedMcpInstallInput, signal?: AbortSignal): Promise<ManagedMcpInstallation> {
      if (
        !input.id ||
        input.id.length > 256 ||
        !MCP_NPM_NAME.test(input.packageName) ||
        input.packageName.length > 214 ||
        !MCP_EXACT_VERSION.test(input.version) ||
        (input.integrity !== undefined && !isSupportedIntegrity(input.integrity))
      )
        throw new Error('Invalid pinned npm package.');
      const bounded = AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]);
      bounded.throwIfAborted();
      let lock: Record<string, unknown> | undefined;
      let resolvedIntegrity: string;
      let expectedTarball: string | undefined;
      if (input.lockfile !== undefined) {
        if (input.lockfile.length > 512 * 1024) throw new Error('Lock exceeds size limit.');
        lock = validateLock(input, JSON.parse(input.lockfile));
        const target = asRecord(asRecord(lock.packages)[`node_modules/${input.packageName}`]);
        resolvedIntegrity = String(target.integrity);
      } else {
        const endpoint = new URL(
          `/${encodeURIComponent(input.packageName)}/${encodeURIComponent(input.version)}`,
          'https://registry.npmjs.org',
        );
        const metadata = asRecord(
          await readBoundedMcpJson(
            await fetcher(endpoint, {
              redirect: 'error',
              signal: bounded,
              headers: {Accept: 'application/json'},
            }),
            bounded,
          ),
        );
        if (metadata.name !== input.packageName || metadata.version !== input.version)
          throw new Error('Package identity mismatch.');
        if (hasBundledDependencies(metadata))
          throw new Error('Bundled dependencies are unsupported; supply a complete integrity-pinned npm lock.');
        validateRegistryDependencyMaps(metadata);
        const dist = asRecord(metadata.dist);
        if (!isSupportedIntegrity(dist.integrity))
          throw new Error('Package has no supported SHA-512/SHA-256 integrity.');
        if (!isValidRegistryTarballUrl(dist.tarball))
          throw new Error('Only integrity-pinned npm registry artifacts are supported.');
        if (input.integrity && dist.integrity !== input.integrity)
          throw new Error('Pinned package identity or integrity mismatch.');
        resolvedIntegrity = dist.integrity;
        expectedTarball = dist.tarball;
        const hasDependencies = ['dependencies', 'optionalDependencies', 'peerDependencies'].some(
          key => Object.keys(asRecord(metadata[key])).length > 0,
        );
        if (!hasDependencies) {
          lock = validateLock(input, {
            name: 'cosmew-managed-mcp',
            version: '1.0.0',
            lockfileVersion: 3,
            packages: {
              '': {name: 'cosmew-managed-mcp', version: '1.0.0', dependencies: {[input.packageName]: input.version}},
              [`node_modules/${input.packageName}`]: {
                version: input.version,
                resolved: dist.tarball,
                integrity: dist.integrity,
              },
            },
          });
        }
      }
      bounded.throwIfAborted();
      const record = store.begin({
        packageName: input.packageName,
        version: input.version,
        integrity: resolvedIntegrity,
      });
      const directory = store.path(record.installationId);
      try {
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
        const emptyConfig = resolveEmptyNpmConfig(directory);
        const npmEnv = {
          PATH: process.env.PATH ?? '',
          HOME: directory,
          npm_config_cache: join(directory, '.npm-cache'),
          npm_config_ignore_scripts: 'true',
          npm_config_bin_links: 'false',
        };
        const runNpm = options.runner ?? defaultInstallRunner;
        if (lock !== undefined) {
          writeFileSync(join(directory, 'package-lock.json'), JSON.stringify(lock), {mode: 0o600, flag: 'wx'});
        } else {
          // Generate an isolated lockfile with zero lifecycle scripts, then validate every transitive artifact before installing.
          await runNpm({
            command: options.npmCommand ?? 'npm',
            args: [
              'install',
              '--package-lock-only',
              '--ignore-scripts',
              '--omit=dev',
              '--no-audit',
              '--no-fund',
              '--registry=https://registry.npmjs.org',
              `--userconfig=${emptyConfig}`,
              `--globalconfig=${emptyConfig}`,
            ],
            cwd: directory,
            signal: bounded,
            env: npmEnv,
          });
          bounded.throwIfAborted();
          if (existsSync(join(directory, 'node_modules')))
            throw new Error('Lockfile generation unexpectedly created node_modules.');
          const lockPath = join(directory, 'package-lock.json');
          if (!existsSync(lockPath)) throw new Error('Generated npm lockfile is missing.');
          const lockStat = lstatSync(lockPath);
          if (lockStat.isSymbolicLink() || !lockStat.isFile() || lockStat.size > MAX_GENERATED_LOCKFILE_BYTES)
            throw new Error('Generated npm lockfile is unsafe or exceeds size limit.');
          const generatedLock = validateLock(input, JSON.parse(readFileSync(lockPath, 'utf8')));
          const lockedTarget = asRecord(asRecord(generatedLock.packages)[`node_modules/${input.packageName}`]);
          if (
            lockedTarget.integrity !== resolvedIntegrity ||
            (expectedTarball !== undefined && lockedTarget.resolved !== expectedTarball)
          )
            throw new Error('Pinned package identity or integrity mismatch.');
        }
        await runNpm({
          command: options.npmCommand ?? 'npm',
          args: [
            'ci',
            '--ignore-scripts',
            '--omit=dev',
            '--bin-links=false',
            '--no-audit',
            '--no-fund',
            '--registry=https://registry.npmjs.org',
            `--userconfig=${emptyConfig}`,
            `--globalconfig=${emptyConfig}`,
          ],
          cwd: directory,
          signal: bounded,
          env: npmEnv,
        });
        bounded.throwIfAborted();
        const {executable, relativeBin} = validateInstalledPackage(directory, input);
        bounded.throwIfAborted();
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
        signal?.throwIfAborted();
        throw error;
      }
    },
    resolveExecutable(
      installationId: string,
      expectedPackage: string,
      expectedVersion: string,
      expectedIntegrity?: string,
    ): ManagedMcpInstallation {
      const record = store.read(installationId);
      if (
        record.state !== 'ready' ||
        record.packageName !== expectedPackage ||
        record.version !== expectedVersion ||
        (expectedIntegrity && record.integrity !== expectedIntegrity) ||
        !record.bin
      )
        throw new Error('Stored MCP installation provenance mismatch or incomplete installation.');
      const packageDirectory = join(store.path(installationId), 'node_modules', record.packageName);
      const executable = resolve(packageDirectory, record.bin);
      const rel = relative(packageDirectory, executable);
      if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || !/\.(?:js|mjs|cjs)$/.test(executable))
        throw new Error('Stored MCP installation executable is missing or unsafe.');
      try {
        const stat = lstatSync(executable);
        if (stat.isSymbolicLink() || !stat.isFile())
          throw new Error('Stored MCP installation executable is missing or unsafe.');
        const realRoot = realpathSync(packageDirectory);
        const realExec = realpathSync(executable);
        if (realExec !== realRoot && !realExec.startsWith(realRoot + sep))
          throw new Error('Stored MCP installation executable is missing or unsafe.');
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
    },
    remove(installationId: string): void {
      store.remove(installationId);
    },
    list() {
      return store.list();
    },
  };
}
