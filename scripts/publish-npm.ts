import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {BINARY_TARGETS} from './build-binary.ts';
import {MAIN_NPM_PACKAGE, SEMVER_PATTERN} from './stage-npm-packages.ts';

const REPO_ROOT = resolve(dirname(import.meta.path), '..');
const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

export interface PublishPackageResult {
  name: string;
  version: string;
  status: 'published' | 'dry-run' | 'already-published';
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface PublishNpmOptions {
  dir: string;
  tag?: string;
  dryRun?: boolean;
  provenance?: boolean;
  registry?: string;
  allowPartial?: boolean;
  otp?: string;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
  fetcher?: FetchLike;
  execNpm?: (args: string[], cwd: string) => {status: number | null; stdout: string; stderr: string};
}

/** Infer npm dist-tag from SemVer: `1.0.0-beta.1` -> `beta`, `1.0.0` -> `latest`. */
export function inferDistTag(version: string): string {
  const dash = version.indexOf('-');
  if (dash < 0) return 'latest';
  const prerelease = version
    .slice(dash + 1)
    .split(/[.+]/)[0]
    ?.trim();
  return prerelease && /^[a-zA-Z][a-zA-Z0-9-]*$/.test(prerelease) ? prerelease.toLowerCase() : 'next';
}

function readPackageManifest(pkgDir: string): {name: string; version: string} {
  const pkgPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgPath)) throw new Error(`Missing package.json in ${pkgDir}`);
  const manifest = JSON.parse(readFileSync(pkgPath, 'utf8')) as {name?: string; version?: string};
  if (!manifest.name || !manifest.version || !SEMVER_PATTERN.test(manifest.version)) {
    throw new Error(`Invalid package manifest in ${pkgPath}`);
  }
  return {name: manifest.name, version: manifest.version};
}

export async function isVersionPublished(
  name: string,
  version: string,
  registry = DEFAULT_REGISTRY,
  fetcher: FetchLike = fetch,
  cacheBust?: string,
): Promise<boolean> {
  const base = registry.replace(/\/+$/, '');
  const encodedName = name.startsWith('@') ? name.replace('/', '%2F') : encodeURIComponent(name);
  const query = cacheBust ? `?t=${encodeURIComponent(cacheBust)}` : '';
  try {
    const response = await fetcher(`${base}/${encodedName}/${encodeURIComponent(version)}${query}`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'cache-control': 'no-cache, no-store, max-age=0',
        pragma: 'no-cache',
        'user-agent': 'cosmew-release-publisher',
      },
      signal: AbortSignal.timeout(8_000),
    });
    return response.status === 200;
  } catch {
    return false;
  }
}

export async function waitForRegistryVersion(
  name: string,
  version: string,
  options: {registry?: string; timeoutMs?: number; intervalMs?: number; fetcher?: FetchLike} = {},
): Promise<void> {
  const registry = options.registry ?? DEFAULT_REGISTRY;
  const timeoutMs = options.timeoutMs ?? 300_000;
  const intervalMs = options.intervalMs ?? 3_000;
  const fetcher = options.fetcher ?? fetch;
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  while (Date.now() <= deadline) {
    // Pass a unique query token on each poll so npm's Cloudflare CDN treats the probe as
    // DYNAMIC instead of serving a negative-cached 404 from the pre-publish existence check.
    if (await isVersionPublished(name, version, registry, fetcher, `${Date.now()}-${++attempt}`)) return;
    await new Promise(done => setTimeout(done, intervalMs));
  }
  throw new Error(
    `Timed out waiting for ${name}@${version} to become visible on ${registry}. Aborting wrapper publish to avoid broken optionalDependencies.`,
  );
}

