import {realpathSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve, sep} from 'node:path';
import type {CommandRequest, PermissionDecision} from '@cosmew/contracts';
import {commandText, SAFE_GIT_GLOBAL_OPTIONS, SENSITIVE_HOME_PATHS} from '@cosmew/security';
import {readDecision, sandboxConfig, type ToolDispatcherOptions} from '../../context/main';
import {outsideWorkingDirectories} from '../../working-roots';
import {
  fileOperands,
  hasUnsafeRipgrepFlags,
  implicitlyTraverses,
  isGitDiffNoIndex,
  isRecursiveGrep,
  isRipgrepFilesOnly,
  ripgrepSearchPaths,
} from './known-safe-operands';

const HOME = homedir();

function isFile(path: string): boolean {
  try {
    return statSync(path, {throwIfNoEntry: false})?.isFile() ?? false;
  } catch {
    return false;
  }
}

export function reviewKnownSafePaths(
  options: ToolDispatcherOptions,
  commands: string[][],
  cwd: string,
): {decision: PermissionDecision; targets: string[]} {
  let ask: PermissionDecision | undefined;
  const targets: string[] = [];
  const directories = new Set([cwd]);
  const config = sandboxConfig(options);
  const protectTraversal =
    process.env.COSMEW_SANDBOX_HIDE_SECRETS !== undefined ||
    !!config.denyRead?.length ||
    (config.hasReadRestrictions ?? !!options.readPolicy);
  const traversalAsk: PermissionDecision = {effect: 'ask', reason: 'known-safe-command-ask'};
  const checkPath = (
    directory: string,
    path: string,
    requireFile: boolean,
  ): {deny?: PermissionDecision; absolute: string} => {
    const raw = isAbsolute(path) ? path : directory + sep + path;
    let absolute: string;
    try {
      absolute = realpathSync.native(raw);
    } catch {
      // A missing leaf can still be under a symlink or outside the current working roots.
      try {
        absolute = join(realpathSync.native(dirname(raw)), path.split(sep).at(-1)!);
      } catch {
        if (path.split(sep).includes('..')) ask ??= {effect: 'ask', reason: 'outside-command-path'};
        absolute = resolve(raw);
      }
    }
    const relative = options.workspace.relativeOf(absolute);
    const outside = outsideWorkingDirectories(options, absolute);
    const decision = readDecision(
      options,
      outside || isAbsolute(relative) || relative.startsWith('../') ? absolute : relative,
      absolute,
    );
    targets.push(absolute);
    if (decision.effect === 'deny') return {deny: decision, absolute};
    const sensitive = SENSITIVE_HOME_PATHS.some(entry => {
      const protectedPath = join(HOME, entry).toLowerCase();
      const candidate = absolute.toLowerCase();
      return candidate === protectedPath || candidate.startsWith(protectedPath + sep);
    });
    if (sensitive || outside) ask = {effect: 'ask', reason: 'outside-command-path'};
    else if (decision.effect === 'ask') ask ??= {effect: 'ask', reason: 'known-safe-command-ask'};
    if (requireFile && !isFile(absolute)) ask ??= traversalAsk;
    return {absolute};
  };

  for (const command of commands) {
    const [name, ...args] = command;
    // Always ask for recursive content-reading commands outside SAFE_GIT even under default
    // settings (ADR 0081), so they cannot silently traverse `.git/config`, `.env`, or key files.
    if (name === 'grep' && isRecursiveGrep(args)) ask ??= traversalAsk;
    const rgFilesOnly = name === 'rg' && isRipgrepFilesOnly(args);
    const rgUnsafe = name === 'rg' && hasUnsafeRipgrepFlags(args);
    if (rgUnsafe) ask ??= traversalAsk;
    const checkRgFileOnly = name === 'rg' && (protectTraversal || !rgFilesOnly);
    const searchPaths = checkRgFileOnly ? ripgrepSearchPaths(args) : undefined;
    if (checkRgFileOnly && (searchPaths?.length === 0 || searchPaths?.includes(''))) ask ??= traversalAsk;
    if (protectTraversal && implicitlyTraverses(command)) ask ??= traversalAsk;
    const gitNoIndex = name === 'git' && isGitDiffNoIndex(args);

    const extracted = fileOperands(command);
    if (extracted.ambiguous) ask ??= traversalAsk;
    const cdTargets: string[] = [];
    for (const directory of directories) {
      for (const path of extracted.paths) {
        if (!path || path === '-') continue;
        const requireFile = (searchPaths?.includes(path) ?? false) || gitNoIndex;
        const checked = checkPath(directory, path, requireFile);
        if (checked.deny) return {decision: checked.deny, targets};
        if (name === 'cd') cdTargets.push(checked.absolute);
      }
    }
    if (extracted.repoRelativePaths.length) {
      const repoRoot = options.workspace.root;
      if (!directories.has(repoRoot)) {
        for (const path of extracted.repoRelativePaths) {
          if (!path || path === '-') continue;
          const checked = checkPath(repoRoot, path, false);
          if (checked.deny) return {decision: checked.deny, targets};
        }
      }
    }
    // A conditional or piped cd may or may not affect the next command.
    for (const target of cdTargets) directories.add(target);
    if (directories.size > 16) return {decision: {effect: 'ask', reason: 'outside-command-path'}, targets};
  }
  return {decision: ask ?? {effect: 'allow', reason: 'known-safe-command'}, targets};
}

