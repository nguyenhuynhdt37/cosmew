import type {
  WorkspaceDiffBase,
  WorkspaceDiffCapability,
  WorkspaceDiffFile,
  WorkspaceDiffReport,
} from '@cosmew/contracts';
import {
  MAX_FILES,
  MAX_LINES,
  MAX_REPORT_BYTES,
  canRead,
  displayPath,
  emptyDiff,
  withoutGit,
  type GitDiffOptions,
  type GitRequest,
  type GitResult,
} from './baseline-diff';

export type GitRequestFn = (args: string[]) => Generator<GitRequest, GitResult, GitResult>;
export type RepoContextResult =
  | {ok: false; report: WorkspaceDiffReport}
  | {ok: true; report: WorkspaceDiffReport; base: WorkspaceDiffBase; target: string | undefined; request: GitRequestFn};

const DIFF_FLAGS = [
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--submodule=short',
  '--ignore-submodules=dirty',
  '--no-renames',
] as const;

export function applyPatchResult(
  file: WorkspaceDiffFile,
  report: WorkspaceDiffReport,
  patch: GitResult,
  state: {reportBytes: number},
): void {
  if (patch.error || (patch.status !== 0 && patch.status !== 1)) {
    file.truncated = true;
    report.truncated = true;
    file.lines.push({
      type: 'hunk',
      oldLine: null,
      newLine: null,
      content: 'Diff unavailable: command failed or exceeded the output/time bound.',
    });
    return;
  }
  parsePatch(file, patch.stdout);
  state.reportBytes += Buffer.byteLength(patch.stdout);
}

export function* resolveGitRepoContext(
  root: string,
  options: GitDiffOptions,
): Generator<GitRequest, RepoContextResult, GitResult> {
  let overrides: string[] = [];
  const request: GitRequestFn = function* (args) {
    return yield {args, overrides};
  };
  const inside = yield* request(['rev-parse', '--is-inside-work-tree']);
  if (inside.error) {
    const state = inside.error === 'ENOENT' ? 'git-unavailable' : inside.error === 'EACCES' ? 'denied' : 'error';
    return {ok: false, report: withoutGit(root, state, 'Git inspection could not start.', options)};
  }
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
    const state = /not a git repository/i.test(inside.stderr) ? 'not-repository' : 'error';
    return {ok: false, report: withoutGit(root, state, 'Workspace is not a readable Git working tree.', options)};
  }
  // Đọc đối tượng của partial clone có thể gọi remote helper. Từ chối trước khi đọc đối tượng.
  const promisor = yield* request([
    'config',
    '--null',
    '--get-regexp',
    '^(extensions\\.partialclone|remote\\..*\\.promisor)$',
  ]);
  if (promisor.error || (promisor.status !== 0 && promisor.status !== 1) || promisor.stdout.trim()) {
    return {
      ok: false,
      report: emptyDiff(root, 'error', 'Partial-clone inspection is unavailable without network access.'),
    };
  }
  const config = yield* request(['config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process)$']);
  if (config.error || (config.status !== 0 && config.status !== 1)) {
    return {ok: false, report: emptyDiff(root, 'error', 'Cannot safely inspect Git filter configuration.')};
  }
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
  report.branch = !branch.error && branch.status === 0 ? displayPath(branch.stdout.trim()) : 'detached HEAD';
  const branchBase = yield* request(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  let target: string | undefined;
  const candidates =
    branchBase.status === 0
      ? [branchBase.stdout.trim(), 'refs/heads/main', 'refs/heads/master']
      : ['refs/heads/main', 'refs/heads/master'];
  if (report.branch !== 'detached HEAD') {
    for (const candidate of candidates) {
      const merge = yield* request(['merge-base', 'HEAD', candidate]);
      if (merge.status === 0 && /^[a-f0-9]{40,64}$/.test(merge.stdout.trim())) {
        target = merge.stdout.trim();
        break;
      }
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
  return {ok: true, report, base, target, request};
}

export function* collectTrackedDiffLayer(params: {
  root: string;
  options: GitDiffOptions;
  report: WorkspaceDiffReport;
  base: WorkspaceDiffBase;
  layer: 'staged' | 'unstaged';
  state: {reportBytes: number};
  request: GitRequestFn;
}): Generator<GitRequest, WorkspaceDiffReport | undefined, GitResult> {
  const {root, options, report, base, layer, state, request} = params;
  const cached = layer === 'staged' ? ['--cached'] : [];
  const listing = yield* request([
    'diff',
    ...DIFF_FLAGS,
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
  // Siêu dữ liệu phân tách bằng NUL đảm bảo ranh giới file chính xác kể cả khi đường dẫn có dấu nháy/xuống dòng.
  const fields = listing.stdout.split('\0');
  for (let index = 0; index < fields.length - 1;) {
    const kind = fields[index++]!;
    const oldPath = fields[index++]!;
    const path = /^[RC]/.test(kind) ? fields[index++]! : oldPath;
    if (report.files.length >= MAX_FILES || state.reportBytes >= MAX_REPORT_BYTES) {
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
      ...DIFF_FLAGS,
      ...cached,
      '--find-renames',
      '--unified=3',
      '--relative',
      '--',
      ...new Set([oldPath, path]),
    ]);
    applyPatchResult(file, report, patch, state);
    if (canRead(root, oldPath, options) && canRead(root, path, options)) report.files.push(file);
  }
  return undefined;
}

export function* collectUntrackedDiff(params: {
  root: string;
  options: GitDiffOptions;
  report: WorkspaceDiffReport;
  state: {reportBytes: number};
  request: GitRequestFn;
}): Generator<GitRequest, WorkspaceDiffReport | undefined, GitResult> {
  const {root, options, report, state, request} = params;
  const untracked = yield* request(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']);
  if (untracked.error || untracked.status !== 0)
    return emptyDiff(root, 'error', 'Untracked file listing failed or exceeded its bound.');
  for (const path of untracked.stdout.split('\0').filter(Boolean)) {
    if (!canRead(root, path, options)) continue;
    if (report.files.length >= MAX_FILES || state.reportBytes >= MAX_REPORT_BYTES) {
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
    // Git --no-index coi symlink như dữ liệu liên kết, không bao giờ đi theo tới nội dung bên ngoài.
    const patch = yield* request([
      'diff',
      ...DIFF_FLAGS,
      '--no-index',
      '--unified=3',
      '--',
      process.platform === 'win32' ? 'NUL' : '/dev/null',
      path,
    ]);
    applyPatchResult(file, report, patch, state);
    if (canRead(root, path, options)) report.files.push(file);
  }
  return undefined;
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
