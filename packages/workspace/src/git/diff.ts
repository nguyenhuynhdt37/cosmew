import {execFile, spawnSync} from 'node:child_process';
import type {WorkspaceDiffReport} from '@cosmew/contracts';
import {
  MAX_BYTES,
  canonicalRoot,
  emptyDiff,
  finishDiffReport,
  sealedDiff,
  sessionDiff,
  withoutGit,
  type GitDiffOptions,
  type GitRequest,
  type GitResult,
} from './baseline-diff';
import {collectTrackedDiffLayer, collectUntrackedDiff, resolveGitRepoContext} from './diff-collectors';
import {gitArgs, gitEnvironment, trustedGitExecutable} from './trusted-git';

export type {GitDiffOptions};

/** Cả bên gọi tương thích đồng bộ lẫn làm mới TUI bất đồng bộ đều dùng đúng policy thu thập này. */
function* collectDiff(root: string, options: GitDiffOptions): Generator<GitRequest, WorkspaceDiffReport, GitResult> {
  const ctx = yield* resolveGitRepoContext(root, options);
  if (!ctx.ok) return ctx.report;
  const {report, base, target, request} = ctx;
  if (base === 'session') return sessionDiff(root, options, report);
  if (base === 'branch' && !target) return {...report, state: 'error', message: report.capabilities!.branch.reason};
  let workingBase: string | undefined = 'HEAD';
  if (base === 'uncommitted' && options.base) {
    const head = yield* request(['rev-parse', '--verify', 'HEAD']);
    if (head.status !== 0) workingBase = undefined;
  }
  if (options.base === 'branch' || options.base === 'uncommitted')
    return yield* sealedDiff(root, options, report, base === 'branch' ? target! : workingBase, request);

  const state = {reportBytes: 0};
  for (const layer of ['staged', 'unstaged'] as const) {
    const layerError = yield* collectTrackedDiffLayer({root, options, report, base, layer, state, request});
    if (layerError) return layerError;
  }
  const untrackedError = yield* collectUntrackedDiff({root, options, report, state, request});
  if (untrackedError) return untrackedError;

  report.totalAdditions = report.files.reduce((sum, file) => sum + file.additions, 0);
  report.totalDeletions = report.files.reduce((sum, file) => sum + file.deletions, 0);
  report.truncated ||= report.files.some(file => file.truncated);
  return report;
}

/** Điểm vào tương thích cho bên gọi không render; tổng ngân sách thời gian thực là 10 giây. */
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

/** Thu thập không chặn dành cho TUI. Vòng lặp render của TUI không bao giờ gọi Git trực tiếp. */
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
