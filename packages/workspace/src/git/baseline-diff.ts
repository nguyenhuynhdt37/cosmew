import {createHash} from 'node:crypto';
import {lstatSync, realpathSync} from 'node:fs';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import type {WorkspaceDiffBase, WorkspaceDiffFile, WorkspaceDiffReport} from '@cosmew/contracts';
import {WorkspaceRoot} from '../fs/paths';
import {SecureFiles} from '../fs/secure-files';
import {workspaceDiffPaths} from './diff-baseline';

/** Giới hạn áp cho báo cáo hiển thị; tổng số luôn mô tả báo cáo đó, không phải dữ liệu chưa xem. */
export const MAX_FILES = 200;
export const MAX_LINES = 2000;
export const MAX_BYTES = 1024 * 1024;
export const MAX_REPORT_BYTES = 2 * MAX_BYTES;

export const displayPath = (path: string) => path.replace(/[\n\r\t]/g, char => JSON.stringify(char).slice(1, -1));

export interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface GitRequest {
  args: string[];
  overrides: string[];
}

export interface GitDiffOptions {
  base?: WorkspaceDiffBase;
  /** Huỷ quá trình thu thập bất đồng bộ và ngừng lập lịch tiến trình Git. */
  signal?: AbortSignal;
  /** Policy của host gồm các rule deny/ask/secret; được gọi trước và sau khi thu thập. */
  canRead?: (path: string) => boolean;
  redact?: (text: string) => string;
  /** Bản gốc (preimage) giữ lại sớm nhất theo từng đường dẫn, chỉ do kho checkpoint session cung cấp. */
  sessionFiles?: readonly {path: string; before: string | null}[];
  sessionUnavailableReason?: string;
  sessionWholeWorkspace?: boolean;
  /** Chỉ được hiển thị tên file, tuyệt đối không nội dung, cho các đường dẫn policy-ask. */
  metadataOnly?: (path: string) => boolean;
}

export const emptyDiff = (
  workspace: string,
  state: NonNullable<WorkspaceDiffReport['state']>,
  message?: string,
): WorkspaceDiffReport => ({
  workspace,
  gitAvailable: state === 'ready',
  state,
  message,
  files: [],
  totalAdditions: 0,
  totalDeletions: 0,
});

function relativeDiffPath(root: string, absolute: string): string {
  return relative(root, absolute).replaceAll(sep, '/');
}

function isReadableRelativePath(path: string): boolean {
  return (
    !!path &&
    !isAbsolute(path) &&
    path !== '..' &&
    !path.startsWith('../') &&
    !path.split('/').some(part => ['.git', '.cosmew', '.futryn', '.hannes'].includes(part))
  );
}

export function canRead(root: string, path: string, options: GitDiffOptions): boolean {
  const absolute = resolve(root, path);
  const rel = relativeDiffPath(root, absolute);
  if (!isReadableRelativePath(rel)) return false;
  if (options.canRead && !options.canRead(path)) return false;
  try {
    const target = relativeDiffPath(root, realpathSync.native(absolute));
    if (!isReadableRelativePath(target)) return false;
    if (options.canRead && !options.canRead(target)) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
  }
  return true;
}

export function sessionDiff(root: string, options: GitDiffOptions, report: WorkspaceDiffReport): WorkspaceDiffReport {
  if (!options.sessionFiles || options.sessionUnavailableReason) {
    report.state = 'error';
    report.message = options.sessionUnavailableReason ?? 'Session baseline unavailable.';
    report.capabilities!.session = {available: false, reason: report.message};
    return report;
  }
  const originals = new Map(options.sessionFiles.map(file => [file.path, file]));
  if (options.sessionWholeWorkspace) {
    const inventory = workspaceDiffPaths(root, path => canRead(root, path, options));
    if (inventory.reason) return {...report, state: 'error', message: inventory.reason, files: []};
    for (const path of inventory.paths) if (!originals.has(path)) originals.set(path, {path, before: null});
  }
  let bytes = 0;
  for (const original of originals.values()) {
    const entry = {...original, path: relativeDiffPath(root, resolve(root, original.path))};
    if (!canRead(root, original.path, options) || !canRead(root, entry.path, options)) continue;
    if (report.files.length >= MAX_FILES || bytes >= MAX_REPORT_BYTES) {
      report.truncated = true;
      break;
    }
    let after: string | null;
    try {
      after = readCurrentSnapshot(root, entry.path)?.bytes.toString('utf8') ?? null;
    } catch {
      report.truncated = true;
      continue;
    }
    if (!canRead(root, entry.path, options) || after === entry.before) continue;
    const file: WorkspaceDiffFile = {
      path: entry.path,
      status: entry.before === null ? 'added' : after === null ? 'deleted' : 'modified',
      additions: 0,
      deletions: 0,
      lines: [],
    };
    bytes += Buffer.byteLength(entry.before ?? '') + Buffer.byteLength(after ?? '');
    textDiff(file, entry.before, after);
    report.files.push(file);
  }
  report.totalAdditions = report.files.reduce((sum, f) => sum + f.additions, 0);
  report.totalDeletions = report.files.reduce((sum, f) => sum + f.deletions, 0);
  report.truncated ||= report.files.some(file => file.truncated);
  return report;
}