function defaultExecNpm(args: string[], cwd: string): {status: number | null; stdout: string; stderr: string} {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const res = spawnSync('npm', args, {
    cwd,
    encoding: 'utf8',
    stdio: interactive ? 'inherit' : 'pipe',
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

/**
 * Publish all platform binary packages first, verify registry propagation (HTTP 200),
 * and only then publish the `cosmew` wrapper package.
 */
export async function publishStagedPackages(options: PublishNpmOptions): Promise<PublishPackageResult[]> {
  const dir = resolve(options.dir);
  const registry = (options.registry ?? DEFAULT_REGISTRY).replace(/\/+$/, '');
  const fetcher = options.fetcher ?? fetch;
  const execNpm = options.execNpm ?? defaultExecNpm;

  const mainDir = join(dir, MAIN_NPM_PACKAGE);
  const mainManifest = readPackageManifest(mainDir);
  const expectedVersion = mainManifest.version;
  const tag = options.tag?.trim() || inferDistTag(expectedVersion);

  const platformDirs: {name: string; version: string; dir: string}[] = [];
  const missing: string[] = [];
  for (const spec of Object.values(BINARY_TARGETS)) {
    const pkgDir = join(dir, spec.npmPackage);
    if (!existsSync(pkgDir)) {
      missing.push(spec.npmPackage);
      continue;
    }
    const manifest = readPackageManifest(pkgDir);
    if (manifest.name !== spec.npmPackage || manifest.version !== expectedVersion) {
      throw new Error(
        `Version/name mismatch in ${pkgDir}: expected ${spec.npmPackage}@${expectedVersion}, got ${manifest.name}@${manifest.version}`,
      );
    }
    platformDirs.push({...manifest, dir: pkgDir});
  }

  if (missing.length > 0 && !options.allowPartial) {
    throw new Error(`Missing staged platform packages in ${dir}: ${missing.join(', ')}`);
  }
  if (platformDirs.length === 0) {
    throw new Error(`No staged platform packages found in ${dir}`);
  }

  const results: PublishPackageResult[] = [];
  let checkSeq = 0;
  const publishOne = async (pkg: {name: string; version: string; dir: string}): Promise<PublishPackageResult> => {
    if (await isVersionPublished(pkg.name, pkg.version, registry, fetcher, `${Date.now()}-${++checkSeq}`)) {
      if (options.dryRun) {
        const packRes = execNpm(['pack', '--dry-run'], pkg.dir);
        if (packRes.status !== 0) {
          throw new Error(
            `npm pack --dry-run failed for ${pkg.name}@${pkg.version}: ${packRes.stderr || packRes.stdout || `exit status ${String(packRes.status)}`}`,
          );
        }
      }
      return {name: pkg.name, version: pkg.version, status: 'already-published'};
    }
    const args = ['publish', '--access', 'public', '--tag', tag];
    if (registry !== DEFAULT_REGISTRY) {
      args.push('--registry', `${registry}/`);
    }
    if (options.provenance) args.push('--provenance');
    if (options.otp) args.push('--otp', options.otp);
    if (options.dryRun) args.push('--dry-run');

    const res = execNpm(args, pkg.dir);
    if (res.status !== 0) {
      throw new Error(
        `npm publish failed for ${pkg.name}@${pkg.version}: ${res.stderr || res.stdout || `exit status ${String(res.status)}`}`,
      );
    }
    return {name: pkg.name, version: pkg.version, status: options.dryRun ? 'dry-run' : 'published'};
  };

  for (const pkg of platformDirs) {
    results.push(await publishOne(pkg));
  }

  if (!options.dryRun) {
    await Promise.all(
      platformDirs.map(pkg =>
        waitForRegistryVersion(pkg.name, pkg.version, {
          registry,
          timeoutMs: options.pollTimeoutMs,
          intervalMs: options.pollIntervalMs,
          fetcher,
        }),
      ),
    );
  }

  results.push(await publishOne({name: mainManifest.name, version: expectedVersion, dir: mainDir}));
  return results;
}

if (import.meta.main) {
  const {values} = parseArgs({
    args: Bun.argv.slice(2),
    strict: true,
    options: {
      dir: {type: 'string', default: join(REPO_ROOT, 'dist', 'npm')},
      tag: {type: 'string'},
      registry: {type: 'string', default: DEFAULT_REGISTRY},
      otp: {type: 'string'},
      'dry-run': {type: 'boolean', default: false},
      provenance: {type: 'boolean', default: false},
      'allow-partial': {type: 'boolean', default: false},
      help: {type: 'boolean', default: false},
    },
  });

  if (values.help) {
    process.stdout.write(
      'Usage: bun scripts/publish-npm.ts [--dir dist/npm] [--tag latest|beta] [--registry URL] [--otp CODE] [--provenance] [--dry-run] [--allow-partial]\n',
    );
    process.exit(0);
  }

  const results = await publishStagedPackages({
    dir: values.dir!,
    tag: values.tag,
    registry: values.registry,
    otp: values.otp,
    dryRun: values['dry-run'],
    provenance: values.provenance,
    allowPartial: values['allow-partial'],
  });
  for (const r of results) {
    process.stdout.write(`${r.status.padEnd(18)} ${r.name}@${r.version}\n`);
  }
}
