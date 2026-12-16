import {EventEmitter} from 'node:events';
import type {spawn} from 'node:child_process';
import {updateCli} from '../../apps/cli/src/updater/cli';
import {describe, expect, spyOn, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseSlashCommand} from '@cosmew/sdk';
import {routeCommand, type CommandHost} from '../../apps/tui/src/shell/commands/main';
import {
  checkForUpdate,
  checkForUpdateQuietly,
  isAllowedRegistryUrl,
  MAX_PEEK_CACHE_AGE_MS,
  peekCachedUpdate,
  readUpdateCache,
  readUserUpdatePreferences,
  writeUpdateCache,
} from '../../apps/cli/src/updater/check';
import {
  compareSemver,
  detectInstallMethod,
  hostReleaseAssetName,
  isNewerVersion,
  isProductionRuntime,
  parseSemver,
} from '../../apps/cli/src/updater/detect';
import {
  packageManagerUpgradeCommand,
  parseSha256Sums,
  replaceStandaloneBinary,
  runSelfUpdate,
} from '../../apps/cli/src/updater/install';

function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-update-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, {recursive: true, force: true}));
}

describe('SemVer parsing and install method detection', () => {
  test('compares stable and prerelease SemVer strings accurately', () => {
    expect(parseSemver('v1.2.3-beta.1')).toEqual({major: 1, minor: 2, patch: 3, prerelease: ['beta', '1']});
    expect(parseSemver('not-a-version')).toBeNull();
    expect(compareSemver('0.2.0', '0.2.0')).toBe(0);
    expect(compareSemver('0.3.0', '0.2.9')).toBe(1);
    expect(compareSemver('0.3.0-beta.1', '0.3.0-beta.2')).toBe(-1);
    expect(compareSemver('0.3.0-beta.2', '0.3.0')).toBe(-1);
    expect(isNewerVersion('0.3.0', '0.2.0')).toBe(true);
    expect(isNewerVersion('0.2.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.2.0-beta.1', '0.2.0')).toBe(false);
  });

  test('detects npm, bun, pnpm, yarn, homebrew, standalone, and source installations', () => {
    const id = (p: string) => p;
    expect(
      detectInstallMethod({
        execPath: '/usr/local/lib/node_modules/cosmew-darwin-arm64/bin/cosmew-darwin-arm64',
        wrapperPath: '/usr/local/lib/node_modules/cosmew/bin/cosmew.cjs',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('npm');

    expect(
      detectInstallMethod({
        execPath: '/Users/dev/.bun/install/global/node_modules/cosmew-darwin-arm64/bin/cosmew-darwin-arm64',
        wrapperPath: '/Users/dev/.bun/install/global/node_modules/cosmew/bin/cosmew.cjs',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('bun');

    expect(
      detectInstallMethod({
        execPath: '/Users/dev/Library/pnpm/global/5/node_modules/cosmew-darwin-arm64/bin/cosmew-darwin-arm64',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('pnpm');

    expect(
      detectInstallMethod({
        execPath: '/Users/dev/.config/yarn/global/node_modules/cosmew-darwin-arm64/bin/cosmew-darwin-arm64',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('yarn');

    expect(
      detectInstallMethod({
        execPath: '/opt/homebrew/Cellar/cosmew/0.2.0/bin/cosmew',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('homebrew');

    expect(
      detectInstallMethod({
        execPath: '/usr/local/bin/cosmew',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('standalone');

    expect(
      detectInstallMethod({
        execPath: 'C:\\Tools\\cosmew-windows-x64.exe',
        modulePath: 'B:\\~BUN\\root\\apps\\cli\\src\\updater\\detect.ts',
        realpath: id,
      }),
    ).toMatchObject({method: 'standalone', isCompiledBinary: true});

    expect(
      detectInstallMethod({
        execPath: '/Users/dev/.bun/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('source');

    expect(
      detectInstallMethod({
        execPath: '/opt/bun/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('source');
  });

  test('identifies production builds strictly from compiled binary or npm wrapper while excluding dev/source/test', () => {
    const id = (p: string) => p;
    expect(
      isProductionRuntime({
        env: {NODE_ENV: 'production'},
        execPath: '/usr/local/bin/cosmew',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }),
    ).toBe(true);

    expect(
      isProductionRuntime({
        env: {NODE_ENV: 'production'},
        execPath: 'C:\\Tools\\cosmew-windows-x64.exe',
        modulePath: 'B:\\~BUN\\root\\apps\\cli\\src\\updater\\detect.ts',
        realpath: id,
      }),
    ).toBe(true);

    expect(
      isProductionRuntime({
        env: {NODE_ENV: 'production', COSMEW_WRAPPER_PATH: '/usr/local/lib/node_modules/cosmew/bin/cosmew.cjs'},
        execPath: '/usr/local/lib/node_modules/cosmew-darwin-arm64/bin/cosmew-darwin-arm64',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        realpath: id,
      }),
    ).toBe(true);

    // Running from source with ~/.bun/bin/bun must not be treated as a production build.
    expect(
      isProductionRuntime({
        env: {NODE_ENV: 'production'},
        execPath: '/Users/dev/.bun/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        realpath: id,
      }),
    ).toBe(false);

    // Test and development environments always disable production startup checks even with compiled paths or override.
    expect(
      isProductionRuntime({
        env: {NODE_ENV: 'test', COSMEW_FORCE_UPDATE_CHECK: '1'},
        execPath: '/usr/local/bin/cosmew',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }),
    ).toBe(false);

    expect(
      isProductionRuntime({
        env: {NODE_ENV: 'development'},
        execPath: '/usr/local/bin/cosmew',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }),
    ).toBe(false);

    // Explicit host verification override works on production NODE_ENV.
    expect(
      isProductionRuntime({
        env: {NODE_ENV: 'production', COSMEW_FORCE_UPDATE_CHECK: '1'},
        execPath: '/Users/dev/.bun/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        realpath: id,
      }),
    ).toBe(true);
  });

  test('validates registry URLs (HTTPS or loopback HTTP only)', () => {
    expect(isAllowedRegistryUrl('https://registry.npmjs.org')).toBe(true);
    expect(isAllowedRegistryUrl('http://127.0.0.1:4873')).toBe(true);
    expect(isAllowedRegistryUrl('http://localhost:4873')).toBe(true);
    expect(isAllowedRegistryUrl('http://evil.example.com')).toBe(false);
    expect(isAllowedRegistryUrl('file:///etc/passwd')).toBe(false);
  });
});

describe('update check caching and user preferences', () => {
  test('queries loopback registry, caches with 0600, and serves cached result within TTL', async () => {
    await withTempDir(async dir => {
      let hits = 0;
      const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(req) {
          hits++;
          const url = new URL(req.url);
          if (url.pathname === '/cosmew/latest') {
            return Response.json({name: 'cosmew', version: '0.3.0'});
          }
          return new Response('not found', {status: 404});
        },
      });
      try {
        const registry = `http://127.0.0.1:${server.port}`;
        const first = await checkForUpdate({
          currentVersion: '0.2.0',
          stateDirectory: dir,
          registry,
          now: () => 1_000_000,
          installMethod: 'npm',
        });
        expect(first.updateAvailable).toBe(true);
        expect(first.latestVersion).toBe('0.3.0');
        expect(first.fromCache).toBe(false);
        expect(hits).toBe(1);

        const cache = readUpdateCache(dir);
        expect(cache?.latestVersion).toBe('0.3.0');
        if (process.platform !== 'win32') {
          expect(lstatSync(join(dir, 'update-check.json')).mode & 0o777).toBe(0o600);
        }

        const second = await checkForUpdate({
          currentVersion: '0.2.0',
          stateDirectory: dir,
          registry,
          now: () => 1_000_500,
          installMethod: 'npm',
        });
        expect(second.fromCache).toBe(true);
        expect(second.latestVersion).toBe('0.3.0');
        expect(hits).toBe(1);
      } finally {
        server.stop(true);
      }
    });
  });

  test('respects COSMEW_NO_UPDATE_CHECK, CI, user settings.json, and swallows network errors quietly', async () => {
    await withTempDir(async dir => {
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({updates: {autoCheck: false, channel: 'beta'}}), 'utf8');
      const prefs = readUserUpdatePreferences(dir, {});
      expect(prefs.autoCheck).toBe(false);
      expect(prefs.channel).toBe('beta');

      let called = false;
      const skipped = await checkForUpdateQuietly({
        stateDirectory: dir,
        env: {},
        fetcher: async () => {
          called = true;
          return Response.json({version: '9.9.9'});
        },
      });
      expect(skipped).toBeNull();
      expect(called).toBe(false);

      const envDisabled = await checkForUpdateQuietly({
        stateDirectory: join(dir, 'clean'),
        env: {COSMEW_NO_UPDATE_CHECK: '1'},
      });
      expect(envDisabled).toBeNull();

      const quietError = await checkForUpdateQuietly({
        stateDirectory: join(dir, 'clean2'),
        env: {NODE_ENV: 'production'},
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        fetcher: async () => {
          throw new Error('network unreachable');
        },
      });
      expect(quietError).toBeNull();
    });
  });

  test('gates quiet startup checks and cache peeks to production builds while preserving forced checks', async () => {
    await withTempDir(async dir => {
      let fetchHits = 0;
      const fetcher = async () => {
        fetchHits++;
        return Response.json({name: 'cosmew', version: '0.4.0'});
      };

      // Source checkout: quiet check is skipped with zero network calls.
      const devQuiet = await checkForUpdateQuietly({
        currentVersion: '0.3.0',
        stateDirectory: dir,
        env: {NODE_ENV: 'production'},
        execPath: '/Users/dev/.bun/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        fetcher,
      });
      expect(devQuiet).toBeNull();
      expect(fetchHits).toBe(0);

      // Compiled production binary: quiet check runs and populates cache.
      const prodQuiet = await checkForUpdateQuietly({
        currentVersion: '0.3.0',
        stateDirectory: dir,
        env: {NODE_ENV: 'production'},
        execPath: '/usr/local/bin/cosmew',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        now: () => 2_000_000,
        fetcher,
      });
      expect(prodQuiet).toMatchObject({
        currentVersion: '0.3.0',
        latestVersion: '0.4.0',
        updateAvailable: true,
        fromCache: false,
      });
      expect(fetchHits).toBe(1);

      // Instant cache peek succeeds in production and returns null in source checkout or when already up to date.
      const peekProd = peekCachedUpdate({
        currentVersion: '0.3.0',
        stateDirectory: dir,
        env: {NODE_ENV: 'production'},
        execPath: '/usr/local/bin/cosmew',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        now: () => 2_000_000 + 24 * 60 * 60 * 1000, // beyond 12h refresh TTL, within 7-day display window
      });
      expect(peekProd).toMatchObject({
        currentVersion: '0.3.0',
        latestVersion: '0.4.0',
        updateAvailable: true,
        fromCache: true,
      });

      const peekSource = peekCachedUpdate({
        currentVersion: '0.3.0',
        stateDirectory: dir,
        env: {NODE_ENV: 'production'},
        execPath: '/Users/dev/.bun/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        now: () => 2_001_000,
      });
      expect(peekSource).toBeNull();

      const peekUpToDate = peekCachedUpdate({
        currentVersion: '0.4.0',
        stateDirectory: dir,
        env: {NODE_ENV: 'production'},
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        now: () => 2_001_000,
      });
      expect(peekUpToDate).toBeNull();

      const peekExpired = peekCachedUpdate({
        currentVersion: '0.3.0',
        stateDirectory: dir,
        env: {NODE_ENV: 'production'},
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        now: () => 2_000_000 + MAX_PEEK_CACHE_AGE_MS + 1,
      });
      expect(peekExpired).toBeNull();

      const peekDisabled = peekCachedUpdate({
        currentVersion: '0.3.0',
        stateDirectory: dir,
        env: {NODE_ENV: 'production', COSMEW_NO_UPDATE_CHECK: '1'},
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        now: () => 2_001_000,
      });
      expect(peekDisabled).toBeNull();

      // Explicit forced check (e.g. /update check) still runs in source checkouts.
      writeUpdateCache(dir, {
        checkedAt: 2_000_000,
        channel: 'latest',
        latestVersion: '0.4.0',
        registry: 'https://registry.npmjs.org',
      });
      const forcedInSource = await checkForUpdateQuietly({
        currentVersion: '0.3.0',
        stateDirectory: dir,
        force: true,
        env: {NODE_ENV: 'production'},
        execPath: '/Users/dev/.bun/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        fetcher,
      });
      expect(forcedInSource?.updateAvailable).toBe(true);
      expect(fetchHits).toBe(2);
    });
  });
});

describe('self-update execution (package managers, source, and SHA-256 standalone)', () => {
  test('builds exact upgrade commands per package manager and executes via runner', async () => {
    expect(packageManagerUpgradeCommand('npm', '0.3.0', undefined, 'linux')).toEqual({
      command: 'npm',
      args: ['install', '-g', 'cosmew@0.3.0'],
    });
    expect(packageManagerUpgradeCommand('bun', '0.3.0', undefined, 'linux')).toEqual({
      command: 'bun',
      args: ['add', '-g', 'cosmew@0.3.0'],
    });
    expect(packageManagerUpgradeCommand('pnpm', '0.3.0', undefined, 'linux')).toEqual({
      command: 'pnpm',
      args: ['add', '-g', 'cosmew@0.3.0'],
    });
    expect(packageManagerUpgradeCommand('yarn', '0.3.0', undefined, 'linux')).toEqual({
      command: 'yarn',
      args: ['global', 'add', 'cosmew@0.3.0'],
    });
    expect(packageManagerUpgradeCommand('homebrew', '0.3.0', undefined, 'linux')).toEqual({
      command: 'brew',
      args: ['upgrade', 'cosmew'],
    });

    await withTempDir(async dir => {
      const invoked: Array<{command: string; args: string[]}> = [];
      const result = await runSelfUpdate({
        currentVersion: '0.2.0',
        targetVersion: '0.3.0',
        method: 'npm',
        platform: 'linux',
        stateDirectory: dir,
        retireBackends: false,
        runner: async req => {
          invoked.push({command: req.command, args: req.args});
          return {exitCode: 0, stdout: 'added 1 package', stderr: ''};
        },
      });
      expect(result.status).toBe('updated');
      expect(result.restartRequired).toBe(true);
      expect(invoked).toEqual([{command: 'npm', args: ['install', '-g', 'cosmew@0.3.0']}]);
    });
  });

  test('schedules Windows package managers after this process exits and reports success in CLI output', async () => {
    await withTempDir(async dir => {
      const cases = [
        ['npm', ['npm.cmd', 'install', '-g', 'cosmew@0.3.0']],
        ['pnpm', ['pnpm.cmd', 'add', '-g', 'cosmew@0.3.0']],
        ['yarn', ['yarn.cmd', 'global', 'add', 'cosmew@0.3.0']],
        ['bun', ['add', '-g', 'cosmew@0.3.0']],
      ] as const;
      for (const [method, expectedArgv] of cases) {
        const child = new EventEmitter();
        let unrefed = false;
        const spawnImpl = ((command: string, args: string[], options: Parameters<typeof spawn>[2]) => {
          expect(command).toMatch(/powershell\.exe$/i);
          expect(args).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive']));
          expect(args.at(-1)).toContain('Wait-Process -Id $ownerPid');
          expect(options).toMatchObject({detached: true, windowsHide: true, shell: false});
          expect(options?.env?.COSMEW_UPDATE_PID).toBe(String(process.pid));
          expect(JSON.parse(options?.env?.COSMEW_UPDATE_ARGS ?? '{}').argv).toEqual(
            method === 'bun' ? expectedArgv : ['/d', '/s', '/c', ...expectedArgv],
          );
          expect(options?.env?.COSMEW_UPDATE_COMMAND).toBe(method === 'bun' ? 'bun' : 'cmd.exe');
          expect(options?.stdio).toEqual(['ignore', expect.any(Number), expect.any(Number)]);
          queueMicrotask(() => child.emit('spawn'));
          return Object.assign(child, {
            unref: () => {
              unrefed = true;
            },
          });
        }) as unknown as typeof spawn;
        const result = await runSelfUpdate({
          currentVersion: '0.2.0',
          targetVersion: '0.3.0',
          method,
          platform: 'win32',
          stateDirectory: dir,
          env: {},
          spawnImpl,
          runner: async () => {
            throw new Error('Windows install must be detached');
          },
        });
        expect(result).toMatchObject({status: 'scheduled', targetVersion: '0.3.0'});
        expect(result.message).toContain('Quit all Cosmew windows');
        expect(unrefed).toBe(true);
        expect(existsSync(result.logPath!)).toBe(true);
        if (method !== 'npm') continue;
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        try {
          expect(await updateCli([], async () => result)).toBe(0);
          expect(stdout.mock.calls[0]?.[0]).toBe(result.message + '\n');
          expect(await updateCli(['--json'], async () => result)).toBe(0);
          expect(JSON.parse(String(stdout.mock.calls[1]?.[0]))).toMatchObject({
            status: 'scheduled',
            logPath: result.logPath,
          });
        } finally {
          stdout.mockRestore();
        }
      }
    });
  });

  test('rejects unsafe Windows update inputs before launching a helper', async () => {
    await withTempDir(async dir => {
      for (const input of [
        {targetVersion: '0.3.0&echo'},
        {targetVersion: '0.3.0-alpha..1'},
        {registry: 'http://registry.example'},
        {registry: 'https://registry.example/a&b'},
      ]) {
        let spawned = false;
        const result = await runSelfUpdate({
          currentVersion: '0.2.0',
          targetVersion: '0.3.0',
          method: 'npm',
          platform: 'win32',
          stateDirectory: dir,
          env: {},
          ...input,
          spawnImpl: (() => {
            spawned = true;
            throw new Error('unexpected spawn');
          }) as typeof spawn,
          runner: async () => ({exitCode: 0, stdout: '', stderr: ''}),
        });
        expect(result.status).toBe('failed');
        expect(spawned).toBe(false);
      }
    });
  });

  test('never overwrites a source checkout and instructs git pull', async () => {
    await withTempDir(async dir => {
      const result = await runSelfUpdate({
        currentVersion: '0.2.0',
        targetVersion: '0.3.0',
        method: 'source',
        stateDirectory: dir,
        retireBackends: false,
      });
      expect(result.status).toBe('manual');
      expect(result.message).toContain('git pull');
    });
  });

  test('standalone Windows swap preserves the old binary under its backup name', async () => {
    await withTempDir(async dir => {
      const execPath = join(dir, 'cosmew.exe');
      const asset = 'cosmew-windows-x64.exe';
      const binary = 'new binary';
      writeFileSync(execPath, 'old binary');
      await replaceStandaloneBinary({
        targetVersion: '0.3.0',
        execPath,
        platform: 'win32',
        arch: 'x64',
        fetcher: async url =>
          new Response(
            String(url).endsWith('/SHA256SUMS.txt')
              ? `${createHash('sha256').update(binary).digest('hex')}  ${asset}\n`
              : binary,
          ),
      });
      expect(readFileSync(execPath, 'utf8')).toBe(binary);
      expect(readFileSync(execPath + '.old', 'utf8')).toBe('old binary');
    });
  });

  test('standalone update verifies SHA-256 against SHA256SUMS.txt and rejects tampered binaries', async () => {
    await withTempDir(async dir => {
      const asset = hostReleaseAssetName('darwin', 'arm64')!;
      const goodBytes = Buffer.from('#!/bin/sh\necho cosmew 0.3.0\n', 'utf8');
      const goodSha = createHash('sha256').update(goodBytes).digest('hex');
      const badSha = '0'.repeat(64);
      let serveTampered = false;

      expect(parseSha256Sums(`${goodSha}  ${asset}\n`).get(asset)).toBe(goodSha);

      const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === `/v0.3.0/SHA256SUMS.txt`) {
            return new Response(`${serveTampered ? badSha : goodSha}  ${asset}\n`);
          }
          if (url.pathname === `/v0.3.0/${asset}`) {
            return new Response(goodBytes);
          }
          return new Response('not found', {status: 404});
        },
      });

      try {
        const binDir = join(dir, 'bin');
        mkdirSync(binDir, {recursive: true});
        const exePath = join(binDir, 'cosmew');
        writeFileSync(exePath, 'old-binary-v0.2.0', 'utf8');
        if (process.platform !== 'win32') chmodSync(exePath, 0o755);

        serveTampered = true;
        const failed = await runSelfUpdate({
          currentVersion: '0.2.0',
          targetVersion: '0.3.0',
          method: 'standalone',
          execPath: exePath,
          platform: 'darwin',
          arch: 'arm64',
          stateDirectory: dir,
          releaseBaseUrl: `http://127.0.0.1:${server.port}`,
          retireBackends: false,
        });
        expect(failed.status).toBe('failed');
        expect(failed.message).toContain('SHA-256 verification failed');
        expect(readFileSync(exePath, 'utf8')).toBe('old-binary-v0.2.0');

        serveTampered = false;
        const updated = await runSelfUpdate({
          currentVersion: '0.2.0',
          targetVersion: '0.3.0',
          method: 'standalone',
          execPath: exePath,
          platform: 'darwin',
          arch: 'arm64',
          stateDirectory: dir,
          releaseBaseUrl: `http://127.0.0.1:${server.port}`,
          retireBackends: false,
        });
        expect(updated.status).toBe('updated');
        expect(readFileSync(exePath)).toEqual(goodBytes);
        expect(existsSync(join(binDir, 'cosmew.old'))).toBe(false);
      } finally {
        server.stop(true);
      }
    });
  });
});

describe('TUI /update and /upgrade slash commands', () => {
  test('parses /update and /upgrade as active SDK commands and dispatches to CommandHost', async () => {
    const parsedUpdate = parseSlashCommand('/update check');
    expect(parsedUpdate.error).toBeUndefined();
    expect(parsedUpdate.definition?.handler).toBe('update');
    expect(parsedUpdate.args).toBe('check');

    const parsedUpgrade = parseSlashCommand('/upgrade 0.3.0');
    expect(parsedUpgrade.error).toBeUndefined();
    expect(parsedUpgrade.definition?.handler).toBe('update');
    expect(parsedUpgrade.args).toBe('0.3.0');

    const notices: string[] = [];
    const host: CommandHost = {
      client: {} as CommandHost['client'],
      busy: () => false,
      open: () => {},
      notice: text => notices.push(text),
      reset: () => {},
      submit: () => false,
      exit: () => {},
      checkForUpdate: async () => ({
        currentVersion: '0.2.0',
        latestVersion: '0.3.0',
        updateAvailable: true,
        installMethod: 'npm',
      }),
      runUpdate: async opts => ({
        status: 'updated',
        currentVersion: '0.2.0',
        targetVersion: opts?.targetVersion ?? '0.3.0',
        installMethod: 'npm',
        restartRequired: true,
        message: `Updated Cosmew to v${opts?.targetVersion ?? '0.3.0'} via npm.`,
      }),
    };

    await routeCommand(host, '/update check');
    expect(notices[0]).toContain('Update available: Cosmew v0.3.0');

    await routeCommand(host, '/upgrade 0.3.0');
    expect(notices[1]).toContain('Updated Cosmew to v0.3.0 via npm.');
    host.runUpdate = async () => ({
      status: 'scheduled',
      currentVersion: '0.2.0',
      targetVersion: '0.3.0',
      installMethod: 'npm',
      message: 'Update to v0.3.0 scheduled. Quit all Cosmew windows to finish.',
    });
    await routeCommand(host, '/update');
    expect(notices[2]).toContain('Quit all Cosmew windows');
  });
});
