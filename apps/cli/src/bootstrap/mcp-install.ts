import {spawn} from 'node:child_process';
import {existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {FileMcpInstallStore} from '@cosmew/persistence';
import {MCP_EXACT_VERSION, MCP_NPM_NAME, readBoundedMcpJson} from '@cosmew/mcp';

export interface ManagedMcpInstallInput {
  id: string;
  packageName: string;
  version: string;
  integrity?: string;
  /** Complete lock v3, including integrity for every transitive artifact. No lock generation executes. */
  lockfile?: string;
  bin?: string;
}
export interface ManagedMcpInstallation {
  installationId: string;
  packageName: string;
  version: string;
  integrity: string;
  bin: string;
  spec: {transport: 'stdio'; command: string; args: string[]; env: Record<string, string>};
}
export type ManagedMcpInstallRunner = (request: {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  signal: AbortSignal;
}) => Promise<void>;
export interface ManagedMcpInstallerOptions {
  stateDirectory: string;
  runner?: ManagedMcpInstallRunner;
  fetcher?: typeof fetch;
  nodeCommand?: string;
  npmCommand?: string;
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const PACKAGE_PATH =
  /^node_modules\/(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/node_modules\/(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)*$/;
const MAX_GENERATED_LOCKFILE_BYTES = 2 * 1024 * 1024;
function integrity(value: unknown): value is string {
  return typeof value === 'string' && /^(?:sha512-[A-Za-z0-9+/]{86}==|sha256-[A-Za-z0-9+/]{43}=)$/.test(value);
}
function isValidRegistryTarballUrl(raw: unknown): raw is string {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    return false;
  }
  return (
    url.origin === 'https://registry.npmjs.org' &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname.endsWith('.tgz')
  );
}
function isValidRegistryRange(range: unknown): range is string {
  return typeof range === 'string' && /^[~^<>=*\s0-9][~^<>=|*\s0-9A-Za-z.+-]*$/.test(range);
}
function validateRegistryDependencyMaps(pkg: Record<string, unknown>): void {
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, range] of Object.entries(object(pkg[field]))) {
      if (!MCP_NPM_NAME.test(name) || !isValidRegistryRange(range)) {
        throw new Error('Non-registry dependencies are unsupported.');
      }
    }
  }
}
function hasBundledDependencies(metadata: Record<string, unknown>): boolean {
  for (const value of [metadata.bundleDependencies, metadata.bundledDependencies]) {
    if (Array.isArray(value) ? value.length > 0 : Boolean(value)) return true;
  }
  return false;
}
/** Returns a cross-platform empty npm config path so ambient user/global `.npmrc` files are never read. */
export function resolveEmptyNpmConfig(directory: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return '/dev/null';
  const emptyPath = join(directory, '.npmrc-empty');
  if (!existsSync(emptyPath)) {
    writeFileSync(emptyPath, '', {mode: 0o600, flag: 'wx'});
  } else {
    const stat = lstatSync(emptyPath);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Unsafe empty npm config path.');
  }
  return emptyPath;
}
function validateLock(input: ManagedMcpInstallInput, raw: unknown): Record<string, unknown> {
  const lock = object(raw);
  const packages = object(lock.packages);
  const entries = Object.entries(packages);
  const root = object(packages['']);
  const deps = object(root.dependencies);
  if (
    lock.lockfileVersion !== 3 ||
    entries.length > 4096 ||
    entries.length < 2 ||
    Object.keys(deps).length !== 1 ||
    deps[input.packageName] !== input.version ||
    root.devDependencies ||
    root.optionalDependencies ||
    root.workspaces ||
    lock.dependencies
  )
    throw new Error('A complete pinned npm lock v3 is required.');
  for (const [path, value] of entries) {
    if (path === '') continue;
    const pkg = object(value);
    if (
      !PACKAGE_PATH.test(path) ||
      path.split('/').some(part => part === '.' || part === '..') ||
      pkg.link ||
      pkg.inBundle ||
      !MCP_EXACT_VERSION.test(String(pkg.version)) ||
      !integrity(pkg.integrity) ||
      !isValidRegistryTarballUrl(pkg.resolved)
    )
      throw new Error('Only integrity-pinned npm registry artifacts are supported.');
    validateRegistryDependencyMaps(pkg);
  }
  const target = object(packages[`node_modules/${input.packageName}`]);
  if (target.version !== input.version || (input.integrity && target.integrity !== input.integrity))
    throw new Error('Pinned package identity or integrity mismatch.');
  return lock;
}

