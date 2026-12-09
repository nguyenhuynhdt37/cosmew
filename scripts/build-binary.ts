import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import type {BunPlugin} from 'bun';
import {solidPlugin} from '../apps/tui/src/solid/plugin.ts';

export type BinaryTargetKey = 'darwin-arm64' | 'darwin-x64' | 'linux-x64' | 'linux-arm64' | 'windows-x64';

export type BunCompileTarget =
  'bun-darwin-arm64' | 'bun-darwin-x64' | 'bun-linux-x64' | 'bun-linux-arm64' | 'bun-windows-x64';

export interface BinaryTargetSpec {
  key: BinaryTargetKey;
  bunTarget: BunCompileTarget;
  npmPackage: string;
  filename: string;
  platform: NodeJS.Platform;
  arch: string;
  libc?: readonly ('glibc' | 'musl')[];
}

export const BINARY_TARGETS: Record<BinaryTargetKey, BinaryTargetSpec> = {
  'darwin-arm64': {
    key: 'darwin-arm64',
    bunTarget: 'bun-darwin-arm64',
    npmPackage: 'cosmew-darwin-arm64',
    filename: 'cosmew-darwin-arm64',
    platform: 'darwin',
    arch: 'arm64',
  },
  'darwin-x64': {
    key: 'darwin-x64',
    bunTarget: 'bun-darwin-x64',
    npmPackage: 'cosmew-darwin-x64',
    filename: 'cosmew-darwin-x64',
    platform: 'darwin',
    arch: 'x64',
  },
  'linux-x64': {
    key: 'linux-x64',
    bunTarget: 'bun-linux-x64',
    npmPackage: 'cosmew-linux-x64',
    filename: 'cosmew-linux-x64',
    platform: 'linux',
    arch: 'x64',
    libc: ['glibc'],
  },
  'linux-arm64': {
    key: 'linux-arm64',
    bunTarget: 'bun-linux-arm64',
    npmPackage: 'cosmew-linux-arm64',
    filename: 'cosmew-linux-arm64',
    platform: 'linux',
    arch: 'arm64',
    libc: ['glibc'],
  },
  'windows-x64': {
    key: 'windows-x64',
    bunTarget: 'bun-windows-x64',
    npmPackage: 'cosmew-windows-x64',
    filename: 'cosmew-windows-x64.exe',
    platform: 'win32',
    arch: 'x64',
  },
};

export function hostTargetKey(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): BinaryTargetKey | undefined {
  const os = platform === 'win32' ? 'windows' : platform;
  const candidate = `${os}-${arch}` as BinaryTargetKey;
  return candidate in BINARY_TARGETS ? candidate : undefined;
}

/**
 * Resolve one or all release binary targets.
 *
 * Passing `all: true` (`--all` / `bun run build:binary:all`) selects every target in `BINARY_TARGETS`.
 * Because `@opentui/core` and `@napi-rs/keyring` ship native per-OS/arch bindings, production builds
 * must compile each target on its native runner (`.github/workflows/release.yml`); running `--all` on a
 * single machine fails fast unless `--allow-broken-cross-compile` is passed explicitly for local testing.
 */
export function resolveTargets(options: {
  target?: string;
  all?: boolean;
  platform?: NodeJS.Platform;
  arch?: string;
}): BinaryTargetSpec[] {
  if (options.all) return Object.values(BINARY_TARGETS);
  const requested = options.target ?? 'host';
  if (requested === 'host') {
    const key = hostTargetKey(options.platform, options.arch);
    if (!key)
      throw new Error(
        `Unsupported host target: ${options.platform ?? process.platform}-${options.arch ?? process.arch}`,
      );
    return [BINARY_TARGETS[key]];
  }
  const normalized = requested.replace(/^bun-/, '') as BinaryTargetKey;
  const spec = BINARY_TARGETS[normalized];
  if (!spec) {
    throw new Error(
      `Unknown binary target "${requested}". Valid targets: host, ${Object.keys(BINARY_TARGETS).join(', ')}`,
    );
  }
  return [spec];
}

/**
 * Preflight check ensuring we fail fast before compiling anything when cross-compilation is requested
 * (for example via `--all` / `bun run build:binary:all` on a single machine) without explicit opt-in.
 */
export function assertTargetsBuildable(
  targets: readonly BinaryTargetSpec[],
  options: {
    host?: BinaryTargetKey;
    platform?: NodeJS.Platform;
    arch?: string;
    allowBrokenCrossCompile?: boolean;
    all?: boolean;
  } = {},
): BinaryTargetSpec[] {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const host = options.host ?? hostTargetKey(platform, arch);
  const crossTargets = targets.filter(target => target.key !== host);
  if (crossTargets.length > 0 && !options.allowBrokenCrossCompile) {
    const names = crossTargets.map(target => target.key).join(', ');
    const allHint = options.all
      ? ' Production multi-platform releases must build each target natively via `.github/workflows/release.yml`.'
      : '';
    throw new Error(
      `Refusing to cross-compile ${names} from ${platform}-${arch}: @opentui/core and @napi-rs/keyring ship platform-specific native bindings that must be built on the target OS/arch.${allHint} Pass --allow-broken-cross-compile explicitly for local bundling experiments only.`,
    );
  }
  return crossTargets;
}

