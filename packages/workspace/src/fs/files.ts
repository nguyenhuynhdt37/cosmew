import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import type {WorkspaceRoot} from './paths';
import {gitArgs, gitEnvironment, trustedGitExecutable} from '../git/trusted-git';

export interface FileListing {
  /** Workspace-relative paths with `/` separators, sorted. */
  files: string[];
  /** True when the walk stopped at `maxEntries` or the deadline. */
  incomplete: boolean;
}

/**
 * Repository configuration is untrusted: `core.fsmonitor` names a program Git runs while listing
 * files, so an opened repository could execute code outside the sandbox. Listing therefore invokes
 * the trusted system Git binary with fsmonitor/hooks/global-system config/protocols disabled and
 * refuses implicit bare repositories (ADR 0037).
 */
function runTrustedGit(
  workspace: WorkspaceRoot,
  args: string[],
  options: {stdin?: Buffer; stdout: 'pipe' | 'ignore'; stderr: 'pipe' | 'ignore'; literalPathspecs?: boolean},
): {exitCode: number; stdout: string; stderr: string} | null {
  const executable = trustedGitExecutable(workspace.root);
  if (!executable) return null;
  // `git check-ignore` rejects `--literal-pathspecs` (`pathspec magic not supported by this command`);
  // keep every other hardened flag from `gitArgs`.
  const argv = options.literalPathspecs
    ? gitArgs({args})
    : gitArgs({args}).filter(arg => arg !== '--literal-pathspecs');
  try {
    const result = Bun.spawnSync([executable, ...argv], {
      cwd: workspace.root,
      env: gitEnvironment(),
      ...(options.stdin ? {stdin: options.stdin} : {}),
      stdout: options.stdout,
      stderr: options.stderr,
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout ? Buffer.from(result.stdout).toString('utf8') : '',
      stderr: result.stderr ? Buffer.from(result.stderr).toString('utf8') : '',
    };
  } catch {
    return null;
  }
}

/** Dependency, build and VCS directories never treated as project scopes (W1.5 security review). */
export const VENDORED_DIRECTORIES: readonly string[] = [
  'node_modules',
  'vendor',
  '.git',
  'dist',
  'build',
  'target',
  '.venv',
];

/**
 * Whether a workspace-relative directory is third-party or ignored content: any segment is a
 * vendored directory, or Git (run with the hardened options above) reports it ignored. Repository
 * text there must never become project instructions. Git failing (not a repository, no git) leaves
 * only the vendored list.
 */
export function ignoredDirectory(workspace: WorkspaceRoot, relative: string): boolean {
  if (relative === '.' || !relative) return false;
  const segments = relative.split('/');
  if (segments.some(segment => VENDORED_DIRECTORIES.includes(segment.toLowerCase()))) return true;
  const git = runTrustedGit(workspace, ['check-ignore', '-q', '--', `${relative}/`], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  return git?.exitCode === 0;
}

/**
 * Batch version of `ignoredDirectory`: checks many workspace-relative directories with at most one
 * hardened `git check-ignore --stdin -z` invocation instead of spawning Git per directory.
 */
export function ignoredDirectories(workspace: WorkspaceRoot, relatives: readonly string[]): Set<string> {
  const ignored = new Set<string>();
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const relative of relatives) {
    if (!relative || relative === '.' || seen.has(relative)) continue;
    seen.add(relative);
    const segments = relative.split('/');
    if (segments.some(segment => VENDORED_DIRECTORIES.includes(segment.toLowerCase()))) ignored.add(relative);
    else candidates.push(relative);
  }
  if (!candidates.length) return ignored;
  const git = runTrustedGit(workspace, ['check-ignore', '--stdin', '-z'], {
    stdin: Buffer.from(candidates.map(item => `${item}/\0`).join(''), 'utf8'),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (!git) return ignored;
  if (git.exitCode === 0) {
    for (const raw of git.stdout.split('\0')) {
      if (!raw) continue;
      ignored.add(raw.endsWith('/') ? raw.slice(0, -1) : raw);
    }
  } else if (git.exitCode !== 1 && !git.stderr.startsWith('fatal: not a git repository (')) {
    // Git aborts the whole batch on one bad path (e.g. beyond a symlink); never let that
    // un-ignore the others: check each candidate on its own, exactly like the per-path helper.
    for (const relative of candidates) if (ignoredDirectory(workspace, relative)) ignored.add(relative);
  }
  return ignored;
}

/**
 * Files a tool may search: tracked and untracked-but-not-ignored files from Git when the root is
 * a repository, otherwise a walk that skips `.git` and never follows symlinked directories.
 */
export function listWorkspaceFiles(
  workspace: WorkspaceRoot,
  options: {directory?: string; maxEntries?: number; deadline?: number} = {},
): FileListing {
  const maxEntries = options.maxEntries ?? 50000;
  const deadline = options.deadline ?? Date.now() + 30000;
  const directory = options.directory === undefined ? undefined : workspace.resolve(options.directory);
  if (directory && directory.kind !== 'directory') return {files: [], incomplete: false};
  const prefix = directory && directory.relative !== '.' ? directory.relative : '';
  const git = runTrustedGit(
    workspace,
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', ...(prefix ? ['--', prefix + '/'] : [])],
    {
      stdout: 'pipe',
      stderr: 'ignore',
      literalPathspecs: true,
    },
  );
  if (git?.exitCode === 0) {
    const all = git.stdout.split('\0').filter(Boolean);
    const files = [...new Set(all)].filter(path => !path.split('/').some(part => part.toLowerCase() === '.git')).sort();
    return {files: files.slice(0, maxEntries), incomplete: files.length > maxEntries};
  }
  const files: string[] = [];
  let incomplete = false;
  const walk = (dir: string, prefix: string) => {
    if (incomplete) return;
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= maxEntries || Date.now() > deadline) {
        incomplete = true;
        return;
      }
      if (entry.name.toLowerCase() === '.git' || entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else if (entry.isFile()) files.push(rel);
    }
  };
  walk(directory?.absolute ?? workspace.root, prefix);
  return {files: files.sort(), incomplete};
}