const defaultRunner: ManagedMcpInstallRunner = async request => {
  request.signal.throwIfAborted();
  await new Promise<void>((done, fail) => {
    const child = spawn(request.command, request.args, {
      cwd: request.cwd,
      env: request.env,
      signal: request.signal,
      stdio: 'ignore',
      shell: false,
    });
    let spawnFailed = false;
    let settled = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      // Wait for close before deleting the owned directory: an abort error alone
      // does not prove the package manager has stopped writing to it.
      escalation = setTimeout(() => child.kill('SIGKILL'), 1000);
      escalation.unref();
    };
    const settle = (err?: Error) => {
      if (settled) return;
      settled = true;
      request.signal.removeEventListener('abort', abort);
      if (escalation) clearTimeout(escalation);
      if (err) fail(err);
      else done();
    };
    request.signal.addEventListener('abort', abort, {once: true});
    if (request.signal.aborted) abort();
    child.once('error', () => {
      spawnFailed = true;
      if (!child.pid) settle(new Error('Managed npm installation failed or was cancelled.'));
    });
    child.once('close', code => {
      if (code === 0 && !spawnFailed && !request.signal.aborted) settle();
      else settle(new Error('Managed npm installation failed or was cancelled.'));
    });
  });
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
        (input.integrity !== undefined && !integrity(input.integrity))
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
        const target = object(object(lock.packages)[`node_modules/${input.packageName}`]);
        resolvedIntegrity = String(target.integrity);
      } else {
        const endpoint = new URL(
          `/${encodeURIComponent(input.packageName)}/${encodeURIComponent(input.version)}`,
          'https://registry.npmjs.org',
        );
        const metadata = object(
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
        const dist = object(metadata.dist);
        if (!integrity(dist.integrity)) throw new Error('Package has no supported SHA-512/SHA-256 integrity.');
        if (!isValidRegistryTarballUrl(dist.tarball))
          throw new Error('Only integrity-pinned npm registry artifacts are supported.');
        if (input.integrity && dist.integrity !== input.integrity)
          throw new Error('Pinned package identity or integrity mismatch.');
        resolvedIntegrity = dist.integrity;
        expectedTarball = dist.tarball;
        const hasDependencies = ['dependencies', 'optionalDependencies', 'peerDependencies'].some(
          key => Object.keys(object(metadata[key])).length > 0,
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
        const runNpm = options.runner ?? defaultRunner;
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
          const lockedTarget = object(object(generatedLock.packages)[`node_modules/${input.packageName}`]);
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
        // npm's archive handling is followed by independent filesystem and executable validation.
        let remaining = 100_000;
        const inspect = (path: string): void => {
          if (--remaining < 0) throw new Error('Installed package exceeds file limit.');
          const stat = lstatSync(path);
          if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
            throw new Error('Unsafe installed package path.');
          if (stat.isDirectory()) for (const entry of readdirSync(path)) inspect(join(path, entry));
        };
        inspect(join(directory, 'node_modules'));
        const packageDirectory = join(directory, 'node_modules', input.packageName);
        const metadataPath = join(packageDirectory, 'package.json');
        if (lstatSync(metadataPath).size > 512 * 1024) throw new Error('Package manifest exceeds size limit.');
        const metadata = object(JSON.parse(readFileSync(metadataPath, 'utf8')));
        if (metadata.name !== input.packageName || metadata.version !== input.version)
          throw new Error('Installed package identity mismatch.');
        const bins =
          typeof metadata.bin === 'string'
            ? {[input.packageName.split('/').at(-1)!]: metadata.bin}
            : object(metadata.bin);
        const bin = input.bin ? bins[input.bin] : Object.values(bins).length === 1 ? Object.values(bins)[0] : undefined;
        if (
          typeof bin !== 'string' ||
          bin.length > 1024 ||
          isAbsolute(bin) ||
          bin.includes('\\') ||
          /[\r\n\0]/.test(bin)
        )
          throw new Error('Package needs one explicit JavaScript bin.');
        const executable = resolve(packageDirectory, bin);
        const rel = relative(packageDirectory, executable);
        if (
          !rel ||
          rel.startsWith(`..${sep}`) ||
          rel === '..' ||
          !/\.(?:js|mjs|cjs)$/.test(executable) ||
          !lstatSync(executable).isFile()
        )
          throw new Error('Unsafe or unsupported server executable.');
        bounded.throwIfAborted();
        store.ready(record.installationId, rel);
        return {
          installationId: record.installationId,
          packageName: input.packageName,
          version: input.version,
          integrity: record.integrity,
          bin: rel,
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