/** Format CLI usage and flag semantics for `scripts/build-binary.ts`. */
export function formatBuildBinaryHelp(): string {
  return [
    `Usage: bun scripts/build-binary.ts [--target host|${Object.keys(BINARY_TARGETS).join('|')}] [--all] [--outdir dist/bin] [--smoke] [--no-checksum] [--no-minify] [--allow-broken-cross-compile]`,
    '',
    'Options:',
    '  --target <name>               Build a single target (default: host).',
    '  --all                         Select all 5 release targets (`bun run build:binary:all`).',
    '                                Native bindings (@opentui/core, @napi-rs/keyring) require building',
    '                                each target on its native OS/arch (see .github/workflows/release.yml);',
    '                                single-host `--all` fails fast unless --allow-broken-cross-compile is set.',
    '  --outdir <dir>                Output directory for compiled binaries (default: dist/bin).',
    '  --smoke                       Run smoke checks against the compiled host binary.',
    '  --no-checksum                 Skip writing SHA256SUMS.txt.',
    '  --no-minify                   Disable Bun.build minification.',
    '  --allow-broken-cross-compile  Permit cross-compiling targets whose native bindings will not match.',
    '',
  ].join('\n');
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export interface BuildBinaryResult {
  target: BinaryTargetSpec;
  outfile: string;
  bytes: number;
  sha256: string;
  crossCompiled: boolean;
  smokePassed?: boolean;
}

const REPO_ROOT = resolve(dirname(import.meta.path), '..');
const CLI_ENTRY = join(REPO_ROOT, 'apps', 'cli', 'src', 'index.ts');

/**
 * Compiled binaries already pre-transform every Solid `.tsx` module at build time.
 * Stub the runtime Babel/preload plugin so compiled executables do not bundle `@babel/core`
 * or read `bun.lock` from disk.
 */
const stubRuntimeSolidPreload: BunPlugin = {
  name: 'stub-runtime-solid-preload',
  setup(build) {
    build.onResolve({filter: /^\.\/solid\/plugin(?:\.ts)?$/}, ({importer}) => {
      if (!/[/\\]apps[/\\]tui[/\\]src[/\\]/.test(importer)) return undefined;
      return {path: 'cosmew-solid-preload-stub', namespace: 'cosmew-stub'};
    });
    build.onLoad({filter: /^cosmew-solid-preload-stub$/, namespace: 'cosmew-stub'}, () => ({
      contents: 'export {};',
      loader: 'js',
    }));
  },
};

/**
 * Cosmew renders code fences using bundled highlight.js grammars and parses bash commands using
 * `packages/tools/src/exec/shell-parse.ts`. OpenTUI's default tree-sitter grammars (~4.9 MiB of
 * zig/tsx/ts/md/js WASM and query assets) are unused and can be safely stubbed out of compiled binaries.
 */
const stubUnusedOpentuiParserAssets: BunPlugin = {
  name: 'stub-unused-opentui-parser-assets',
  setup(build) {
    build.onResolve({filter: /^(?:\.\/assets\/.*\.(?:wasm|scm)|web-tree-sitter\/tree-sitter\.wasm)$/}, ({importer}) => {
      if (!importer.includes('@opentui')) return undefined;
      return {path: 'cosmew-opentui-unused-asset', namespace: 'cosmew-stub'};
    });
    build.onLoad({filter: /^cosmew-opentui-unused-asset$/, namespace: 'cosmew-stub'}, () => ({
      contents: 'export default "";',
      loader: 'js',
    }));
  },
};

/**
 * `@opentui/core` statically imports both glibc and `-musl` Linux bindings via `await import(...)`.
 * On glibc Linux runners (`bun-linux-x64`, `bun-linux-arm64`), `bun install` skips `libc: "musl"`
 * optional packages; stub unresolvable `-musl` specifiers while keeping real bindings if installed.
 */
export const stubUnavailableOpentuiMusl: BunPlugin = {
  name: 'stub-unavailable-opentui-musl',
  setup(build) {
    build.onResolve({filter: /^@opentui\/core-linux-(?:x64|arm64)-musl$/}, ({path: specifier, importer}) => {
      try {
        Bun.resolveSync(specifier, importer ? dirname(importer) : REPO_ROOT);
        return undefined;
      } catch {
        return {path: specifier, namespace: 'cosmew-stub'};
      }
    });
    build.onLoad({filter: /^@opentui\/core-linux-(?:x64|arm64)-musl$/, namespace: 'cosmew-stub'}, () => ({
      contents: 'export default "";',
      loader: 'js',
    }));
  },
};

/**
 * Compile one standalone Cosmew CLI binary using `Bun.build(..., {compile})`.
 * SolidJS TUI modules are pre-transformed at compile time; dev-only Babel preloads are stubbed.
 */
export async function buildBinary(options: {
  target: BinaryTargetSpec;
  outDir: string;
  smoke?: boolean;
  minify?: boolean;
}): Promise<BuildBinaryResult> {
  mkdirSync(options.outDir, {recursive: true});
  const outfile = resolve(options.outDir, options.target.filename);
  const host = hostTargetKey();
  const crossCompiled = host !== options.target.key;

  const built = await Bun.build({
    entrypoints: [CLI_ENTRY],
    compile: {
      target: options.target.bunTarget,
      outfile,
    },
    minify: options.minify ?? true,
    sourcemap: 'none',
    plugins: [stubRuntimeSolidPreload, solidPlugin, stubUnusedOpentuiParserAssets, stubUnavailableOpentuiMusl],
  });

  if (!built.success) {
    const details = built.logs.map(log => log.message).join('\n') || 'unknown Bun.build failure';
    throw new Error(`Failed to compile ${options.target.key}: ${details}`);
  }

  const stat = statSync(outfile);
  const sha256 = sha256File(outfile);
  let smokePassed: boolean | undefined;

  if (options.smoke && !crossCompiled) {
    const cliPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'cli', 'package.json'), 'utf8')) as {
      version: string;
    };
    const smokeHome = mkdtempSync(join(tmpdir(), 'cosmew-bin-smoke-'));
    try {
      const smokeEnv = {...process.env, COSMEW_HOME: smokeHome, COSMEW_NO_UPDATE_CHECK: '1'};
      const runSmoke = (args: string[]) =>
        spawnSync(outfile, args, {
          cwd: smokeHome,
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          timeout: 30_000,
          env: smokeEnv,
        });
      const ver = runSmoke(['--version']);
      const help = runSmoke(['--help']);
      const themes = runSmoke(['themes', 'list', '--json']);
      const nonTtyTui = runSmoke([]);
      const backend = runSmoke(['__backend-smoke']);
      if (
        ver.status !== 0 ||
        !ver.stdout.includes(`cosmew ${cliPkg.version}`) ||
        help.status !== 0 ||
        !help.stdout.includes('Cosmew') ||
        themes.status !== 0 ||
        nonTtyTui.status !== 0 ||
        backend.status !== 0 ||
        !backend.stdout.includes('backend-smoke ok')
      ) {
        throw new Error(
          `Compiled binary smoke test failed for ${options.target.key} (version=${ver.status}, help=${help.status}, themes=${themes.status}, nonTtyTui=${nonTtyTui.status}, backend=${backend.status}): ${ver.stderr || help.stderr || themes.stderr || nonTtyTui.stderr || backend.stderr}`,
        );
      }
      smokePassed = true;
    } finally {
      rmSync(smokeHome, {recursive: true, force: true});
    }
  }

  return {target: options.target, outfile, bytes: stat.size, sha256, crossCompiled, smokePassed};
}

