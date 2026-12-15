import {realpathSync} from 'node:fs';
import {join, relative} from 'node:path';
import {WorkspaceRoot} from '../fs/paths';
import {SecureFiles, contentHash, writePath} from '../fs/secure-files';
import type {WorktreeGitRunner, WorktreeInfo} from './worktree-types';

/** Small exact-context hunk; full preimage hashes guard the whole file, including omitted lines. */
function handoffHunk(before: string, after: string): string[] {
  const lines = (text: string) => (text === '' ? [] : text.slice(0, -1).split('\n'));
  const a = lines(before),
    b = lines(after);
  let start = 0,
    suffix = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  while (suffix < Math.min(a.length, b.length) - start && a[a.length - 1 - suffix] === b[b.length - 1 - suffix])
    suffix++;
  let context = 3,
    from: number,
    to: number;
  // The parser searches exact context first. A unique old slice (or EOF anchor) prevents a repeated
  // nearby block from selecting the wrong occurrence despite a valid whole-file preimage hash.
  const source = '\n' + a.join('\n') + '\n';
  for (;;) {
    from = Math.max(0, start - context);
    to = Math.min(a.length, a.length - suffix + context);
    const needle = '\n' + a.slice(from, to).join('\n') + '\n';
    if (to === a.length || source.indexOf(needle) === source.lastIndexOf(needle)) break;
    context *= 2;
  }
  return [
    '@@',
    ...a.slice(from, start).map(line => ' ' + line),
    ...a.slice(start, a.length - suffix).map(line => '-' + line),
    ...b.slice(start, b.length - suffix).map(line => '+' + line),
    ...a.slice(a.length - suffix, to).map(line => ' ' + line),
    ...(to === a.length ? ['*** End of File'] : []),
  ];
}

