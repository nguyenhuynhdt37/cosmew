import {chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {BINARY_TARGETS, type BinaryTargetKey, type BinaryTargetSpec} from './build-binary.ts';

export const MAIN_NPM_PACKAGE = 'cosmew';
export const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const REPO_ROOT = resolve(dirname(import.meta.path), '..');
const REPOSITORY_URL = 'https://github.com/nguyenhuynhdt37/cosmew';
const HOMEPAGE_URL = 'https://cosmew.itup.io.vn';

export interface StageNpmOptions {
  binDir: string;
  outDir: string;
  version: string;
  allowPartial?: boolean;
  repoRoot?: string;
}

export interface StagedPackageInfo {
  name: string;
  version: string;
  dir: string;
  target?: BinaryTargetKey;
  binaryPath?: string;
}

export interface StageNpmResult {
  version: string;
  mainPackage: StagedPackageInfo;
  platformPackages: StagedPackageInfo[];
}

export function resolvePlatformTarget(platform: string, arch: string): BinaryTargetSpec | undefined {
  for (const spec of Object.values(BINARY_TARGETS)) {
    if (spec.platform === platform && spec.arch === arch) return spec;
  }
  return undefined;
}

/** Generate the zero-dependency CommonJS wrapper executed by `cosmew` on Node.js / Bun / npx. */
export function generateWrapperBinSource(packageName = MAIN_NPM_PACKAGE): string {
  const targetEntries = Object.values(BINARY_TARGETS)
    .map(
      spec =>
        `  ${JSON.stringify(`${spec.platform}-${spec.arch}`)}: {pkg: ${JSON.stringify(spec.npmPackage)}, bin: ${JSON.stringify(spec.filename)}},`,
    )
    .join('\n');

  return `#!/usr/bin/env node
'use strict';

const {spawnSync} = require('node:child_process');
const {existsSync} = require('node:fs');
const {dirname, join} = require('node:path');

const TARGETS = {
${targetEntries}
};

function resolveBinary() {
  const override = process.env.COSMEW_BINARY_PATH;
  if (override) {
    if (!existsSync(override)) {
      process.stderr.write(\`Cosmew error: COSMEW_BINARY_PATH does not exist: \${override}\\n\`);
      process.exit(1);
    }
    return override;
  }

  const key = \`\${process.platform}-\${process.arch}\`;
  const target = TARGETS[key];
  if (!target) {
    const supported = Object.keys(TARGETS).join(', ');
    process.stderr.write(
      \`Cosmew error: unsupported platform \${key}. Supported platforms: \${supported}.\\n\`,
    );
    process.exit(1);
  }

  let pkgJsonPath;
  try {
    pkgJsonPath = require.resolve(\`\${target.pkg}/package.json\`);
  } catch {
    process.stderr.write(
      [
        \`Cosmew error: missing platform binary package "\${target.pkg}" for \${key}.\`,
        \`Reinstall with: npm install -g ${packageName}@latest (or bun add -g ${packageName}@latest).\`,
        'If your package manager skips optionalDependencies, enable them and retry.',
      ].join('\\n') + '\\n',
    );
    process.exit(1);
  }

  const binaryPath = join(dirname(pkgJsonPath), 'bin', target.bin);
  if (!existsSync(binaryPath)) {
    process.stderr.write(
      \`Cosmew error: expected binary not found at \${binaryPath}. Reinstall ${packageName}@latest.\\n\`,
    );
    process.exit(1);
  }
  return binaryPath;
}

const binaryPath = resolveBinary();

// Let the child CLI/TUI handle interactive interrupts cleanly.
const ignoreSignal = () => {};
process.on('SIGINT', ignoreSignal);
process.on('SIGTERM', ignoreSignal);

const result = spawnSync(binaryPath, process.argv.slice(2), {
  stdio: 'inherit',
  env: {
    ...process.env,
    COSMEW_WRAPPER_PATH: __filename,
  },
});

if (result.error) {
  process.stderr.write(\`Cosmew error: failed to launch binary (\${result.error.message}).\\n\`);
  process.exit(1);
}

if (result.signal) {
  process.off('SIGINT', ignoreSignal);
  process.off('SIGTERM', ignoreSignal);
  process.kill(process.pid, result.signal);
}

process.exit(result.status ?? 1);
`;
}

export function readCliVersion(repoRoot = REPO_ROOT): string {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'apps', 'cli', 'package.json'), 'utf8')) as {version?: string};
  if (!pkg.version || !SEMVER_PATTERN.test(pkg.version)) {
    throw new Error(`Invalid CLI version in apps/cli/package.json: ${String(pkg.version)}`);
  }
  return pkg.version;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function copyOptionalRootFile(repoRoot: string, filename: string, destDir: string): boolean {
  const source = join(repoRoot, filename);
  if (!existsSync(source)) return false;
  copyFileSync(source, join(destDir, filename));
  return true;
}

/**
 * Assemble the main `cosmew` npm wrapper package plus platform binary packages
 * (`cosmew-darwin-arm64`, `cosmew-darwin-x64`, `cosmew-linux-x64`, `cosmew-linux-arm64`, `cosmew-windows-x64`).
 */