/** Parse CLI flags for building standalone Cosmew binaries, including `--no-*` toggles. */
export function parseBuildBinaryCliArgs(argv: string[]) {
  return parseArgs({
    args: argv,
    strict: true,
    allowNegative: true,
    options: {
      target: {type: 'string'},
      all: {type: 'boolean', default: false},
      outdir: {type: 'string', default: join(REPO_ROOT, 'dist', 'bin')},
      smoke: {type: 'boolean', default: false},
      checksum: {type: 'boolean', default: true},
      minify: {type: 'boolean', default: true},
      'allow-broken-cross-compile': {type: 'boolean', default: false},
      help: {type: 'boolean', default: false},
    },
  });
}

if (import.meta.main) {
  const {values} = parseBuildBinaryCliArgs(Bun.argv.slice(2));

  if (values.help) {
    process.stdout.write(formatBuildBinaryHelp());
    process.exit(0);
  }

  const targets = resolveTargets({target: values.target, all: values.all});
  const crossTargets = assertTargetsBuildable(targets, {
    allowBrokenCrossCompile: values['allow-broken-cross-compile'],
    all: values.all,
  });
  for (const target of crossTargets) {
    process.stderr.write(
      `Notice: cross-compiling ${target.key} from ${process.platform}-${process.arch}; native @opentui/core and @napi-rs/keyring binaries require building on the target OS/arch.\n`,
    );
  }

  const results: BuildBinaryResult[] = [];
  for (const target of targets) {
    const result = await buildBinary({
      target,
      outDir: resolve(values.outdir!),
      smoke: values.smoke,
      minify: values.minify,
    });
    results.push(result);
    process.stdout.write(
      `Built ${result.target.key}: ${result.outfile} (${(result.bytes / (1024 * 1024)).toFixed(2)} MiB, sha256=${result.sha256.slice(0, 12)}…${result.smokePassed ? ', smoke=PASS' : ''})\n`,
    );
  }

  if (values.checksum) {
    const checksumPath = join(resolve(values.outdir!), 'SHA256SUMS.txt');
    const lines = results.map(r => `${r.sha256}  ${r.target.filename}`).join('\n') + '\n';
    writeFileSync(checksumPath, lines, 'utf8');
    process.stdout.write(`Wrote checksums: ${checksumPath}\n`);
  }
}
