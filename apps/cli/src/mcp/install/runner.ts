import {spawn} from 'node:child_process';
import {existsSync, lstatSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {ManagedMcpInstallRunner, ManagedMcpInstallerOptions} from './types';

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

export function buildIsolatedNpmEnv(directory: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: directory,
    npm_config_cache: join(directory, '.npm-cache'),
    npm_config_ignore_scripts: 'true',
    npm_config_bin_links: 'false',
  };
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

export function runNpmGenerateLockfile(params: {
  options: ManagedMcpInstallerOptions;
  directory: string;
  emptyConfig: string;
  npmEnv: Record<string, string>;
  signal: AbortSignal;
}): Promise<void> {
  const runNpm = params.options.runner ?? defaultInstallRunner;
  return runNpm({
    command: params.options.npmCommand ?? 'npm',
    args: [
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--omit=dev',
      '--no-audit',
      '--no-fund',
      '--registry=https://registry.npmjs.org',
      `--userconfig=${params.emptyConfig}`,
      `--globalconfig=${params.emptyConfig}`,
    ],
    cwd: params.directory,
    signal: params.signal,
    env: params.npmEnv,
  });
}

export function runNpmCi(params: {
  options: ManagedMcpInstallerOptions;
  directory: string;
  emptyConfig: string;
  npmEnv: Record<string, string>;
  signal: AbortSignal;
}): Promise<void> {
  const runNpm = params.options.runner ?? defaultInstallRunner;
  return runNpm({
    command: params.options.npmCommand ?? 'npm',
    args: [
      'ci',
      '--ignore-scripts',
      '--omit=dev',
      '--bin-links=false',
      '--no-audit',
      '--no-fund',
      '--registry=https://registry.npmjs.org',
      `--userconfig=${params.emptyConfig}`,
      `--globalconfig=${params.emptyConfig}`,
    ],
    cwd: params.directory,
    signal: params.signal,
    env: params.npmEnv,
  });
}