export function withoutGit(
  root: string,
  state: NonNullable<WorkspaceDiffReport['state']>,
  message: string,
  options: GitDiffOptions,
): WorkspaceDiffReport {
  const report = emptyDiff(root, state, message);
  if (options.base !== 'session') return report;
  report.base = 'session';
  report.capabilities = {
    session: {
      available: !!options.sessionFiles && !options.sessionUnavailableReason,
      reason: options.sessionUnavailableReason,
    },
    uncommitted: {available: false, reason: message},
    branch: {available: false, reason: message},
  };
  const result = sessionDiff(root, options, report);
  if (result.capabilities?.session.available) result.state = 'ready';
  return result;
}

/** Đọc tương đối theo descriptor từ chối symlink ở mọi cấp, hardlink, FIFO và dữ liệu cũ. */
function readCurrentSnapshot(root: string, path: string): {bytes: Buffer; mode: number} | null {
  try {
    const workspace = new WorkspaceRoot(root);
    if (workspace.root !== root) throw new Error('Workspace root changed.');
    return new SecureFiles(workspace).executionBytes(path, MAX_BYTES);
  } catch (error) {
    try {
      lstatSync(resolve(root, path));
    } catch (missing) {
      if ((missing as NodeJS.ErrnoException).code === 'ENOENT') return null;
    }
    throw error;
  }
}

function textDiff(file: WorkspaceDiffFile, before: string | null, after: string | null): void {
  const oldText = before ?? '',
    current = after ?? '';
  if (oldText.includes('\0') || current.includes('\0')) {
    file.binary = true;
    return;
  }
  const lines = (text: string) => (text ? text.replace(/\n$/, '').split('\n') : []);
  const old = lines(oldText),
    next = lines(current);
  let prefix = 0,
    suffix = 0;
  while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++;
  if (oldText.endsWith('\n') !== current.endsWith('\n') && prefix === old.length && prefix === next.length)
    prefix = Math.max(0, prefix - 1);
  while (
    oldText.endsWith('\n') === current.endsWith('\n') &&
    suffix < old.length - prefix &&
    suffix < next.length - prefix &&
    old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
  )
    suffix++;
  for (let i = prefix; i < old.length - suffix && file.lines.length < MAX_LINES; i++) {
    file.deletions++;
    file.lines.push({type: 'del', oldLine: i + 1, newLine: null, content: old[i]!});
  }
  for (let i = prefix; i < next.length - suffix && file.lines.length < MAX_LINES; i++) {
    file.additions++;
    file.lines.push({type: 'add', oldLine: null, newLine: i + 1, content: next[i]!});
  }
  file.truncated = old.length + next.length - 2 * prefix - 2 * suffix > file.lines.length;
}

