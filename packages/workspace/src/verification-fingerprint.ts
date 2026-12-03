import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants, realpathSync} from 'node:fs';
import {lstat, mkdir, mkdtemp, open, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, isAbsolute, join, relative} from 'node:path';
import {readOptimizationFlags, type VerificationCoverage, type VerificationOracle} from '@cosmew/contracts';
import {gitArgs, gitEnvironment, trustedGitExecutable} from './trusted-git';

const MAX_ENTRIES = 5000;
const MAX_STATUS_BYTES = 2 * 1024 * 1024;
const DEADLINE_MS = process.platform === 'win32' ? 2500 : 1500;
const PROTECTED = new Set(['.git', '.cosmew', '.futryn', '.hannes']);
const QA_SCRATCH_DIRECTORIES = new Set(['.playwright-mcp']);
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function isVerificationScratchPath(path: string): boolean {
  return path
    .replaceAll('\\', '/')
    .split('/')
    .some(part => QA_SCRATCH_DIRECTORIES.has(part.toLowerCase()));
}

type OracleDigest = Pick<VerificationOracle, 'digest' | 'canonicalPath'>;
type OracleRecord = {digest: string; canonicalPath: string; metadata: string};
export interface WorkspaceFingerprint {
  coverage: VerificationCoverage;
  digest: string;
  gitDigest?: string;
  head?: string;
  records: ReadonlyMap<string, string>;
  oracles: ReadonlyMap<string, OracleRecord | null>;
}

export interface WorkspaceFingerprintPort {
  capture(
    oraclePaths: readonly string[],
    readOracle: (path: string, signal: AbortSignal) => Promise<OracleDigest | undefined>,
    signal: AbortSignal,
  ): Promise<WorkspaceFingerprint>;
}

export function workspaceFingerprintDigest(
  gitDigest: string | undefined,
  coverage: VerificationCoverage,
  oracles: WorkspaceFingerprint['oracles'],
  paths = [...oracles.keys()],
): string {
  return hash([
    gitDigest,
    [...new Set(paths)].sort().map(path => {
      const pin = oracles.get(path);
      return [path, pin ? [pin.canonicalPath, pin.digest, ...(coverage === 'complete' ? [pin.metadata] : [])] : null];
    }),
  ]);
}

function git(root: string, args: string[], signal: AbortSignal, env?: Record<string, string>) {
  // Use a host executable and refuse workspace-controlled PATH entries.
  const executable = trustedGitExecutable(root);
  if (!executable) throw new Error('Trusted Git executable is unavailable');
  return new Promise<{code: string | number | undefined; stdout: string; stderr: string}>(done => {
    execFile(
      executable,
      gitArgs({args}),
      {
        cwd: root,
        env: {
          ...gitEnvironment(),
          ...env,
        },
        signal,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_STATUS_BYTES,
      },
      (error, stdout, stderr) => done({code: error?.code, stdout, stderr}),
    );
  });
}

async function metadata(root: string, path: string): Promise<string> {
  const absolute = join(root, path);
  try {
    // lstat never follows the leaf. Refuse a symlinked ancestor before inspecting the leaf.
    const parent = dirname(absolute);
    if (relative(await realpath(parent), parent)) return 'unknown';
    const stat = await lstat(absolute, {bigint: true});
    return [stat.size, stat.mtimeNs ?? stat.mtimeMs, stat.ino, stat.mode].join(':');
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') ? 'missing' : 'unknown';
  }
}

type GitRecords = Pick<WorkspaceFingerprint, 'coverage' | 'gitDigest' | 'head'> & {records?: Map<string, string>};

const statusSettings =
  /^(core\.(autocrlf|checkstat|eol|excludesfile|filemode|ignorecase|sparsecheckout|sparsecheckoutcone|symlinks|trustctime)|index\.sparse)$/;

