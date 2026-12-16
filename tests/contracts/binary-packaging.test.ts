import {describe, expect, test} from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {buildBackendSpawnArgs} from '../../apps/cli/src/backend/main';
import {
  assertTargetsBuildable,
  BINARY_TARGETS,
  formatBuildBinaryHelp,
  parseBuildBinaryCliArgs,
  resolveTargets,
  stubUnavailableOpentuiMusl,
} from '../../scripts/build-binary';
import {
  generateWrapperBinSource,
  MAIN_NPM_PACKAGE,
  resolvePlatformTarget,
  stageNpmPackages,
} from '../../scripts/stage-npm-packages';
import {inferDistTag, publishStagedPackages} from '../../scripts/publish-npm';

function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-pkg-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, {recursive: true, force: true}));
}

describe('compiled binary backend spawn arguments', () => {
  test('omits cliEntryPath and bun flags when running inside a compiled /$bunfs/ binary', () => {
    const args = buildBackendSpawnArgs({
      execPath: '/usr/local/bin/cosmew',
      modulePath: '/$bunfs/root/apps/cli/src/backend/main.ts',
      workspace: '/tmp/project',
      connectMcp: true,
      permissionArgs: ['--permission-mode', 'acceptEdits'],
    });
    expect(args).toEqual([
      '/usr/local/bin/cosmew',
      '__backend',
      '--workspace',
      '/tmp/project',
      '--connect-mcp',
      '--permission-mode',
      'acceptEdits',
    ]);
  });

  test('omits cliEntryPath and bun flags when running inside a Windows B:\\~BUN compiled binary', () => {
    for (const modulePath of [
      'B:\\~BUN\\root\\apps\\cli\\src\\backend\\main.ts',
      'B:/~BUN/root/apps/cli/src/backend/main.ts',
    ]) {
      const execPath =
        'C:\\Users\\user\\AppData\\Roaming\\npm\\node_modules\\cosmew-windows-x64\\bin\\cosmew-windows-x64.exe';
      const args = buildBackendSpawnArgs({
        execPath,
        modulePath,
        workspace: '/tmp/project',
        connectMcp: true,
        permissionArgs: ['--permission-mode', 'acceptEdits'],
      });
      expect(args).toEqual([
        execPath,
        '__backend',
        '--workspace',
        '/tmp/project',
        '--connect-mcp',
        '--permission-mode',
        'acceptEdits',
      ]);
    }
  });

  test('includes --config=/dev/null, --no-env-file and cliEntryPath when running from source', () => {
    const args = buildBackendSpawnArgs({
      execPath: '/opt/bun/bin/bun',
      cliEntryPath: '/repo/apps/cli/src/index.ts',
      modulePath: '/repo/apps/cli/src/backend/main.ts',
      workspace: '/tmp/project',
    });
    expect(args).toEqual([
      '/opt/bun/bin/bun',
      '--config=/dev/null',
      '--no-env-file',
      '/repo/apps/cli/src/index.ts',
      '__backend',
      '--workspace',
      '/tmp/project',
    ]);
  });
});