export function stageNpmPackages(options: StageNpmOptions): StageNpmResult {
  if (!SEMVER_PATTERN.test(options.version)) {
    throw new Error(`Invalid SemVer version "${options.version}".`);
  }

  const repoRoot = resolve(options.repoRoot ?? REPO_ROOT);
  const binDir = resolve(options.binDir);
  const outDir = resolve(options.outDir);
  const skillsSource = join(repoRoot, 'packages', 'workspace', 'skills');
  const hasSkills = existsSync(skillsSource);

  rmSync(outDir, {recursive: true, force: true});
  mkdirSync(outDir, {recursive: true});

  const allTargets = Object.values(BINARY_TARGETS);
  const platformPackages: StagedPackageInfo[] = [];
  const missingTargets: BinaryTargetKey[] = [];

  for (const spec of allTargets) {
    const sourceBinary = join(binDir, spec.filename);
    if (!existsSync(sourceBinary)) {
      missingTargets.push(spec.key);
      continue;
    }

    const pkgDir = join(outDir, spec.npmPackage);
    const pkgBinDir = join(pkgDir, 'bin');
    mkdirSync(pkgBinDir, {recursive: true});

    const targetBinaryPath = join(pkgBinDir, spec.filename);
    copyFileSync(sourceBinary, targetBinaryPath);
    if (spec.platform !== 'win32') {
      chmodSync(targetBinaryPath, 0o755);
    }

    const files = ['bin/'];
    if (hasSkills) {
      cpSync(skillsSource, join(pkgDir, 'skills'), {recursive: true});
      files.push('skills/');
    }
    if (copyOptionalRootFile(repoRoot, 'LICENSE', pkgDir)) {
      files.push('LICENSE');
    }

    writeJson(join(pkgDir, 'package.json'), {
      name: spec.npmPackage,
      version: options.version,
      description: `Prebuilt Cosmew CLI binary for ${spec.key}`,
      license: 'MIT',
      os: [spec.platform],
      cpu: [spec.arch],
      ...(spec.libc ? {libc: [...spec.libc]} : {}),
      files,
      preferUnplugged: true,
      repository: {type: 'git', url: `git+${REPOSITORY_URL}.git`},
      homepage: HOMEPAGE_URL,
      bugs: {url: `${REPOSITORY_URL}/issues`},
      publishConfig: {access: 'public'},
    });

    platformPackages.push({
      name: spec.npmPackage,
      version: options.version,
      dir: pkgDir,
      target: spec.key,
      binaryPath: targetBinaryPath,
    });
  }

  if (missingTargets.length > 0 && !options.allowPartial) {
    throw new Error(
      `Missing compiled binaries in ${binDir} for targets: ${missingTargets.join(', ')}. ` +
        `Build all targets first or pass --allow-partial for local host packaging.`,
    );
  }
  if (platformPackages.length === 0) {
    throw new Error(`No compiled Cosmew binaries found in ${binDir}.`);
  }

  const mainDir = join(outDir, MAIN_NPM_PACKAGE);
  const mainBinDir = join(mainDir, 'bin');
  mkdirSync(mainBinDir, {recursive: true});

  const wrapperPath = join(mainBinDir, 'cosmew.cjs');
  writeFileSync(wrapperPath, generateWrapperBinSource(MAIN_NPM_PACKAGE), 'utf8');
  chmodSync(wrapperPath, 0o755);

  const mainFiles = ['bin/'];
  if (copyOptionalRootFile(repoRoot, 'README.md', mainDir)) {
    mainFiles.push('README.md');
  }
  if (copyOptionalRootFile(repoRoot, 'LICENSE', mainDir)) {
    mainFiles.push('LICENSE');
  }

  const optionalDependencies: Record<string, string> = {};
  for (const spec of allTargets) {
    optionalDependencies[spec.npmPackage] = options.version;
  }

  writeJson(join(mainDir, 'package.json'), {
    name: MAIN_NPM_PACKAGE,
    version: options.version,
    description: 'Cosmew — terminal coding agent with direct provider APIs, tools, permissions, MCP, and subagents.',
    license: 'MIT',
    keywords: ['cosmew', 'ai', 'coding-agent', 'cli', 'tui', 'mcp', 'llm', 'terminal'],
    bin: {
      cosmew: 'bin/cosmew.cjs',
    },
    files: mainFiles,
    engines: {
      node: '>=18.0.0',
    },
    optionalDependencies,
    repository: {type: 'git', url: `git+${REPOSITORY_URL}.git`},
    homepage: HOMEPAGE_URL,
    bugs: {url: `${REPOSITORY_URL}/issues`},
    publishConfig: {access: 'public'},
  });

  return {
    version: options.version,
    mainPackage: {
      name: MAIN_NPM_PACKAGE,
      version: options.version,
      dir: mainDir,
      binaryPath: wrapperPath,
    },
    platformPackages,
  };
}

if (import.meta.main) {
  const {values} = parseArgs({
    args: Bun.argv.slice(2),
    strict: true,
    options: {
      'bin-dir': {type: 'string', default: join(REPO_ROOT, 'dist', 'bin')},
      'out-dir': {type: 'string', default: join(REPO_ROOT, 'dist', 'npm')},
      version: {type: 'string'},
      'allow-partial': {type: 'boolean', default: false},
      help: {type: 'boolean', default: false},
    },
  });

  if (values.help) {
    process.stdout.write(
      'Usage: bun scripts/stage-npm-packages.ts [--bin-dir dist/bin] [--out-dir dist/npm] [--version X.Y.Z] [--allow-partial]\n',
    );
    process.exit(0);
  }

  const version = values.version ?? readCliVersion(REPO_ROOT);
  const result = stageNpmPackages({
    binDir: values['bin-dir']!,
    outDir: values['out-dir']!,
    version,
    allowPartial: values['allow-partial'],
  });

  process.stdout.write(
    `Staged ${MAIN_NPM_PACKAGE}@${result.version} + ${result.platformPackages.length} platform package(s) in ${resolve(values['out-dir']!)}\n`,
  );
  for (const pkg of result.platformPackages) {
    process.stdout.write(`  - ${pkg.name}@${pkg.version} (${pkg.dir})\n`);
  }
}