async function copyGitPatterns(source: string, target: string, signal: AbortSignal): Promise<void> {
  try {
    const file = await open(source, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_STATUS_BYTES) throw new Error('Git patterns unavailable');
      const buffer = Buffer.alloc(stat.size + 1);
      const {bytesRead} = await file.read(buffer);
      if (bytesRead !== stat.size) throw new Error('Git patterns changed while reading');
      await writeFile(target, buffer.subarray(0, bytesRead), {signal});
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function gitRecords(root: string, signal: AbortSignal): Promise<GitRecords> {
  const discovery = await git(
    root,
    [
      'rev-parse',
      '--path-format=absolute',
      '--show-toplevel',
      '--git-path',
      'index',
      '--git-path',
      'objects',
      '--git-path',
      'info/exclude',
      '--git-path',
      'info/sparse-checkout',
      '--show-object-format',
      '--revs-only',
      '--default',
      'HEAD',
    ],
    signal,
  );
  if (discovery.code !== undefined) {
    if (!discovery.stderr.includes('not a git repository (or any of the parent directories)'))
      return {coverage: 'unavailable'};
    for (let parent = root; ; parent = dirname(parent)) {
      signal.throwIfAborted();
      try {
        await lstat(join(parent, '.git'));
        return {coverage: 'unavailable'};
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return {coverage: 'unavailable'};
      }
      if (parent === dirname(parent)) return {coverage: 'partial'};
    }
  }
  const [top, index, objects, exclude, sparse, format, oid, extra] = discovery.stdout.trimEnd().split(/\r?\n/);
  const head = oid ?? '(initial)';
  if (
    !top ||
    !index ||
    !objects ||
    !exclude ||
    !sparse ||
    extra ||
    ![top, index, objects, exclude, sparse].every(isAbsolute) ||
    (format !== 'sha1' && format !== 'sha256') ||
    (oid && !(format === 'sha1' ? /^[a-f0-9]{40}$/ : /^[a-f0-9]{64}$/).test(oid))
  )
    return {coverage: 'unavailable'};
  const directory = relative(top, root);
  if (isAbsolute(directory) || directory === '..' || directory.split(/[\\/]/)[0] === '..')
    return {coverage: 'unavailable'};
  const prefix = directory ? directory.split(process.platform === 'win32' ? '\\' : '/').join('/') + '/' : '';

  const config = await git(root, ['config', '--null', '--get-regexp', statusSettings.source], signal);
  if (config.code !== undefined && config.code !== 1) return {coverage: 'unavailable'};
  const overrides: string[] = [];
  for (const entry of config.stdout.split('\0').filter(Boolean)) {
    const newline = entry.indexOf('\n');
    const key = newline < 0 ? entry : entry.slice(0, newline);
    if (!statusSettings.test(key)) return {coverage: 'unavailable'};
    overrides.push('-c', newline < 0 ? key : key + '=' + entry.slice(newline + 1));
  }

  // Use only a private, host-written config for status. Enumerating and disabling filters on the
  // live config would race a process replacing that config between inspection and status.
  signal.throwIfAborted();
  const shadow = await mkdtemp(join(tmpdir(), 'cosmew-git-status-'));
  const status = await (async () => {
    try {
      await Promise.all([
        mkdir(join(shadow, 'refs')),
        mkdir(join(shadow, 'info')),
        writeFile(join(shadow, 'HEAD'), oid ? oid + '\n' : 'ref: refs/heads/unborn\n', {signal}),
        ...(format === 'sha256'
          ? [
              writeFile(
                join(shadow, 'config'),
                '[core]\nrepositoryformatversion = 1\n[extensions]\nobjectformat = sha256\n',
                {signal},
              ),
            ]
          : []),
      ]);
      await Promise.all([
        copyGitPatterns(exclude, join(shadow, 'info', 'exclude'), signal),
        copyGitPatterns(sparse, join(shadow, 'info', 'sparse-checkout'), signal),
      ]);
      signal.throwIfAborted();
      return await git(
        root,
        [
          `--git-dir=${shadow}`,
          `--work-tree=${top}`,
          ...overrides,
          '-c',
          'core.untrackedCache=false',
          '-c',
          'core.ignoreStat=false',
          'status',
          '--porcelain=v2',
          '-z',
          '--untracked-files=all',
          '--no-renames',
          '--ignore-submodules=dirty',
          '--',
          '.',
        ],
        signal,
        {GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects},
      );
    } finally {
      await rm(shadow, {recursive: true, force: true}).catch(() => {});
    }
  })();
  if (status.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return {coverage: 'truncated'} as const;
  if (status.code !== undefined || status.stdout.includes('\uFFFD')) return {coverage: 'unavailable'} as const;

  const paths = new Map<string, string>();
  let count = 0;
  for (const line of status.stdout.split('\0')) {
    if (!line) continue;
    if (++count > MAX_ENTRIES) return {coverage: 'truncated'} as const;
    // With renames disabled, the record layout has 8 fields for ordinary and 10 for unmerged paths.
    const match = /^(?:(?:1(?: [^ ]+){7}|u(?: [^ ]+){9}|\?) )([\s\S]+)$/.exec(line);
    if (!match || !match[1]!.startsWith(prefix)) return {coverage: 'unavailable'} as const;
    const path = match[1]!.slice(prefix.length);
    if (line.startsWith('? ') && isVerificationScratchPath(path)) continue;
    const parts = path.split('/');
    if (parts.some(part => PROTECTED.has(part.toLowerCase()))) continue;
    if (
      parts.some(part => !part || part === '.' || part === '..') ||
      (process.platform === 'win32' && path.includes('\\'))
    )
      return {coverage: 'unavailable'} as const;
    paths.set(path, line.slice(0, -match[1]!.length));
  }
  const records = new Map<string, string>();
  const sorted = [...paths.keys()].sort();
  for (let i = 0; i < sorted.length; i += 32) {
    if (signal.aborted) return {coverage: 'unavailable'} as const;
    const entries = await Promise.all(
      sorted.slice(i, i + 32).map(async path => [path, paths.get(path) + (await metadata(root, path))] as const),
    );
    for (const [path, record] of entries) {
      if (record.endsWith('unknown')) return {coverage: 'unavailable'};
      records.set(path, record);
    }
  }
  if (signal.aborted) return {coverage: 'unavailable'} as const;
  return {coverage: 'complete', gitDigest: hash([head, [...records]]), head, records} as const;
}

interface PendingGitSample {
  controller: AbortController;
  result: Promise<GitRecords>;
  readers: number;
}

export function createWorkspaceFingerprint(root: string): WorkspaceFingerprintPort {
  const runtime = readOptimizationFlags().runtime;
  let queued: PendingGitSample | undefined;
  const readGit = (root: string, signal: AbortSignal) => {
    if (!runtime) return gitRecords(root, signal);
    if (!queued || queued.controller.signal.aborted) {
      const controller = new AbortController();
      const sample: PendingGitSample = {
        controller,
        readers: 0,
        result: Promise.resolve().then(() => {
          // Share only calls already waiting when this sample starts. A later verification
          // boundary always starts a fresh scan, even if the prior Git child is still running.
          if (queued === sample) queued = undefined;
          controller.signal.throwIfAborted();
          return gitRecords(root, controller.signal);
        }),
      };
      queued = sample;
    }
    const sample = queued;
    sample.readers++;
    const release = () => {
      if (--sample.readers === 0) sample.controller.abort();
    };
    signal.addEventListener('abort', release, {once: true});
    return sample.result.finally(() => {
      signal.removeEventListener('abort', release);
      if (!signal.aborted) release();
    });
  };
  let canonicalRoot = process.platform === 'win32' ? undefined : root;
  return {
    async capture(oraclePaths, readOracle, signal) {
      const deadline = performance.now() + DEADLINE_MS;
      const oracles = new Map<string, OracleRecord | null>();
      if (signal.aborted) return {coverage: 'unavailable', records: new Map(), oracles, digest: hash([])};
      if (canonicalRoot === undefined) {
        try {
          // Expand DOS 8.3 paths and root junctions before comparing descendant paths.
          canonicalRoot = realpathSync.native(root);
        } catch {
          canonicalRoot = root;
        }
      }
      const workspaceRoot = canonicalRoot;
      const controller = new AbortController();
      const captureSignal = AbortSignal.any([signal, controller.signal]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<GitRecords>(done => {
        timer = setTimeout(() => {
          controller.abort();
          done({coverage: 'unavailable'});
        }, DEADLINE_MS);
        captureSignal.addEventListener('abort', () => done({coverage: 'unavailable'}), {once: true});
      });
      const git = readGit(workspaceRoot, captureSignal).catch((): GitRecords => ({coverage: 'unavailable'}));
      const read = async () => {
        for (const path of [...new Set(oraclePaths)].sort()) {
          if (captureSignal.aborted) break;
          const oracle = await readOracle(path, captureSignal).catch(() => undefined);
          if (captureSignal.aborted) break;
          const canonical = oracle?.canonicalPath ?? path;
          const record = oracle?.digest
            ? {digest: oracle.digest, canonicalPath: canonical, metadata: await metadata(workspaceRoot, canonical)}
            : null;
          if (!captureSignal.aborted) oracles.set(path, record);
        }
      };
      try {
        const sampled = await Promise.race([Promise.all([git, read()]).then(([git]) => git), limit]);
        const result: GitRecords = performance.now() < deadline ? sampled : {coverage: 'unavailable'};
        const records = result.records ?? new Map<string, string>();
        const gitDigest = result.gitDigest;
        return {
          ...result,
          records,
          oracles,
          digest: workspaceFingerprintDigest(gitDigest, result.coverage, oracles),
        };
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    },
  };
}
