import {lstatSync, readFileSync, readdirSync} from 'node:fs';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {MCP_EXACT_VERSION, MCP_NPM_NAME} from '@cosmew/mcp';
import type {ManagedMcpInstallInput} from './types';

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

export function validateInstallInput(input: ManagedMcpInstallInput): void {
  if (
    !input.id ||
    input.id.length > 256 ||
    !MCP_NPM_NAME.test(input.packageName) ||
    input.packageName.length > 214 ||
    !MCP_EXACT_VERSION.test(input.version) ||
    (input.integrity !== undefined && !isSupportedIntegrity(input.integrity))
  ) {
    throw new Error('Invalid pinned npm package.');
  }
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

function validateLockPackageEntry(path: string, value: unknown): void {
  const pkg = asRecord(value);
  if (
    !PACKAGE_PATH.test(path) ||
    path.split('/').some(part => part === '.' || part === '..') ||
    pkg.link ||
    pkg.inBundle ||
    !MCP_EXACT_VERSION.test(String(pkg.version)) ||
    !isSupportedIntegrity(pkg.integrity) ||
    !isValidRegistryTarballUrl(pkg.resolved)
  ) {
    throw new Error('Only integrity-pinned npm registry artifacts are supported.');
  }
  validateRegistryDependencyMaps(pkg);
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
  ) {
    throw new Error('A complete pinned npm lock v3 is required.');
  }
  for (const [path, value] of entries) {
    if (path !== '') validateLockPackageEntry(path, value);
  }
  const target = asRecord(packages[`node_modules/${input.packageName}`]);
  if (target.version !== input.version || (input.integrity && target.integrity !== input.integrity)) {
    throw new Error('Pinned package identity or integrity mismatch.');
  }
  return lock;
}

function verifyInstalledTree(rootPath: string): void {
  let remaining = 100_000;
  const inspect = (path: string): void => {
    if (--remaining < 0) throw new Error('Installed package exceeds file limit.');
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
      throw new Error('Unsafe installed package path.');
    }
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path)) inspect(join(path, entry));
    }
  };
  inspect(rootPath);
}

function resolveInstalledBinPath(
  packageDirectory: string,
  metadata: Record<string, unknown>,
  input: ManagedMcpInstallInput,
): {executable: string; relativeBin: string} {
  const bins =
    typeof metadata.bin === 'string' ? {[input.packageName.split('/').at(-1)!]: metadata.bin} : asRecord(metadata.bin);
  const bin = input.bin ? bins[input.bin] : Object.values(bins).length === 1 ? Object.values(bins)[0] : undefined;
  if (typeof bin !== 'string' || bin.length > 1024 || isAbsolute(bin) || bin.includes('\\') || /[\r\n\0]/.test(bin)) {
    throw new Error('Package needs one explicit JavaScript bin.');
  }
  const executable = resolve(packageDirectory, bin);
  const relativeBin = relative(packageDirectory, executable);
  if (
    !relativeBin ||
    relativeBin.startsWith(`..${sep}`) ||
    relativeBin === '..' ||
    !/\.(?:js|mjs|cjs)$/.test(executable) ||
    !lstatSync(executable).isFile()
  ) {
    throw new Error('Unsafe or unsupported server executable.');
  }
  return {executable, relativeBin};
}

export function validateInstalledPackage(
  directory: string,
  input: ManagedMcpInstallInput,
): {executable: string; relativeBin: string} {
  // npm's archive handling is followed by independent filesystem and executable validation.
  verifyInstalledTree(join(directory, 'node_modules'));
  const packageDirectory = join(directory, 'node_modules', input.packageName);
  const metadataPath = join(packageDirectory, 'package.json');
  if (lstatSync(metadataPath).size > 512 * 1024) throw new Error('Package manifest exceeds size limit.');
  const metadata = asRecord(JSON.parse(readFileSync(metadataPath, 'utf8')));
  if (metadata.name !== input.packageName || metadata.version !== input.version) {
    throw new Error('Installed package identity mismatch.');
  }
  return resolveInstalledBinPath(packageDirectory, metadata, input);
}