describe('npm multi-platform staging and wrapper execution', () => {
  test('stages main wrapper and all 5 platform packages with pinned optionalDependencies', async () => {
    await withTempDir(dir => {
      const binDir = join(dir, 'bin');
      const outDir = join(dir, 'npm');
      mkdirSync(binDir, {recursive: true});
      for (const spec of Object.values(BINARY_TARGETS)) {
        writeFileSync(join(binDir, spec.filename), `fake-binary-${spec.key}\n`, 'utf8');
      }

      const result = stageNpmPackages({binDir, outDir, version: '0.3.0'});
      expect(result.mainPackage.name).toBe(MAIN_NPM_PACKAGE);
      expect(result.platformPackages).toHaveLength(5);

      const mainPkg = JSON.parse(readFileSync(join(result.mainPackage.dir, 'package.json'), 'utf8')) as {
        name: string;
        version: string;
        license?: string;
        files?: string[];
        bin: Record<string, string>;
        optionalDependencies: Record<string, string>;
        scripts?: Record<string, string>;
      };
      expect(mainPkg.name).toBe('cosmew');
      expect(mainPkg.version).toBe('0.3.0');
      expect(mainPkg.license).toBe('MIT');
      expect(mainPkg.files).toContain('LICENSE');
      expect(existsSync(join(result.mainPackage.dir, 'LICENSE'))).toBe(true);
      expect(mainPkg.bin).toEqual({cosmew: 'bin/cosmew.cjs'});
      expect(mainPkg.scripts).toBeUndefined();
      expect(mainPkg.optionalDependencies).toEqual({
        'cosmew-darwin-arm64': '0.3.0',
        'cosmew-darwin-x64': '0.3.0',
        'cosmew-linux-x64': '0.3.0',
        'cosmew-linux-arm64': '0.3.0',
        'cosmew-windows-x64': '0.3.0',
      });

      for (const spec of Object.values(BINARY_TARGETS)) {
        const platDir = join(outDir, spec.npmPackage);
        const platPkg = JSON.parse(readFileSync(join(platDir, 'package.json'), 'utf8')) as {
          name: string;
          version: string;
          license?: string;
          files?: string[];
          os: string[];
          cpu: string[];
          libc?: string[];
          preferUnplugged: boolean;
        };
        expect(platPkg.name).toBe(spec.npmPackage);
        expect(platPkg.version).toBe('0.3.0');
        expect(platPkg.license).toBe('MIT');
        expect(platPkg.files).toContain('LICENSE');
        expect(existsSync(join(platDir, 'LICENSE'))).toBe(true);
        expect(platPkg.os).toEqual([spec.platform]);
        expect(platPkg.cpu).toEqual([spec.arch]);
        if (spec.platform === 'linux') {
          expect(platPkg.libc).toEqual(['glibc']);
        } else {
          expect(platPkg.libc).toBeUndefined();
        }
        expect(platPkg.preferUnplugged).toBe(true);
        expect(existsSync(join(platDir, 'bin', spec.filename))).toBe(true);
        expect(existsSync(join(platDir, 'skills', 'skill-creator', 'SKILL.md'))).toBe(true);
      }
    });
  });

  test('fails fast on missing platform binaries unless allowPartial is set', async () => {
    await withTempDir(dir => {
      const binDir = join(dir, 'bin');
      const outDir = join(dir, 'npm');
      mkdirSync(binDir, {recursive: true});
      writeFileSync(join(binDir, 'cosmew-darwin-arm64'), 'fake', 'utf8');

      expect(() => stageNpmPackages({binDir, outDir, version: '0.3.0'})).toThrow(/Missing compiled binaries/);
      const partial = stageNpmPackages({binDir, outDir, version: '0.3.0', allowPartial: true});
      expect(partial.platformPackages).toHaveLength(1);
    });
  });

  test('Node.js wrapper forwards args, exit code, and COSMEW_WRAPPER_PATH', async () => {
    if (process.platform === 'win32') return;
    await withTempDir(dir => {
      const wrapperPath = join(dir, 'cosmew.cjs');
      const fakeBin = join(dir, 'fake-cosmew');
      writeFileSync(wrapperPath, generateWrapperBinSource(), 'utf8');
      chmodSync(wrapperPath, 0o755);
      writeFileSync(fakeBin, `#!/bin/sh\nprintf 'ARGS=%s|WRAPPER=%s\\n' "$*" "$COSMEW_WRAPPER_PATH"\nexit 7\n`, 'utf8');
      chmodSync(fakeBin, 0o755);

      const run = spawnSync('node', [wrapperPath, 'update', '--check'], {
        encoding: 'utf8',
        env: {...process.env, COSMEW_BINARY_PATH: fakeBin},
      });
      expect(run.status).toBe(7);
      expect(run.stdout).toContain('ARGS=update --check|');
      expect(run.stdout).toContain(`WRAPPER=${realpathSync(wrapperPath)}`);
    });
  });

  test('resolves platform target specs and infers npm dist-tags correctly', () => {
    expect(resolvePlatformTarget('darwin', 'arm64')?.npmPackage).toBe('cosmew-darwin-arm64');
    expect(resolvePlatformTarget('win32', 'x64')?.filename).toBe('cosmew-windows-x64.exe');
    expect(resolvePlatformTarget('freebsd', 'x64')).toBeUndefined();

    expect(inferDistTag('0.3.0')).toBe('latest');
    expect(inferDistTag('0.3.0-beta.2')).toBe('beta');
    expect(inferDistTag('0.3.0-rc.1')).toBe('rc');
    expect(inferDistTag('0.3.0-1')).toBe('next');
  });

  test('parseBuildBinaryCliArgs accepts --no-checksum alongside release build flags', () => {
    const {values} = parseBuildBinaryCliArgs([
      '--target',
      'darwin-arm64',
      '--outdir',
      'dist/bin',
      '--smoke',
      '--no-checksum',
    ]);
    expect(values.target).toBe('darwin-arm64');
    expect(values.outdir).toBe('dist/bin');
    expect(values.smoke).toBe(true);
    expect(values.checksum).toBe(false);
    expect(values.minify).toBe(true);
  });

  test('assertTargetsBuildable fails fast for --all without opt-in and help explains native matrix builds', () => {
    const allTargets = resolveTargets({all: true});
    expect(() =>
      assertTargetsBuildable(allTargets, {
        host: 'darwin-arm64',
        platform: 'darwin',
        arch: 'arm64',
        all: true,
        allowBrokenCrossCompile: false,
      }),
    ).toThrow(/\.github\/workflows\/release\.yml/);

    const cross = assertTargetsBuildable(allTargets, {
      host: 'darwin-arm64',
      platform: 'darwin',
      arch: 'arm64',
      all: true,
      allowBrokenCrossCompile: true,
    });
    expect(cross).toHaveLength(4);
    expect(cross.some(t => t.key === 'darwin-arm64')).toBe(false);

    expect(
      assertTargetsBuildable([BINARY_TARGETS['linux-x64']], {
        host: 'linux-x64',
        platform: 'linux',
        arch: 'x64',
      }),
    ).toEqual([]);

    const help = formatBuildBinaryHelp();
    expect(help).toContain('--all');
    expect(help).toContain('--allow-broken-cross-compile');
    expect(help).toContain('.github/workflows/release.yml');

    const buildScriptSource = readFileSync(join(import.meta.dir, '../../scripts/build-binary.ts'), 'utf8');
    expect(buildScriptSource).not.toContain('stubOptionalDevtools');
    expect(buildScriptSource).not.toContain('react-devtools-core');
  });

  test('stubUnavailableOpentuiMusl stubs missing -musl OpenTUI bindings to cosmew-stub', () => {
    type ResolveHook = {
      filter: RegExp;
      cb: (args: {path: string; importer: string}) => {path: string; namespace?: string} | undefined;
    };
    type LoadHook = {
      filter: RegExp;
      namespace?: string;
      cb: () => {contents: string; loader: string};
    };
    const resolves: ResolveHook[] = [];
    const loads: LoadHook[] = [];

    stubUnavailableOpentuiMusl.setup({
      onResolve(opts: {filter: RegExp}, cb: ResolveHook['cb']) {
        resolves.push({filter: opts.filter, cb});
      },
      onLoad(opts: {filter: RegExp; namespace?: string}, cb: LoadHook['cb']) {
        loads.push({filter: opts.filter, namespace: opts.namespace, cb});
      },
    } as unknown as Parameters<typeof stubUnavailableOpentuiMusl.setup>[0]);

    expect(resolves).toHaveLength(1);
    expect(loads).toHaveLength(1);
    const resolveHook = resolves[0]!;
    const loadHook = loads[0]!;
    expect(loadHook.namespace).toBe('cosmew-stub');

    for (const specifier of ['@opentui/core-linux-arm64-musl', '@opentui/core-linux-x64-musl']) {
      expect(resolveHook.filter.test(specifier)).toBe(true);
      expect(loadHook.filter.test(specifier)).toBe(true);
      expect(resolveHook.cb({path: specifier, importer: ''})).toEqual({
        path: specifier,
        namespace: 'cosmew-stub',
      });
    }
    expect(resolveHook.filter.test('@opentui/core-linux-arm64')).toBe(false);
    expect(loadHook.cb()).toEqual({contents: 'export default "";', loader: 'js'});
  });

  test('publishStagedPackages publishes platform packages and verifies registry visibility before wrapper', async () => {
    await withTempDir(async dir => {
      const binDir = join(dir, 'bin');
      const outDir = join(dir, 'npm');
      mkdirSync(binDir, {recursive: true});
      for (const spec of Object.values(BINARY_TARGETS)) {
        writeFileSync(join(binDir, spec.filename), `bin-${spec.key}`, 'utf8');
      }
      stageNpmPackages({binDir, outDir, version: '0.4.0'});

      const published = new Set<string>();
      const order: string[] = [];
      const results = await publishStagedPackages({
        dir: outDir,
        provenance: true,
        registry: 'https://registry.npmjs.org',
        pollIntervalMs: 5,
        pollTimeoutMs: 500,
        fetcher: async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const parsed = new URL(url);
          expect(parsed.searchParams.get('t')).toBeTruthy();
          expect((init?.headers as Record<string, string> | undefined)?.['cache-control']).toContain('no-cache');
          const match = /\/([^/]+)\/0\.4\.0$/.exec(parsed.pathname);
          const name = match ? decodeURIComponent(match[1]!) : '';
          return new Response(published.has(name) ? '{"version":"0.4.0"}' : '{}', {
            status: published.has(name) ? 200 : 404,
          });
        },
        execNpm: (args, cwd) => {
          const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as {name: string};
          order.push(pkg.name);
          expect(args).toContain('--provenance');
          expect(args).toContain('--access');
          expect(args).toContain('public');
          expect(args).not.toContain('--registry');
          published.add(pkg.name);
          return {status: 0, stdout: 'ok', stderr: ''};
        },
      });

      expect(results).toHaveLength(6);
      expect(results.every(r => r.status === 'published')).toBe(true);
      expect(order[order.length - 1]).toBe('cosmew');
      expect(order.slice(0, 5).sort()).toEqual(
        Object.values(BINARY_TARGETS)
          .map(t => t.npmPackage)
          .sort(),
      );
    });
  });

  test('publishStagedPackages forwards --otp to npm publish when provided', async () => {
    await withTempDir(async dir => {
      const binDir = join(dir, 'bin');
      const outDir = join(dir, 'npm');
      mkdirSync(binDir, {recursive: true});
      writeFileSync(join(binDir, 'cosmew-darwin-arm64'), 'bin-darwin-arm64', 'utf8');
      stageNpmPackages({binDir, outDir, version: '0.4.0', allowPartial: true});

      const recordedArgs: string[][] = [];
      const results = await publishStagedPackages({
        dir: outDir,
        allowPartial: true,
        otp: '123456',
        pollIntervalMs: 5,
        pollTimeoutMs: 500,
        fetcher: async () => new Response('{"version":"0.4.0"}', {status: 200}),
        execNpm: args => {
          recordedArgs.push(args);
          return {status: 0, stdout: 'ok', stderr: ''};
        },
      });

      expect(results).toHaveLength(2);
      for (const args of recordedArgs) {
        const otpIndex = args.indexOf('--otp');
        expect(otpIndex).toBeGreaterThanOrEqual(0);
        expect(args[otpIndex + 1]).toBe('123456');
      }
    });
  });

  test('publishStagedPackages appends trailing slash only for non-default registry', async () => {
    await withTempDir(async dir => {
      const binDir = join(dir, 'bin');
      const outDir = join(dir, 'npm');
      mkdirSync(binDir, {recursive: true});
      writeFileSync(join(binDir, 'cosmew-darwin-arm64'), 'bin-darwin-arm64', 'utf8');
      stageNpmPackages({binDir, outDir, version: '0.4.0', allowPartial: true});

      const published = new Set<string>();
      const recordedArgs: string[][] = [];
      await publishStagedPackages({
        dir: outDir,
        allowPartial: true,
        registry: 'https://custom.registry.example',
        pollIntervalMs: 5,
        pollTimeoutMs: 500,
        fetcher: async (input: string | URL | Request) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const match = /\/([^/]+)\/0\.4\.0$/.exec(new URL(url).pathname);
          const name = match ? decodeURIComponent(match[1]!) : '';
          return new Response(published.has(name) ? '{"version":"0.4.0"}' : '{}', {
            status: published.has(name) ? 200 : 404,
          });
        },
        execNpm: (args, cwd) => {
          const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as {name: string};
          recordedArgs.push(args);
          published.add(pkg.name);
          return {status: 0, stdout: 'ok', stderr: ''};
        },
      });

      expect(recordedArgs).toHaveLength(2);
      for (const args of recordedArgs) {
        const regIndex = args.indexOf('--registry');
        expect(regIndex).toBeGreaterThanOrEqual(0);
        expect(args[regIndex + 1]).toBe('https://custom.registry.example/');
      }
    });
  });

  test('publishStagedPackages uses npm pack --dry-run for already-published versions during dry-run', async () => {
    await withTempDir(async dir => {
      const binDir = join(dir, 'bin');
      const outDir = join(dir, 'npm');
      mkdirSync(binDir, {recursive: true});
      writeFileSync(join(binDir, 'cosmew-darwin-arm64'), 'bin-darwin-arm64', 'utf8');
      stageNpmPackages({binDir, outDir, version: '0.4.0', allowPartial: true});

      const recordedCalls: {pkg: string; args: string[]}[] = [];
      const results = await publishStagedPackages({
        dir: outDir,
        allowPartial: true,
        dryRun: true,
        fetcher: async (input: string | URL | Request) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const alreadyPublished = url.includes('/cosmew-darwin-arm64/0.4.0');
          return new Response(alreadyPublished ? '{"version":"0.4.0"}' : '{}', {
            status: alreadyPublished ? 200 : 404,
          });
        },
        execNpm: (args, cwd) => {
          const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as {name: string};
          recordedCalls.push({pkg: pkg.name, args});
          return {status: 0, stdout: 'ok', stderr: ''};
        },
      });

      expect(results).toEqual([
        {name: 'cosmew-darwin-arm64', version: '0.4.0', status: 'already-published'},
        {name: 'cosmew', version: '0.4.0', status: 'dry-run'},
      ]);
      expect(recordedCalls[0]).toEqual({pkg: 'cosmew-darwin-arm64', args: ['pack', '--dry-run']});
      expect(recordedCalls[1]?.pkg).toBe('cosmew');
      expect(recordedCalls[1]?.args).toContain('publish');
      expect(recordedCalls[1]?.args).toContain('--dry-run');
    });
  });

  test('waitForRegistryVersion uses distinct cache-busting tokens on each poll to bypass CDN negative 404 caching', async () => {
    const seenUrls: string[] = [];
    const seenTokens = new Set<string>();
    const {waitForRegistryVersion} = await import('../../scripts/publish-npm.ts');
    await waitForRegistryVersion('cosmew-darwin-arm64', '0.4.0', {
      intervalMs: 5,
      timeoutMs: 500,
      fetcher: async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        seenUrls.push(url);
        const token = new URL(url).searchParams.get('t');
        expect(token).toBeTruthy();
        seenTokens.add(token!);
        return new Response(seenUrls.length >= 3 ? '{"version":"0.4.0"}' : '{}', {
          status: seenUrls.length >= 3 ? 200 : 404,
        });
      },
    });
    expect(seenUrls).toHaveLength(3);
    expect(seenTokens.size).toBe(3);
  });
});

