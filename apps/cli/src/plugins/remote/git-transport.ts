import {spawn} from 'node:child_process';
import {chmodSync, existsSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GIT_SHA_PATTERN, failPluginError, type ClonedGitRepository, type RemoteGitOptions} from '../types';
import {assertPublicRemoteGitDns, validateGitRef, validateRemoteGitUrl} from './url-guard';

const DEFAULT_CLONE_TIMEOUT_MS = 45_000;
const REDIRECT_PREFLIGHT_TIMEOUT_MS = 5_000;
const MAX_HTTPS_REDIRECT_HOPS = 3;
const MAX_GIT_OUTPUT_BYTES = 16 * 1024;

function sanitizedGitEnv(tempHome: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue;
    if (key.startsWith('GIT_') || key === 'HOME' || key === 'XDG_CONFIG_HOME') continue;
    env[key] = value;
  }
  env.HOME = tempHome;
  env.XDG_CONFIG_HOME = tempHome;
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_ATTR_NOSYSTEM = '1';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_PAGER = 'cat';
  env.LC_ALL = 'C';
  return env;
}

async function runGitCommand(
  args: string[],
  options: {cwd: string; env: Record<string, string>; timeoutMs: number; signal?: AbortSignal},
): Promise<{exitCode: number | null; stdout: string; stderr: string; timedOut: boolean}> {
  return new Promise((resolveRun, rejectRun) => {
    const posix = process.platform !== 'win32';
    const child = spawn('git', args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: posix,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const killGroup = (sig: NodeJS.Signals) => {
      if (posix && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          /* fall back to direct child kill */
        }
      }
      try {
        child.kill(sig);
      } catch {
        /* already exited */
      }
    };

    const terminateTree = () => {
      killGroup('SIGTERM');
      if (forceKillTimer) return;
      forceKillTimer = setTimeout(() => {
        killGroup('SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 500);
      forceKillTimer.unref?.();
    };

    const appendBounded = (buf: string, chunk: Buffer) => {
      if (buf.length >= MAX_GIT_OUTPUT_BYTES) return buf;
      return (buf + chunk.toString('utf8')).slice(0, MAX_GIT_OUTPUT_BYTES);
    };

    child.stdout?.on('data', chunk => {
      stdout = appendBounded(stdout, chunk as Buffer);
    });
    child.stderr?.on('data', chunk => {
      stderr = appendBounded(stderr, chunk as Buffer);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      terminateTree();
    }, options.timeoutMs);

    const onAbort = () => terminateTree();
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, {once: true});

    const cleanupListeners = () => {
      clearTimeout(timer);
      clearTimeout(forceKillTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    child.on('error', err => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      rejectRun(err);
    });

    child.on('close', exitCode => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolveRun({exitCode, stdout, stderr, timedOut});
    });
  });
}

/**
 * Pre-flight HTTPS redirect resolver (max 3 hops, 5s timeout per hop).
 * Re-validates every redirect Location target with `validateRemoteGitUrl` + `assertPublicRemoteGitDns`
 * so renamed GitHub repositories still work while `git clone` keeps `http.followRedirects=false`.
 */
export async function resolveSafeHttpsRedirectUrl(
  rawUrl: string,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<string> {
  if (!rawUrl.startsWith('https://')) return rawUrl;
  let currentUrl = validateRemoteGitUrl(rawUrl);
  const effectiveFetch = fetcher ?? fetch;
  const isCustomFetcher = Boolean(fetcher && fetcher !== fetch);

  for (let hop = 0; hop <= MAX_HTTPS_REDIRECT_HOPS; hop++) {
    if (signal?.aborted) {
      failPluginError('CANCELLED', 'HTTPS redirect pre-flight aborted.');
    }
    const hopSignal = AbortSignal.any([
      AbortSignal.timeout(REDIRECT_PREFLIGHT_TIMEOUT_MS),
      ...(signal ? [signal] : []),
    ]);
    let response: Response;
    try {
      response = await effectiveFetch(currentUrl, {
        method: 'HEAD',
        redirect: 'manual',
        signal: hopSignal,
        headers: {'User-Agent': 'cosmew-cli'},
      });
    } catch (error) {
      if (signal?.aborted) {
        failPluginError('CANCELLED', 'HTTPS redirect pre-flight aborted.');
      }
      // If HEAD is unsupported, blocked, or fails at the transport layer, fall back to the verified URL
      // so git itself executes the clone and reports canonical errors.
      void error;
      return currentUrl;
    }

    void response.body?.cancel?.().catch(() => {});
    const isRedirect =
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308;
    if (!isRedirect) {
      return currentUrl;
    }
    const location = response.headers.get('location')?.trim();
    if (!location) {
      return currentUrl;
    }
    if (hop >= MAX_HTTPS_REDIRECT_HOPS) {
      failPluginError('POLICY', `Too many HTTPS redirects (maximum ${MAX_HTTPS_REDIRECT_HOPS} hops).`);
    }

    let resolvedNext: string;
    try {
      resolvedNext = new URL(location, currentUrl).href;
    } catch {
      failPluginError('POLICY', 'Invalid redirect Location header from remote Git host.');
    }
    // Never pass allowLocalGitPaths here: HTTPS must never redirect to file:// or local paths.
    const validatedNext = validateRemoteGitUrl(resolvedNext);
    if (!isCustomFetcher) {
      await assertPublicRemoteGitDns(validatedNext, signal);
    }
    if (validatedNext === currentUrl) {
      return currentUrl;
    }
    currentUrl = validatedNext;
  }

  return currentUrl;
}

/**
 * Shallow-clones a public HTTPS Git repository (or local bare test repo when `allowLocalGitPaths` is set)
 * with hooks, fsmonitor, symlinks, LFS filters, and non-HTTPS protocols disabled, then removes `.git/`
 * before returning the directory so untrusted Git state never reaches plugin scanners.
 */
export async function cloneGitRepositoryHardened(
  rawUrl: string,
  options?: RemoteGitOptions,
): Promise<ClonedGitRepository> {
  let validatedUrl = validateRemoteGitUrl(rawUrl, {allowLocalGitPaths: options?.allowLocalGitPaths});
  const ref = validateGitRef(options?.ref);
  const rawSha = options?.sha?.trim().toLowerCase();
  if (rawSha && !GIT_SHA_PATTERN.test(rawSha)) {
    failPluginError('INVALID_INPUT', `Invalid Git commit SHA "${options?.sha}".`);
  }
  const isCustomFetcher = Boolean(options?.fetcher && options.fetcher !== fetch);
  if (validatedUrl.startsWith('https://')) {
    if (!isCustomFetcher) {
      await assertPublicRemoteGitDns(validatedUrl, options?.signal);
    }
    if (!options?.allowLocalGitPaths) {
      validatedUrl = await resolveSafeHttpsRedirectUrl(validatedUrl, options?.signal, options?.fetcher);
    }
  }
  const timeoutMs = Math.max(2_000, Math.min(120_000, options?.timeoutMs ?? DEFAULT_CLONE_TIMEOUT_MS));

  const tempRoot = mkdtempSync(join(tmpdir(), 'cosmew-plugin-git-'));
  try {
    chmodSync(tempRoot, 0o700);
  } catch {
    /* platform best effort */
  }
  const cleanup = () => {
    try {
      rmSync(tempRoot, {recursive: true, force: true});
    } catch {
      /* best effort cleanup */
    }
  };

  try {
    const repoDir = join(tempRoot, 'repo');
    const env = sanitizedGitEnv(tempRoot);
    const hooksNull = process.platform === 'win32' ? 'NUL' : '/dev/null';
    const allowLocalProtocol = Boolean(options?.allowLocalGitPaths && !validatedUrl.startsWith('https://'));
    const protocolArgs = allowLocalProtocol
      ? ['-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always', '-c', 'protocol.https.allow=always']
      : ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'http.followRedirects=false'];
    const gitArgs = [
      '--literal-pathspecs',
      '-c',
      'core.fsmonitor=false',
      '-c',
      `core.hooksPath=${hooksNull}`,
      '-c',
      'core.symlinks=false',
      '-c',
      'filter.lfs.smudge=',
      '-c',
      'filter.lfs.process=',
      '-c',
      'filter.lfs.required=false',
      ...protocolArgs,
      'clone',
      '--depth',
      '1',
      '--single-branch',
      '--no-recurse-submodules',
      '--no-tags',
      ...(ref ? ['--branch', ref] : []),
      '--',
      validatedUrl,
      repoDir,
    ];

    const cloned = await runGitCommand(gitArgs, {cwd: tempRoot, env, timeoutMs, signal: options?.signal});
    if (options?.signal?.aborted) {
      failPluginError('CANCELLED', 'Git clone aborted.');
    }
    if (cloned.timedOut) {
      failPluginError('TRANSPORT', `Git clone timed out after ${timeoutMs}ms.`);
    }
    if (cloned.exitCode !== 0 || !existsSync(repoDir)) {
      const reason = cloned.stderr.trim() || cloned.stdout.trim() || `git clone failed (exit ${cloned.exitCode})`;
      failPluginError('TRANSPORT', `Failed to clone Git repository: ${reason.slice(0, 400)}`);
    }

    const revResult = await runGitCommand(
      ['--literal-pathspecs', '-c', `core.hooksPath=${hooksNull}`, '-C', repoDir, 'rev-parse', 'HEAD'],
      {cwd: tempRoot, env, timeoutMs: 5_000, signal: options?.signal},
    );
    let commitSha = revResult.stdout.trim();
    if (revResult.exitCode !== 0 || !GIT_SHA_PATTERN.test(commitSha)) {
      failPluginError('TRANSPORT', 'Cloned repository has no valid HEAD commit.');
    }

    if (rawSha && commitSha.toLowerCase() !== rawSha) {
      const hardeningFlags = [
        '--literal-pathspecs',
        '-c',
        'core.fsmonitor=false',
        '-c',
        `core.hooksPath=${hooksNull}`,
        '-c',
        'core.symlinks=false',
        '-c',
        'filter.lfs.smudge=',
        '-c',
        'filter.lfs.process=',
        '-c',
        'filter.lfs.required=false',
        ...protocolArgs,
      ];
      const fetchedSha = await runGitCommand(
        [...hardeningFlags, '-C', repoDir, 'fetch', '--depth', '1', '--no-tags', 'origin', rawSha],
        {cwd: tempRoot, env, timeoutMs, signal: options?.signal},
      );
      if (fetchedSha.exitCode === 0) {
        const checkedOut = await runGitCommand(
          [...hardeningFlags, '-C', repoDir, 'checkout', '--detach', '--force', rawSha],
          {cwd: tempRoot, env, timeoutMs: 10_000, signal: options?.signal},
        );
        if (checkedOut.exitCode === 0) {
          const pinnedRev = await runGitCommand(
            ['--literal-pathspecs', '-c', `core.hooksPath=${hooksNull}`, '-C', repoDir, 'rev-parse', 'HEAD'],
            {cwd: tempRoot, env, timeoutMs: 5_000, signal: options?.signal},
          );
          if (pinnedRev.exitCode === 0 && GIT_SHA_PATTERN.test(pinnedRev.stdout.trim())) {
            commitSha = pinnedRev.stdout.trim();
          }
        }
      }
      if (commitSha.toLowerCase() !== rawSha) {
        failPluginError('TRANSPORT', `Failed to verify pinned commit SHA ${rawSha} (got ${commitSha}).`);
      }
    }

    rmSync(join(repoDir, '.git'), {recursive: true, force: true});
    return {
      dir: realpathSync(repoDir),
      commitSha,
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
