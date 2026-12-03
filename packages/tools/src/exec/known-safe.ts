import {realpathSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve, sep} from 'node:path';
import type {CommandRequest, PermissionDecision} from '@cosmew/contracts';
import {commandText, SAFE_GIT_GLOBAL_OPTIONS, SENSITIVE_HOME_PATHS} from '@cosmew/security';
import {readDecision, sandboxConfig, type ToolDispatcherOptions} from '../context';
import {outsideWorkingDirectories} from '../working-roots';

const NO_FILE_OPERANDS = new Set(['echo', 'false', 'id', 'pwd', 'seq', 'tr', 'true', 'uname', 'which', 'whoami']);
const HOME = homedir();

/** Options with attached operands that name input files on the supported POSIX tools. */
function fileOperands([name, ...args]: string[]): string[] {
  if (!name || NO_FILE_OPERANDS.has(name)) return [];
  const paths: string[] = [];
  let positional = false;
  for (const arg of args) {
    if (arg === '--' && !positional) {
      positional = true;
      continue;
    }
    if (positional || !arg.startsWith('-')) paths.push(arg);
    // A preceding option that takes a value can consume an apparent `--`.
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      if (equal !== -1 && !/^--(?:format|pretty)=/.test(arg)) paths.push(arg.slice(equal + 1));
    } else if (arg.startsWith('-')) {
      const attached = /^(?:grep|rg)$/.test(name)
        ? /^-[^-]*?f(.+)$/.exec(arg)?.[1]
        : name === 'base64' || name === 'find'
          ? /^-[^-]*?[if](.+)$/.exec(arg)?.[1]
          : undefined;
      if (attached) paths.push(attached);
    }
  }
  // rev:path and the :(literal) pathspec prefix name a path inside the repository.
  return name === 'git' ? paths.map(arg => arg.replace(/^(?::\(literal\)|[^/:]+:)/, '')) : paths;
}

/** Identify ripgrep's search roots. An ambiguous option grammar cannot prove a file-only search. */
function ripgrepSearchPaths(args: readonly string[]): string[] {
  const operands: string[] = [];
  let explicitPattern = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') operands.push(arg);
    else if (arg === '--files') explicitPattern = true;
    else if (/^(?:-[inFvwxHhsc]*[ef]|--(?:regexp|file))(?:$|=)/.test(arg)) {
      explicitPattern = true;
      if (!arg.includes('=')) i++;
    } else if (/^-[inFvwxHhsc]*[ef].+/.test(arg)) explicitPattern = true;
    else if (!/^(?:-[inFvwxHsc]+|--(?:hidden|ignore-case|line-number|fixed-strings|no-ignore))$/.test(arg)) return [];
  }
  return explicitPattern ? operands : operands.slice(1);
}

function implicitlyTraverses([name, ...args]: string[]): boolean {
  // Git's tree and worktree queries may include paths absent from the command line.
  if (name === 'git')
    return args.find(arg => !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg)) !== 'branch';
  if (name === 'find') return true;
  if (name === 'grep') return args.some(arg => /^--(?:rec|dir)|^-[^-]*[rRd]/.test(arg));
  return name === 'ls' && args.some(arg => /^--rec|^-[^-]*R/.test(arg));
}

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
  for (const command of commands) {
    const searchPaths = protectTraversal && command[0] === 'rg' ? ripgrepSearchPaths(command.slice(1)) : undefined;
    if (protectTraversal && (searchPaths?.length === 0 || searchPaths?.includes('') || implicitlyTraverses(command)))
      ask ??= traversalAsk;
    const paths = fileOperands(command);
    const cdTargets: string[] = [];
    for (const directory of directories) {
      for (const path of paths) {
        if (!path || path === '-') continue;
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
        if (decision.effect === 'deny') return {decision, targets};
        const sensitive = SENSITIVE_HOME_PATHS.some(entry => {
          const protectedPath = join(HOME, entry).toLowerCase();
          const candidate = absolute.toLowerCase();
          return candidate === protectedPath || candidate.startsWith(protectedPath + sep);
        });
        if (sensitive || outside) ask = {effect: 'ask', reason: 'outside-command-path'};
        else if (decision.effect === 'ask') ask ??= {effect: 'ask', reason: 'known-safe-command-ask'};
        if (searchPaths?.includes(path) && !isFile(absolute)) ask ??= traversalAsk;
        if (command[0] === 'cd') cdTargets.push(absolute);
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
const SAFE_GIT = `git() (
  export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ATTR_NOSYSTEM=1
  export GIT_OPTIONAL_LOCKS=0 GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL= GIT_LITERAL_PATHSPECS=1
  git_dir=$(/usr/bin/git rev-parse --absolute-git-dir) || exit
  common=$(/usr/bin/git rev-parse --path-format=absolute --git-common-dir) || exit
  work_tree=$(/usr/bin/git rev-parse --show-toplevel) || exit
  work_tree=$(cd -- "$work_tree" && pwd -P) || exit
  case "$work_tree/" in
    APPROVED_WORKING_ROOTS) ;;
    *) printf '%s\\n' 'Git work tree is outside the approved working directories.' >&2; exit 1 ;;
  esac
  format=$(/usr/bin/git rev-parse --show-object-format) || exit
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
    -c core.fsmonitor=false -c core.hooksPath=/dev/null -c diff.ignoreSubmodules=all \\
    -c submodule.recurse=false -c status.submoduleSummary=false "$@"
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
