import {execFile, spawnSync} from 'node:child_process';
import type {WorkspaceDiffCapability, WorkspaceDiffFile, WorkspaceDiffReport} from '@cosmew/contracts';
import {
  MAX_BYTES,
  MAX_FILES,
  MAX_LINES,
  MAX_REPORT_BYTES,
  canRead,
  canonicalRoot,
  displayPath,
  emptyDiff,
  finishDiffReport,
  sealedDiff,
  sessionDiff,
  withoutGit,
  type GitDiffOptions,
  type GitRequest,
  type GitResult,
} from './baseline-diff';
import {gitArgs, gitEnvironment, trustedGitExecutable} from './trusted-git';

export type {GitDiffOptions};

/** Both sync compatibility consumers and asynchronous TUI refresh use this exact collection policy. */
function* collectDiff(root: string, options: GitDiffOptions): Generator<GitRequest, WorkspaceDiffReport, GitResult> {
  let overrides: string[] = [];
  const request = function* (args: string[]): Generator<GitRequest, GitResult, GitResult> {
    return yield {args, overrides};
  };
  const inside = yield* request(['rev-parse', '--is-inside-work-tree']);
  if (inside.error)
    return withoutGit(
      root,
      inside.error === 'ENOENT' ? 'git-unavailable' : inside.error === 'EACCES' ? 'denied' : 'error',
      'Git inspection could not start.',
      options,
    );
  if (inside.status !== 0 || inside.stdout.trim() !== 'true')
    return withoutGit(
      root,
      /not a git repository/i.test(inside.stderr) ? 'not-repository' : 'error',
      'Workspace is not a readable Git working tree.',
      options,
    );
  // Partial clone object reads may invoke a remote helper. Refuse before reading objects.
  const promisor = yield* request([
    'config',
    '--null',
    '--get-regexp',
    '^(extensions\\.partialclone|remote\\..*\\.promisor)$',
  ]);
  if (promisor.error || (promisor.status !== 0 && promisor.status !== 1) || promisor.stdout.trim())
    return emptyDiff(root, 'error', 'Partial-clone inspection is unavailable without network access.');
  const config = yield* request(['config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process)$']);
  if (config.error || (config.status !== 0 && config.status !== 1))
    return emptyDiff(root, 'error', 'Cannot safely inspect Git filter configuration.');
  const drivers = new Set(
    config.stdout
      .split('\0')
      .filter(Boolean)
      .map(key => key.replace(/\.(clean|process)$/, '')),
  );
  overrides = [...drivers].flatMap(driver => [
    '-c',
    `${driver}.clean=`,
    '-c',
    `${driver}.process=`,
    '-c',
    `${driver}.required=false`,
  ]);
  const report = emptyDiff(root, 'ready');
  const base = options.base ?? 'uncommitted';
  report.base = base;
  const branch = yield* request(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!branch.error && branch.status === 0) report.branch = displayPath(branch.stdout.trim());
  else report.branch = 'detached HEAD';
  const branchBase = yield* request(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  let target: string | undefined;
  const candidates =
    branchBase.status === 0
      ? [branchBase.stdout.trim(), 'refs/heads/main', 'refs/heads/master']
      : ['refs/heads/main', 'refs/heads/master'];
  if (report.branch !== 'detached HEAD')
    for (const candidate of candidates) {
      const merge = yield* request(['merge-base', 'HEAD', candidate]);
      if (merge.status === 0 && /^[a-f0-9]{40,64}$/.test(merge.stdout.trim())) {
        target = merge.stdout.trim();
        break;
      }
    }
  const available = (yes: boolean, reason: string): WorkspaceDiffCapability =>
    yes ? {available: true} : {available: false, reason};
  report.capabilities = {
    session: available(
      !!options.sessionFiles && !options.sessionUnavailableReason,
      options.sessionUnavailableReason ?? 'Session change baseline unavailable.',
    ),
    uncommitted: {available: true},
    branch: available(
      !!target,
      report.branch === 'detached HEAD'
        ? 'Detached HEAD has no branch comparison.'
        : 'No local default branch or merge base. No network fetch is performed.',
    ),
  };
  if (base === 'session') return sessionDiff(root, options, report);
  if (base === 'branch' && !target) return {...report, state: 'error', message: report.capabilities.branch.reason};
  let workingBase: string | undefined = 'HEAD';
  if (base === 'uncommitted' && options.base) {
    const head = yield* request(['rev-parse', '--verify', 'HEAD']);
    if (head.status !== 0) workingBase = undefined;
  }
  if (options.base === 'branch' || options.base === 'uncommitted')
    return yield* sealedDiff(root, options, report, base === 'branch' ? target! : workingBase, request);
  let reportBytes = 0;
  const flags = [
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--submodule=short',
    '--ignore-submodules=dirty',
    '--no-renames',
  ];
  // NUL-separated metadata supplies exact file boundaries even for quotes/newlines in paths.
  for (const layer of ['staged', 'unstaged'] as const) {
    const cached = layer === 'staged' ? ['--cached'] : [];
    const listing = yield* request([
      'diff',
      ...flags,
      ...cached,
      '--find-renames',
      '--name-status',
      '-z',
      '--relative',
      '--',
      '.',
    ]);
    if (listing.error || listing.status !== 0)
      return emptyDiff(root, 'error', 'Git change listing failed or exceeded its bound.');
    const fields = listing.stdout.split('\0');
    for (let index = 0; index < fields.length - 1;) {
      const kind = fields[index++]!;
      const oldPath = fields[index++]!;
      const path = /^[RC]/.test(kind) ? fields[index++]! : oldPath;
      if (report.files.length >= MAX_FILES || reportBytes >= MAX_REPORT_BYTES) {
        report.truncated = true;
        break;
      }
      if (!canRead(root, oldPath, options) || !canRead(root, path, options)) continue;
      const file: WorkspaceDiffFile = {
        path: displayPath(path),
        ...(path !== oldPath ? {oldPath: displayPath(oldPath)} : {}),
        ...(base === 'branch' ? {} : {layer}),
        status: kind.startsWith('R') ? 'renamed' : kind === 'A' ? 'added' : kind === 'D' ? 'deleted' : 'modified',
        additions: 0,
        deletions: 0,
        lines: [],
      };
      const patch = yield* request([
        'diff',
        ...flags,
        ...cached,
        '--find-renames',
        '--unified=3',
        '--relative',
        '--',
        ...new Set([oldPath, path]),
      ]);
      if (patch.error || (patch.status !== 0 && patch.status !== 1)) {
        file.truncated = true;
        report.truncated = true;
        file.lines.push({
          type: 'hunk',
          oldLine: null,
          newLine: null,
          content: 'Diff unavailable: command failed or exceeded the output/time bound.',
        });
      } else {
        parsePatch(file, patch.stdout);
        reportBytes += Buffer.byteLength(patch.stdout);
      }
      if (canRead(root, oldPath, options) && canRead(root, path, options)) report.files.push(file);
    }
  }
  const untracked = yield* request(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']);
  if (untracked.error || untracked.status !== 0)
    return emptyDiff(root, 'error', 'Untracked file listing failed or exceeded its bound.');
  for (const path of untracked.stdout.split('\0').filter(Boolean)) {
    if (!canRead(root, path, options)) continue;
    if (report.files.length >= MAX_FILES || reportBytes >= MAX_REPORT_BYTES) {
      report.truncated = true;
      break;
    }
    const file: WorkspaceDiffFile = {
      path: displayPath(path),
      layer: 'untracked',
      status: 'untracked',
      additions: 0,
      deletions: 0,
      lines: [],
    };
    // Git --no-index treats symlinks as link data, never follows them to outside content.
    const patch = yield* request([
      'diff',
      ...flags,
      '--no-index',
      '--unified=3',
      '--',
      process.platform === 'win32' ? 'NUL' : '/dev/null',
      path,
    ]);
    if (patch.error || (patch.status !== 0 && patch.status !== 1)) {
      file.truncated = true;
      report.truncated = true;
      file.lines.push({
        type: 'hunk',
        oldLine: null,
        newLine: null,
        content: 'Diff unavailable: command failed or exceeded the output/time bound.',
      });
    } else {
      parsePatch(file, patch.stdout);
      reportBytes += Buffer.byteLength(patch.stdout);
    }
    if (canRead(root, path, options)) report.files.push(file);
  }
  report.totalAdditions = report.files.reduce((sum, file) => sum + file.additions, 0);
  report.totalDeletions = report.files.reduce((sum, file) => sum + file.deletions, 0);
  report.truncated ||= report.files.some(file => file.truncated);
  return report;
}

function parsePatch(file: WorkspaceDiffFile, raw: string): void {
  let oldLine = 1,
    newLine = 1,
    inHunk = false;
  file.binary = raw.includes('Binary files ') || raw.includes('GIT binary patch');
  for (const rawLine of raw.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
    if (hunk) {
      oldLine = +hunk[1]!;
      newLine = +hunk[2]!;
      inHunk = true;
    } else if (!inHunk || !/^[ +\-]/.test(rawLine)) continue;
    if (file.lines.length >= MAX_LINES) {
      file.truncated = true;
      break;
    }
    const content = hunk ? rawLine : rawLine.slice(1);
    if (hunk) file.lines.push({type: 'hunk', oldLine: null, newLine: null, content});
    else if (rawLine[0] === '+') {
      file.additions++;
      file.lines.push({type: 'add', oldLine: null, newLine: newLine++, content});
    } else if (rawLine[0] === '-') {
      file.deletions++;
      file.lines.push({type: 'del', oldLine: oldLine++, newLine: null, content});
    } else file.lines.push({type: 'context', oldLine: oldLine++, newLine: newLine++, content});
  }
}

/** Compatibility entry for non-rendering callers; aggregate wall-clock budget is 10 seconds. */
export function computeWorkspaceGitDiff(workspaceRoot: string, options: GitDiffOptions = {}): WorkspaceDiffReport {
  const root = canonicalRoot(workspaceRoot),
    collector = collectDiff(root, options),
    deadline = Date.now() + 10000;
  const executable = trustedGitExecutable(root);
  if (!executable)
    return finishDiffReport(withoutGit(root, 'git-unavailable', 'Trusted Git is unavailable.', options), options);
  let step = collector.next();
  while (!step.done) {
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      return finishDiffReport(emptyDiff(root, 'error', 'Git inspection exceeded its aggregate deadline.'), options);
    const result = spawnSync(executable, gitArgs(step.value), {
      cwd: root,
      env: gitEnvironment(),
      encoding: 'utf8',
      timeout: Math.min(2500, remaining),
      maxBuffer: MAX_BYTES,
    });
    step = collector.next({
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      error: result.error ? ('code' in result.error ? String(result.error.code) : 'ERROR') : undefined,
    });
  }
  return finishDiffReport(step.value, options);
}

/** Nonblocking collection for the TUI. No Git invocation is performed by its render loop. */
export async function refreshWorkspaceGitDiff(
  workspaceRoot: string,
  options: GitDiffOptions = {},
): Promise<WorkspaceDiffReport> {
  const root = canonicalRoot(workspaceRoot),
    collector = collectDiff(root, options),
    deadline = Date.now() + 10000;
  const executable = trustedGitExecutable(root);
  if (!executable)
    return finishDiffReport(withoutGit(root, 'git-unavailable', 'Trusted Git is unavailable.', options), options);
  let step = collector.next();
  while (!step.done) {
    if (options.signal?.aborted)
      return finishDiffReport(emptyDiff(root, 'error', 'Git inspection was cancelled.'), options);
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      return finishDiffReport(emptyDiff(root, 'error', 'Git inspection exceeded its aggregate deadline.'), options);
    const request = step.value;
    const result = await new Promise<GitResult>(resolveResult => {
      execFile(
        executable,
        gitArgs(request),
        {
          cwd: root,
          env: gitEnvironment(),
          encoding: 'utf8',
          timeout: Math.min(2500, remaining),
          maxBuffer: MAX_BYTES,
          ...(options.signal ? {signal: options.signal} : {}),
        },
        (error, stdout, stderr) => {
          resolveResult({
            status: error ? (typeof error.code === 'number' ? error.code : null) : 0,
            stdout,
            stderr,
            error: error && typeof error.code !== 'number' ? String(error.code ?? 'ERROR') : undefined,
          });
        },
      );
    });
    step = collector.next(result);
  }
  return finishDiffReport(step.value, options);
}
