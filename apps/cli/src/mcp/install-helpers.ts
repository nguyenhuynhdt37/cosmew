import {spawn} from 'node:child_process';
import {existsSync, lstatSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {MCP_EXACT_VERSION, MCP_NPM_NAME} from '@cosmew/mcp';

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

export const MAX_GENERATED_LOCKFILE_BYTES = 2 * 1024 * 1024;

const PACKAGE_PATH =
  /^node_modules\/(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/node_modules\/(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)*$/;

export const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function isSupportedIntegrity(value: unknown): value is string {
  return typeof value === 'string' && /^(?:sha512-[A-Za-z0-9+/]{86}==|sha256-[A-Za-z0-9+/]{43}=)$/.test(value);
}

export function isValidRegistryTarballUrl(raw: unknown): raw is string {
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

export function validateRegistryDependencyMaps(pkg: Record<string, unknown>): void {
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, range] of Object.entries(asRecord(pkg[field]))) {
      if (!MCP_NPM_NAME.test(name) || !isValidRegistryRange(range)) {
        throw new Error('Non-registry dependencies are unsupported.');
      }
    }
  }
}

export function hasBundledDependencies(metadata: Record<string, unknown>): boolean {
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

export function validateLock(input: ManagedMcpInstallInput, raw: unknown): Record<string, unknown> {
  const lock = asRecord(raw);
  const packages = asRecord(lock.packages);
  const entries = Object.entries(packages);
  const root = asRecord(packages['']);
  const deps = asRecord(root.dependencies);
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
    const pkg = asRecord(value);
    if (
      !PACKAGE_PATH.test(path) ||
      path.split('/').some(part => part === '.' || part === '..') ||
      pkg.link ||
      pkg.inBundle ||
      !MCP_EXACT_VERSION.test(String(pkg.version)) ||
      !isSupportedIntegrity(pkg.integrity) ||
      !isValidRegistryTarballUrl(pkg.resolved)
    )
      throw new Error('Only integrity-pinned npm registry artifacts are supported.');
    validateRegistryDependencyMaps(pkg);
  }
  const target = asRecord(packages[`node_modules/${input.packageName}`]);
  if (target.version !== input.version || (input.integrity && target.integrity !== input.integrity))
    throw new Error('Pinned package identity or integrity mismatch.');
  return lock;
}

export const defaultInstallRunner: ManagedMcpInstallRunner = async request => {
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

export function validateInstalledPackage(
  directory: string,
  input: ManagedMcpInstallInput,
): {executable: string; relativeBin: string} {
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
  const metadata = asRecord(JSON.parse(readFileSync(metadataPath, 'utf8')));
  if (metadata.name !== input.packageName || metadata.version !== input.version)
    throw new Error('Installed package identity mismatch.');
  const bins =
    typeof metadata.bin === 'string' ? {[input.packageName.split('/').at(-1)!]: metadata.bin} : asRecord(metadata.bin);
  const bin = input.bin ? bins[input.bin] : Object.values(bins).length === 1 ? Object.values(bins)[0] : undefined;
  if (typeof bin !== 'string' || bin.length > 1024 || isAbsolute(bin) || bin.includes('\\') || /[\r\n\0]/.test(bin))
    throw new Error('Package needs one explicit JavaScript bin.');
  const executable = resolve(packageDirectory, bin);
  const relativeBin = relative(packageDirectory, executable);
  if (
    !relativeBin ||
    relativeBin.startsWith(`..${sep}`) ||
    relativeBin === '..' ||
    !/\.(?:js|mjs|cjs)$/.test(executable) ||
    !lstatSync(executable).isFile()
  )
    throw new Error('Unsafe or unsupported server executable.');
  return {executable, relativeBin};
}
