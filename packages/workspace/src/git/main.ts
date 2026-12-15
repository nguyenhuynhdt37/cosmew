import {createHash} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {buildWorktreeHandoff} from './worktree-handoff';
import {
  DEFAULT_ORPHAN_WORKTREE_MAX_AGE_MS,
  WorktreeError,
  type GitWorktreesOptions,
  type PruneOrphanWorktreesOptions,
  type PruneOrphanWorktreesResult,
  type WorktreeFinish,
  type WorktreeGitResult,
  type WorktreeInfo,
} from './worktree-types';

/**
 * Isolated Git worktrees for subagents (`isolation: "worktree"`, Wave 2 S5c). Every Git invocation runs with
 * the same hardening as the listing and /diff collectors (ADR 0037): no fsmonitor, no hooks, explicit bare
 * repositories only, inherited `GIT_*` variables dropped, repository clean/process filter drivers disabled.
 * `.git` is only ever written here, by the host (`git worktree add/remove`), never by the child.
 */
const SAFE_GIT_ARGS = [
  '--literal-pathspecs',
  '-c',
  'core.fsmonitor=false',
  '-c',
  `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
  '-c',
  'safe.bareRepository=explicit',
  '-c',
  'core.quotePath=false',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'submodule.recurse=false',
  '-c',
  'protocol.allow=never',
];

const gitEnvironment = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  LC_ALL: 'C',
});

export class GitWorktrees {
  private readonly workspaceRoot: string;
  private readonly baseDirectory: string;

  constructor(options: GitWorktreesOptions) {
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.baseDirectory = resolve(
      options.baseDirectory ?? join(tmpdir(), `futryn-worktrees-${process.getuid?.() ?? 'user'}`),
    );
  }

  /** Creates `directory` (and missing parents) as 0700 and verifies each created/own component with lstat. */
  private ensurePrivateDirectory(directory: string, ownedFrom: string): void {
    const chain: string[] = [];
    for (let current = directory; ; current = dirname(current)) {
      chain.unshift(current);
      if (current === ownedFrom || dirname(current) === current) break;
    }
    mkdirSync(dirname(chain[0]!), {recursive: true, mode: 0o700});
    const uid = process.getuid?.();
    for (const part of chain) {
      let info = lstatSync(part, {throwIfNoEntry: false});
      if (!info) {
        mkdirSync(part, {mode: 0o700});
        info = lstatSync(part);
      }
      if (!info.isDirectory() || info.isSymbolicLink()) throw new WorktreeError('create-failed');
      if (process.platform === 'win32') continue;
      if (uid !== undefined && info.uid !== uid) throw new WorktreeError('create-failed');
      if ((info.mode & 0o077) !== 0) throw new WorktreeError('create-failed');
    }
  }

  private git(cwd: string, args: string[], overrides: string[] = []): WorktreeGitResult {
    try {
      const result = Bun.spawnSync(['git', ...SAFE_GIT_ARGS, ...overrides, ...args], {
        cwd,
        env: gitEnvironment(),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      return {
        status: result.exitCode,
        stdout: new TextDecoder('utf-8', {ignoreBOM: true}).decode(result.stdout),
        stderr: new TextDecoder('utf-8', {ignoreBOM: true}).decode(result.stderr),
        error: undefined,
      };
    } catch {
      return {status: null, stdout: '', stderr: '', error: 'git-unavailable'};
    }
  }

  /** Disables repository-configured clean/process filter drivers (they would execute repository commands). */
  private filterOverrides(cwd: string): string[] {
    const config = this.git(cwd, [
      'config',
      '--null',
      '--name-only',
      '--get-regexp',
      '^filter\\..*\\.(clean|smudge|process)$',
    ]);
    const drivers = new Set(
      config.stdout
        .split('\0')
        .filter(Boolean)
        .map(key => key.replace(/\.(clean|smudge|process)$/, '')),
    );
    return [...drivers].flatMap(driver => [
      '-c',
      `${driver}.clean=`,
      '-c',
      `${driver}.smudge=`,
      '-c',
      `${driver}.process=`,
      '-c',
      `${driver}.required=false`,
    ]);
  }

  private locate(agentId: string) {
    if (!/^[A-Za-z0-9-]{8,64}$/.test(agentId)) throw new WorktreeError('create-failed');
    const inside = this.git(this.workspaceRoot, ['rev-parse', '--is-inside-work-tree']);
    if (inside.error) throw new WorktreeError('git-unavailable');
    if (inside.status !== 0 || inside.stdout.trim() !== 'true') throw new WorktreeError('not-a-repository');
    const top = this.git(this.workspaceRoot, ['rev-parse', '--show-toplevel']);
    const common = this.git(this.workspaceRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    if (top.status !== 0 || common.status !== 0) throw new WorktreeError('create-failed');
    const repositoryRoot = realpathSync.native(top.stdout.trim());
    const gitCommonDir = realpathSync.native(common.stdout.trim());
    const repoKey = createHash('sha256').update(repositoryRoot).digest('hex').slice(0, 12);
    const parent = join(this.baseDirectory, repoKey);
    return {
      repositoryRoot,
      gitCommonDir,
      parent,
      branch: `futryn/agent-${agentId}`,
      path: join(parent, agentId),
    };
  }

  /** Creates a worktree on a fresh branch at the current HEAD; refuses anything that is not a Git working tree. */
  create(agentId: string): WorktreeInfo {
    const where = this.locate(agentId);
    const head = this.git(this.workspaceRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    if (head.status !== 0) throw new WorktreeError('no-commit');
    const base = head.stdout.trim();
    this.ensurePrivateDirectory(where.parent, this.baseDirectory);
    // `worktree add` checks files out, which would run repository smudge/process filters: disable every
    // configured driver (plus the clean side) for the checkout.
    const added = this.git(
      where.repositoryRoot,
      ['worktree', 'add', '--quiet', '-b', where.branch, where.path, base],
      this.filterOverrides(where.repositoryRoot),
    );
    if (added.status !== 0) throw new WorktreeError('create-failed');
    return {
      path: realpathSync.native(where.path),
      branch: where.branch,
      baseCommit: base,
      gitCommonDir: where.gitCommonDir,
      repositoryRoot: where.repositoryRoot,
    };
  }

  /** Reopens a worktree that a previous call kept (e.g. before a restart); undefined when it is gone. */
  open(agentId: string): WorktreeInfo | undefined {
    const where = this.locate(agentId);
    if (!existsSync(where.path)) return undefined;
    const path = realpathSync.native(where.path);
    const head = this.git(path, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    const main = this.git(this.workspaceRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    if (head.status !== 0 || main.status !== 0) return undefined;
    const base = this.git(path, ['merge-base', head.stdout.trim(), main.stdout.trim()]);
    return {
      path,
      branch: where.branch,
      baseCommit: base.status === 0 ? base.stdout.trim() : head.stdout.trim(),
      gitCommonDir: where.gitCommonDir,
      repositoryRoot: where.repositoryRoot,
    };
  }

  exists(info: Pick<WorktreeInfo, 'path'>): boolean {
    return existsSync(info.path);
  }

  /** Read-only, bounded review. Integration is an ordinary guarded apply_patch call by the parent. */
  handoff(info: WorktreeInfo): string {
    return buildWorktreeHandoff(
      info,
      this.workspaceRoot,
      (cwd, args, overrides) => this.git(cwd, args, overrides),
      cwd => this.filterOverrides(cwd),
    );
  }

  /** Whether the worktree differs from its base: uncommitted/untracked files or new commits. */
  hasChanges(info: WorktreeInfo): boolean {
    if (!existsSync(info.path)) return false;
    const overrides = this.filterOverrides(info.path);
    const status = this.git(info.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], overrides);
    // An inspection failure is treated as "changed": never delete work we could not examine.
    if (status.status !== 0 || status.stdout.length > 0) return true;
    const head = this.git(info.path, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    return head.status !== 0 || head.stdout.trim() !== info.baseCommit;
  }

  /** Deletes an unchanged worktree and its branch; keeps (and reports) one that holds changes. */
  finish(info: WorktreeInfo): WorktreeFinish {
    if (this.hasChanges(info)) return {changed: true, removed: false};
    this.remove(info);
    return {changed: false, removed: true};
  }

  remove(info: WorktreeInfo): void {
    this.git(info.repositoryRoot, ['worktree', 'remove', '--force', info.path]);
    if (existsSync(info.path)) rmSync(info.path, {recursive: true, force: true});
    this.git(info.repositoryRoot, ['worktree', 'prune']);
    this.git(info.repositoryRoot, ['branch', '-D', info.branch]);
  }

  /**
   * Safely prunes stale, unchanged orphan worktrees for the current repository.
   * Never deletes worktrees with uncommitted/untracked/committed changes, active session worktrees,
   * worktrees newer than `maxAgeMs`, symlinks, or non-empty directories that cannot be inspected.
   */
  pruneOrphanWorktrees(maxAgeOrOptions?: number | PruneOrphanWorktreesOptions): PruneOrphanWorktreesResult {
    const removed: string[] = [];
    const kept: string[] = [];
    const options: PruneOrphanWorktreesOptions =
      typeof maxAgeOrOptions === 'number' ? {maxAgeMs: maxAgeOrOptions} : (maxAgeOrOptions ?? {});
    const maxAgeMs =
      typeof options.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs) && options.maxAgeMs >= 0
        ? options.maxAgeMs
        : DEFAULT_ORPHAN_WORKTREE_MAX_AGE_MS;
    const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
    const activeAgentIds = options.activeAgentIds;

    if (!existsSync(this.baseDirectory)) return {removed, kept};
    const isPrivateOwnedDir = (dir: string): boolean => {
      const info = lstatSync(dir, {throwIfNoEntry: false});
      if (!info || !info.isDirectory() || info.isSymbolicLink()) return false;
      if (process.platform === 'win32') return true;
      const uid = process.getuid?.();
      if (uid !== undefined && info.uid !== uid) return false;
      return (info.mode & 0o077) === 0;
    };
    if (!isPrivateOwnedDir(this.baseDirectory)) return {removed, kept};

    const inside = this.git(this.workspaceRoot, ['rev-parse', '--is-inside-work-tree']);
    if (inside.error || inside.status !== 0 || inside.stdout.trim() !== 'true') return {removed, kept};
    const top = this.git(this.workspaceRoot, ['rev-parse', '--show-toplevel']);
    if (top.status !== 0) return {removed, kept};
    const repositoryRoot = realpathSync.native(top.stdout.trim());
    const repoKey = createHash('sha256').update(repositoryRoot).digest('hex').slice(0, 12);
    const parent = join(this.baseDirectory, repoKey);
    if (!existsSync(parent) || !isPrivateOwnedDir(parent)) return {removed, kept};

    let entries: string[];
    try {
      entries = readdirSync(parent).sort();
    } catch {
      return {removed, kept};
    }

    for (const entry of entries) {
      if (!/^[A-Za-z0-9-]{8,64}$/.test(entry)) continue;
      if (activeAgentIds?.has(entry)) {
        kept.push(entry);
        continue;
      }
      const entryPath = join(parent, entry);
      const stat = lstatSync(entryPath, {throwIfNoEntry: false});
      if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) continue;
      if (maxAgeMs > 0 && now - stat.mtimeMs < maxAgeMs) {
        kept.push(entry);
        continue;
      }
      let info: WorktreeInfo | undefined;
      try {
        info = this.open(entry);
      } catch {
        info = undefined;
      }
      if (info) {
        if (this.hasChanges(info)) {
          kept.push(entry);
          continue;
        }
        this.remove(info);
        removed.push(entry);
        continue;
      }
      // Only remove an unopenable directory if it is completely empty; never discard uninspectable work.
      let childEntries: string[];
      try {
        childEntries = readdirSync(entryPath);
      } catch {
        kept.push(entry);
        continue;
      }
      if (childEntries.length === 0) {
        rmSync(entryPath, {recursive: true, force: true});
        this.git(repositoryRoot, ['worktree', 'prune']);
        this.git(repositoryRoot, ['branch', '-d', `futryn/agent-${entry}`]);
        removed.push(entry);
      } else {
        kept.push(entry);
      }
    }

    if (removed.length > 0) {
      this.git(repositoryRoot, ['worktree', 'prune']);
    }
    return {removed, kept};
  }
}