test.skipIf(process.platform === 'win32')(
  'release reruns verify published bytes before uploading missing assets',
  async () => {
    const workflow = readFileSync(
      fileURLToPath(new URL('../../.github/workflows/release.yml', import.meta.url)),
      'utf8',
    );
    const step = workflow.split('      - name: Create or update GitHub Release\n')[1]!.split('      - name:')[0]!;
    const script = step.split('        run: |\n')[1]!;
    await withTempDir(dir => {
      const remote = join(dir, 'published');
      const bin = join(dir, 'dist/bin');
      mkdirSync(remote);
      mkdirSync(bin, {recursive: true});
      const assets = [
        'cosmew-darwin-arm64',
        'cosmew-darwin-x64',
        'cosmew-linux-x64',
        'cosmew-linux-arm64',
        'cosmew-windows-x64.exe',
        'cosmew-darwin-arm64.tar.gz',
        'cosmew-darwin-x64.tar.gz',
        'cosmew-linux-x64.tar.gz',
        'cosmew-linux-arm64.tar.gz',
        'cosmew-windows-x64.zip',
        'SHA256SUMS.txt',
      ];
      const missing = 'cosmew-windows-x64.zip';
      for (const asset of assets) {
        writeFileSync(join(bin, asset), asset);
        if (asset !== missing) writeFileSync(join(remote, asset), asset);
      }
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/bash
set -euo pipefail
[[ "$1" == release ]]
case "$2" in
  view) (cd "$REMOTE" && printf '%s\n' *) ;;
  download)
    [[ "$4" == --pattern && "$6" == --dir ]]
    cp "$REMOTE/$5" "$7/$5"
    ;;
  upload)
    shift 3
    printf '%s\n' "$@" >> "$UPLOAD_LOG"
    for file in "$@"; do
      [[ ! -e "$REMOTE/${'\$'}{file##*/}" ]]
      cp "$file" "$REMOTE/"
    done
    ;;
  *) exit 2 ;;
esac
`,
        {mode: 0o700},
      );
      const log = join(dir, 'upload.log');
      const run = () =>
        spawnSync('bash', ['-c', script], {
          cwd: dir,
          env: {...process.env, PATH: dir + ':' + process.env.PATH, TAG: 'v0.5.1', REMOTE: remote, UPLOAD_LOG: log},
          encoding: 'utf8',
        });
      writeFileSync(join(remote, 'cosmew-windows-x64.exe'), 'different published bytes');
      const mismatch = run();
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain('cosmew-windows-x64.exe');
      expect(mismatch.stderr).toContain('SHA-256');
      expect(existsSync(log)).toBe(false);

      writeFileSync(join(remote, 'cosmew-windows-x64.exe'), 'cosmew-windows-x64.exe');
      const recover = run();
      expect(recover.stderr).toBe('');
      expect(recover.status).toBe(0);
      expect(readFileSync(log, 'utf8').trim()).toBe('dist/bin/' + missing);

      const repeat = run();
      expect(repeat.status).toBe(0);
      expect(readFileSync(log, 'utf8').trim()).toBe('dist/bin/' + missing);
    });
  },
);