export function* sealedDiff(
  root: string,
  options: GitDiffOptions,
  report: WorkspaceDiffReport,
  reference: string | undefined,
  request: (args: string[]) => Generator<GitRequest, GitResult, GitResult>,
): Generator<GitRequest, WorkspaceDiffReport, GitResult> {
  const tree = reference
    ? yield* request(['ls-tree', '-r', '-z', reference, '--', '.'])
    : {status: 0, stdout: '', stderr: ''};
  const index = yield* request(['ls-files', '--cached', '-z', '--', '.']);
  const untracked = yield* request(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']);
  if ([tree, index, untracked].some(result => result.error || result.status !== 0))
    return emptyDiff(root, 'error', 'Git metadata listing failed or exceeded its bound.');
  const blobs = new Map<string, string>();
  const modes = new Map<string, number>();
  for (const item of tree.stdout.split('\0').filter(Boolean)) {
    const match = /^(100644|100755) blob ([a-f0-9]{40,64})\t([\s\S]*)$/.exec(item);
    if (match) {
      blobs.set(match[3]!, match[2]!);
      modes.set(match[3]!, match[1] === '100755' ? 0o755 : 0o644);
    }
  }
  const others = new Set(untracked.stdout.split('\0').filter(Boolean));
  const paths = new Set([...blobs.keys(), ...index.stdout.split('\0').filter(Boolean), ...others]);
  let inspectedBytes = 0,
    displayedBytes = 0,
    inspectedFiles = 0;
  for (const path of paths) {
    if (
      ++inspectedFiles > 20000 ||
      inspectedBytes >= 64 * MAX_BYTES ||
      report.files.length >= MAX_FILES ||
      displayedBytes >= MAX_REPORT_BYTES
    ) {
      report.truncated = true;
      break;
    }
    if (!canRead(root, path, options)) {
      if (options.metadataOnly?.(path))
        report.files.push({
          path: displayPath(path),
          status: blobs.has(path) ? 'modified' : others.has(path) ? 'untracked' : 'added',
          additions: 0,
          deletions: 0,
          lines: [],
        });
      continue;
    }
    let current: Buffer | null;
    let currentMode: number | undefined;
    try {
      const snapshot = readCurrentSnapshot(root, path);
      current = snapshot?.bytes ?? null;
      currentMode = snapshot?.mode;
    } catch {
      report.truncated = true;
      continue;
    }
    if (!canRead(root, path, options)) continue;
    inspectedBytes += current?.length ?? 0;
    const oid = blobs.get(path);
    if (
      current &&
      oid &&
      modes.get(path) === currentMode &&
      createHash(oid.length === 40 ? 'sha1' : 'sha256')
        .update(`blob ${current.length}\0`)
        .update(current)
        .digest('hex') === oid
    )
      continue;
    if (!current && !oid) continue;
    let before: string | null = null;
    if (oid) {
      const blob = yield* request(['cat-file', 'blob', oid]);
      if (blob.error || blob.status !== 0) {
        report.truncated = true;
        continue;
      }
      before = blob.stdout;
    }
    if (!canRead(root, path, options)) continue;
    const after = current?.toString('utf8') ?? null;
    const file: WorkspaceDiffFile = {
      path: displayPath(path),
      status: !oid ? (others.has(path) ? 'untracked' : 'added') : current === null ? 'deleted' : 'modified',
      additions: 0,
      deletions: 0,
      lines: [],
      ...(others.has(path) ? {layer: 'untracked' as const} : {}),
    };
    textDiff(file, before, after);
    if (oid && current && currentMode !== modes.get(path))
      file.lines.push(
        {
          type: 'hunk',
          oldLine: null,
          newLine: null,
          content: `old mode ${modes.get(path) === 0o755 ? '100755' : '100644'}`,
        },
        {
          type: 'hunk',
          oldLine: null,
          newLine: null,
          content: `new mode ${currentMode === 0o755 ? '100755' : '100644'}`,
        },
      );
    displayedBytes += Buffer.byteLength(before ?? '') + (current?.length ?? 0);
    report.files.push(file);
  }
  report.totalAdditions = report.files.reduce((n, f) => n + f.additions, 0);
  report.totalDeletions = report.files.reduce((n, f) => n + f.deletions, 0);
  report.truncated ||= report.files.some(file => file.truncated);
  return report;
}

export function canonicalRoot(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export function finishDiffReport(report: WorkspaceDiffReport, options: GitDiffOptions): WorkspaceDiffReport {
  report.base ??= options.base ?? 'uncommitted';
  report.capabilities ??= Object.fromEntries(
    ['session', 'uncommitted', 'branch'].map(base => [
      base,
      {available: false, reason: report.message ?? 'Git unavailable.'},
    ]),
  ) as WorkspaceDiffReport['capabilities'];
  const clean = (text: string) => (options.redact?.(text) ?? text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  report.workspace = clean(report.workspace);
  if (report.branch) report.branch = clean(report.branch);
  report.files = report.files.map(file => ({
    ...file,
    path: clean(displayPath(file.path)),
    ...(file.oldPath ? {oldPath: clean(displayPath(file.oldPath))} : {}),
    lines: file.lines.map(line => ({...line, content: clean(line.content)})),
  }));
  return report;
}
