import {FutrynError} from '@cosmew/contracts';

export type WorktreeRefusal = 'not-a-repository' | 'git-unavailable' | 'no-commit' | 'create-failed';

export class WorktreeError extends FutrynError {
  constructor(readonly reason: WorktreeRefusal) {
    super(reason === 'create-failed' ? 'STORAGE' : 'UNSUPPORTED');
  }
}

export interface WorktreeInfo {
  /** Canonical absolute path of the worktree directory (the child's workspace and only writable root). */
  path: string;
  branch: string;
  baseCommit: string;
  /** Common Git directory of the main repository; commands may read it (never write it). */
  gitCommonDir: string;
  repositoryRoot: string;
}

export interface WorktreeFinish {
  /** True when the worktree holds uncommitted changes or commits beyond the base. */
  changed: boolean;
  /** True when the (unchanged) worktree and its branch were deleted. */
  removed: boolean;
}

export interface PruneOrphanWorktreesOptions {
  /** Minimum age (ms) before an unchanged worktree is considered orphaned. Defaults to 1 hour. */
  maxAgeMs?: number;
  /** Agent IDs owned by the active session that must never be pruned. */
  activeAgentIds?: ReadonlySet<string>;
  /** Optional clock override (epoch ms) for deterministic testing. */
  now?: number;
}

export interface PruneOrphanWorktreesResult {
  removed: string[];
  kept: string[];
}

export const DEFAULT_ORPHAN_WORKTREE_MAX_AGE_MS = 60 * 60 * 1000;

export interface GitWorktreesOptions {
  workspaceRoot: string;
  /**
   * Parent of the per-repository worktree directories. The host passes a directory under Cosmew's per-user
   * state (`~/.futryn-worktrees`, a sibling of the state directory because policy denies the state directory to children); the fallback is a per-user directory in the OS temp directory, never a
   * shared fixed path. Every component created or used must be a real directory owned by the current user
   * with mode 0700 (symlinks and other owners are refused).
   */
  baseDirectory?: string;
}

export interface WorktreeGitResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type WorktreeGitRunner = (cwd: string, args: string[], overrides?: string[]) => WorktreeGitResult;