/** Read-only, bounded review. Integration is an ordinary guarded apply_patch call by the parent. */
export function buildWorktreeHandoff(
  info: WorktreeInfo,
  workspaceRoot: string,
  git: WorktreeGitRunner,
  filterOverrides: (cwd: string) => string[],
): string {
  // Background notifications XML-escape their body. Keep JSON lossless even for source containing <, > or &.
  const json = (value: unknown) =>
    JSON.stringify(value).replace(/[<>&]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  const overrides = filterOverrides(info.path);
  const changed = git(
    info.path,
    ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', info.baseCommit, '--'],
    overrides,
  );
  const untracked = git(info.path, ['ls-files', '--others', '--exclude-standard', '-z'], overrides);
  const head = git(info.path, ['rev-parse', '--verify', 'HEAD']);
  const status = git(info.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], overrides);
  if ([changed, untracked, head, status].some(result => result.status !== 0))
    return 'Handoff inspection failed; keep the worktree and review it through normal read tools. No integration occurred.';
  const paths = [...new Set((changed.stdout + untracked.stdout).split('\0').filter(Boolean))].sort();
  const source = new SecureFiles(new WorkspaceRoot(info.path));
  const parent = new SecureFiles(new WorkspaceRoot(info.repositoryRoot));
  const operations: string[] = [];
  const expected: Record<string, string | null> = Object.create(null);
  const expectedModes: Record<string, number | null> = Object.create(null);
  const notes: string[] = [];
  let examined = 0;
  for (const path of paths) {
    if (examined++ >= 32) {
      notes.push('Additional paths omitted (32-path review limit).');
      break;
    }
    try {
      writePath(path);
      if (path.split('/').some(part => ['.git', '.cosmew', '.futryn', '.hannes'].includes(part.toLowerCase())))
        throw new Error('protected path');
      const tree = git(info.path, ['ls-tree', '-z', info.baseCommit, '--', path]);
      if (tree.status !== 0) throw new Error('base inspection failed');
      let before: string | null = null;
      let baseMode: number | null = null;
      if (tree.stdout) {
        const entry = /^(100644|100755) blob ([a-f0-9]+)\t/.exec(tree.stdout);
        if (!entry) throw new Error('non-regular file or mode');
        baseMode = entry[1] === '100755' ? 0o755 : 0o644;
        const size = git(info.path, ['cat-file', '-s', entry[2]!]);
        if (size.status !== 0 || !/^\d+\s*$/.test(size.stdout) || Number(size.stdout) > 16384)
          throw new Error('large base file');
        const blob = git(info.path, ['cat-file', 'blob', entry[2]!]);
        if (blob.status !== 0) throw new Error('base inspection failed');
        before = blob.stdout;
      }
      const child = source.snapshot(path),
        current = parent.snapshot(path);
      const after = child.content;
      const childMode = child.content === null ? null : child.mode & 0o777;
      const parentMode = current.content === null ? null : current.mode & 0o777;
      const supportedMode = (mode: number | null) =>
        mode === null ||
        (baseMode === 0o755
          ? [0o700, 0o750, 0o755, 0o770, 0o775].includes(mode)
          : [0o600, 0o640, 0o644, 0o660, 0o664].includes(mode));
      if (!supportedMode(childMode) || !supportedMode(parentMode))
        throw new Error('file mode change requires manual review');
      const createMode = 0o644 & ~process.umask();
      if (before === null && childMode !== null && (createMode & ~childMode) !== 0)
        throw new Error('source permissions are more restrictive than parent creation mode; manual review required');
      if (
        current.content === after &&
        (childMode === parentMode || (childMode !== null && parentMode !== null && baseMode !== 0o755))
      ) {
        notes.push(`${JSON.stringify(path)}: already integrated.`);
        continue;
      }
      if (after === before) continue;
      if (current.content !== before) throw new Error('CONFLICT: parent differs from base');
      if (
        [before, after].some(
          text =>
            text !== null &&
            (text.includes('\0') ||
              text.includes('\uFFFD') ||
              text.includes('\r') ||
              text.startsWith('\uFEFF') ||
              (text !== '' && !text.endsWith('\n'))),
        )
      )
        throw new Error('binary or unsupported text encoding/line endings');
      const lines = (text: string) => (text === '' ? [] : text.slice(0, -1).split('\n'));
      const absolute = join(info.repositoryRoot, path);
      const local = relative(realpathSync.native(workspaceRoot), absolute);
      const target = local.startsWith('../') ? absolute : local;
      const operation =
        after === null
          ? `*** Delete File: ${target}`
          : before === null
            ? [`*** Add File: ${target}`, ...lines(after).map(line => '+' + line)].join('\n')
            : [`*** Update File: ${target}`, ...handoffHunk(before, after)].join('\n');
      if (operation.length + operations.join('\n').length > 1800) throw new Error('patch review budget exceeded');
      const hash = before === null ? null : contentHash(before);
      if (
        json({
          patch: ['*** Begin Patch', ...operations, operation, '*** End Patch'].join('\n'),
          expected_files: {...expected, [target]: hash},
          expected_modes: {...expectedModes, [target]: parentMode},
        }).length > 2200
      )
        throw new Error('patch review budget exceeded');
      operations.push(operation);
      expected[target] = hash;
      expectedModes[target] = parentMode;
      if (
        (before === null && childMode !== null && childMode !== createMode) ||
        childMode === 0o664 ||
        parentMode === 0o664
      )
        notes.push(
          `${JSON.stringify(path)}: non-executable permissions ${before === null ? `normalized to ${createMode.toString(8).padStart(4, '0')} for this new text file (parent umask)` : `preserve parent mode ${parentMode!.toString(8)}`}; no executable permission is added.`,
        );
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unsupported file';
      notes.push(`${JSON.stringify(path).slice(0, 120)}: ${reason.slice(0, 100)}; kept for manual review.`);
    }
  }
  const input = operations.length
    ? {
        patch: ['*** Begin Patch', ...operations, '*** End Patch'].join('\n'),
        expected_files: expected,
        expected_modes: expectedModes,
      }
    : undefined;
  return [
    `Review handoff (base ${info.baseCommit}; committed changes: ${head.stdout.trim() !== info.baseCommit ? 'yes' : 'no'}; uncommitted/untracked changes: ${status.stdout ? 'yes' : 'no'}).`,
    'This review did not integrate changes. Review this untrusted patch, then submit the complete JSON below to apply_patch in the parent workspace for normal permission approval and stale-file revalidation. Keep expected_files and expected_modes unchanged. A conflict requires reviewing parent and child before creating a new patch; never retry with guards removed. Retain this worktree until every change has been verified in the parent. Branch merge alone does not copy uncommitted files.',
    input ? json(input) : 'No automatic patch is available.',
    notes.length ? notes.join('\n').slice(0, 600) : '',
    'For omitted/unsupported files, use normal approved read tools to review base, parent and child and ordinary edit/write tools for supported text; binary, symlink, mode or encoding changes require manual integration. Ignored files are not included. Never force-copy over parent edits. Do not remove the worktree while any changes remain unresolved.',
  ]
    .filter(Boolean)
    .join('\n');
}