// Host-generated Git wrapper. Use the live repository's read-only metadata and an isolated
// common dir so concurrent changes to the repository config cannot install an executable filter.
const SAFE_GIT_REV_PARSE_FLAGS = '-c core.fsmonitor=false -c core.hooksPath=/dev/null -c safe.bareRepository=explicit';
const SAFE_GIT = `git() (
  export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ATTR_NOSYSTEM=1
  export GIT_OPTIONAL_LOCKS=0 GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL= GIT_LITERAL_PATHSPECS=1
  git_dir=$(/usr/bin/git ${SAFE_GIT_REV_PARSE_FLAGS} rev-parse --absolute-git-dir) || exit
  common=$(/usr/bin/git ${SAFE_GIT_REV_PARSE_FLAGS} rev-parse --path-format=absolute --git-common-dir) || exit
  work_tree=$(/usr/bin/git ${SAFE_GIT_REV_PARSE_FLAGS} rev-parse --show-toplevel) || exit
  work_tree=$(cd -- "$work_tree" && pwd -P) || exit
  case "$work_tree/" in
    APPROVED_WORKING_ROOTS) ;;
    *) printf '%s\\n' 'Git work tree is outside the approved working directories.' >&2; exit 1 ;;
  esac
  format=$(/usr/bin/git ${SAFE_GIT_REV_PARSE_FLAGS} rev-parse --show-object-format) || exit
  shadow=$(/usr/bin/mktemp -d "\${TMPDIR:-/tmp}/cosmew-safe-git.XXXXXXXXXX") || exit
  trap '/bin/rm -rf -- "$shadow"' EXIT
  case "$format" in
    sha1) ;;
    sha256) printf '[core]\\nrepositoryformatversion=1\\n[extensions]\\nobjectformat=sha256\\n' > "$shadow/config" || exit ;;
    *) exit 1 ;;
  esac
  /bin/mkdir "$shadow/info" || exit
  for entry in objects refs packed-refs shallow info/exclude info/sparse-checkout; do
    /bin/ln -s "$common/$entry" "$shadow/$entry" || exit
  done
  while :; do
    case "$1" in
      ${SAFE_GIT_GLOBAL_OPTIONS.join('|')}) shift ;;
      *) break ;;
    esac
  done
  case "$1" in
    status|diff) subcommand=$1; shift; set -- "$subcommand" --ignore-submodules=all "$@" ;;
  esac
  GIT_COMMON_DIR="$shadow" GIT_DIR="$git_dir" GIT_WORK_TREE="$work_tree" /usr/bin/git --no-pager \\
    -c core.fsmonitor=false -c core.hooksPath=/dev/null -c safe.bareRepository=explicit \\
    -c diff.ignoreSubmodules=all -c submodule.recurse=false -c status.submoduleSummary=false "$@"
)
`;

const guardedRequests = new WeakSet<CommandRequest>();

/** The guard is process-local metadata and cannot come from a model or a runtime fixture. */
export function guardKnownSafeRequest(request: CommandRequest): CommandRequest {
  guardedRequests.add(request);
  return request;
}

export function isGuardedRequest(request: CommandRequest): boolean {
  return guardedRequests.has(request);
}

export function guardedShellScript(command: string, roots: readonly string[], rg: string | null): string {
  const approvedRoots = [...new Set(roots)].map(root => commandText([root.replace(/\/+$/, '') + '/']) + '*').join('|');
  const git = SAFE_GIT.replace('APPROVED_WORKING_ROOTS', () => approvedRoots);
  const ripgrep = rg ? `rg() { ${commandText([rg])} "$@"; }\n` : '';
  return git + ripgrep + command;
}
