import {realpathSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve, sep} from 'node:path';
import type {CommandRequest, PermissionDecision} from '@cosmew/contracts';
import {commandText, SAFE_GIT_GLOBAL_OPTIONS, SENSITIVE_HOME_PATHS} from '@cosmew/security';
import {readDecision, sandboxConfig, type ToolDispatcherOptions} from '../context';
import {outsideWorkingDirectories} from '../working-roots';

const NO_FILE_OPERANDS = new Set(['echo', 'false', 'id', 'pwd', 'seq', 'tr', 'true', 'uname', 'which', 'whoami']);
const HOME = homedir();
const GIT_VALUE_OPTIONS = new Set(['--format', '--pretty', '--sort']);
const SAFE_GIT_PATHSPEC_MAGIC = new Set(['literal', 'top', 'icase']);

interface ExtractedOperands {
  paths: string[];
  repoRelativePaths: string[];
  ambiguous: boolean;
}

function parseGitPathOperand(arg: string, out: ExtractedOperands): void {
  // Pathspec magic `:(magic,...)path`
  if (arg.startsWith(':(')) {
    const match = /^:\(([^)]*)\)(.*)$/.exec(arg);
    if (!match) {
      out.ambiguous = true;
      return;
    }
    const magicTokens = match[1]!
      .split(',')
      .map(token => token.trim().toLowerCase())
      .filter(Boolean);
    const rest = match[2]!;
    const hasLiteral = magicTokens.includes('literal');
    const hasTop = magicTokens.includes('top');
    const allSafeMagic = magicTokens.length > 0 && magicTokens.every(token => SAFE_GIT_PATHSPEC_MAGIC.has(token));
    if (!rest || !allSafeMagic || (!hasLiteral && /[*?[]/.test(rest))) {
      out.ambiguous = true;
    }
    if (rest) {
      out.paths.push(rest);
      if (hasTop) out.repoRelativePaths.push(rest);
    }
    return;
  }

  // Stage revspec `:0:path`, `:1:sub/.env`, `:2:path`, `:3:path`
  const stageMatch = /^:[0-3]:(.*)$/.exec(arg);
  if (stageMatch) {
    const rest = stageMatch[1]!;
    if (!rest) {
      out.ambiguous = true;
      return;
    }
    out.paths.push(rest);
    out.repoRelativePaths.push(rest);
    return;
  }

  // Shorthand magic (`:/path`, `:!path`, `:^path`) or index revspec (`:.env`, `:sub/.env`)
  if (arg.startsWith(':')) {
    const shorthandMatch = /^:([/!^]+)(.*)$/.exec(arg);
    if (shorthandMatch) {
      const prefix = shorthandMatch[1]!;
      const rest = shorthandMatch[2]!;
      if (!rest || prefix.includes('!') || prefix.includes('^') || /[*?[]/.test(rest)) {
        out.ambiguous = true;
      }
      if (rest) {
        out.paths.push(rest);
        if (prefix.includes('/')) out.repoRelativePaths.push(rest);
      }
      return;
    }
    const rest = arg.slice(1);
    if (!rest) {
      out.ambiguous = true;
      return;
    }
    out.paths.push(rest);
    out.repoRelativePaths.push(rest);
    const lastColon = rest.lastIndexOf(':');
    if (lastColon !== -1) {
      const tail = rest.slice(lastColon + 1);
      if (!tail) {
        out.ambiguous = true;
      } else {
        out.paths.push(tail);
        out.repoRelativePaths.push(tail);
      }
    }
    return;
  }

  // Tree-ish revspec `HEAD:.env`, `refs/heads/main:.env`, `origin/main:.env`, `HEAD@{12:00}:.env`
  const lastColon = arg.lastIndexOf(':');
  if (lastColon !== -1) {
    const afterLast = arg.slice(lastColon + 1);
    if (!afterLast) {
      out.ambiguous = true;
      return;
    }
    out.paths.push(afterLast);
    out.repoRelativePaths.push(afterLast);
    const firstColon = arg.indexOf(':');
    if (firstColon !== lastColon) {
      const afterFirst = arg.slice(firstColon + 1);
      if (afterFirst) {
        out.paths.push(afterFirst);
        out.repoRelativePaths.push(afterFirst);
      }
    }
    return;
  }

  out.paths.push(arg);
}

/** Options with attached operands that name input files on the supported POSIX tools. */
function fileOperands([name, ...args]: string[]): ExtractedOperands {
  const out: ExtractedOperands = {paths: [], repoRelativePaths: [], ambiguous: false};
  if (!name || NO_FILE_OPERANDS.has(name)) return out;
  const gitSubcommand =
    name === 'git' ? args.find(arg => !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg)) : undefined;
  const rawPaths: string[] = [];
  let positional = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--' && !positional) {
      positional = true;
      continue;
    }
    if (!positional && name === 'git' && GIT_VALUE_OPTIONS.has(arg)) {
      // A separate `--` is consumed as the option value. Every other following token is still
      // checked as an operand: `git show --pretty HEAD:.env` treats `--pretty` as a flag and reads
      // the revspec, so skipping it would let a secret-file read bypass evaluateRead.
      if (args[i + 1] === '--') i++;
      continue;
    }
    if (positional || !arg.startsWith('-')) rawPaths.push(arg);
    // A preceding option that takes a value can consume an apparent `--`.
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      if (equal !== -1 && !/^--(?:format|pretty|sort)=/.test(arg)) rawPaths.push(arg.slice(equal + 1));
    } else if (arg.startsWith('-')) {
      const attached = /^(?:grep|rg)$/.test(name)
        ? /^-[^-]*?f(.+)$/.exec(arg)?.[1]
        : name === 'base64' || name === 'find'
          ? /^-[^-]*?[if](.+)$/.exec(arg)?.[1]
          : undefined;
      if (attached) rawPaths.push(attached);
    }
  }
  if (name !== 'git') {
    out.paths.push(...rawPaths);
    return out;
  }
  // `git branch` only accepts ref patterns, never file/revspec paths.
  if (gitSubcommand === 'branch') return out;
  let skippedSubcommand = false;
  for (const arg of rawPaths) {
    if (!skippedSubcommand && arg === gitSubcommand) {
      skippedSubcommand = true;
      continue;
    }
    parseGitPathOperand(arg, out);
  }
  return out;
}

/** True when `rg` asks to inspect hidden/ignored files (e.g. `--hidden`, `--no-ignore`, `-.`, `-u`). */
function hasUnsafeRipgrepFlags(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (/^--(?:hidden|no-ignore(?:-[a-z-]+)?|unrestricted)(?:=|$)/.test(arg)) return true;
    if (arg.startsWith('-') && !arg.startsWith('--') && /[u.]/.test(arg.slice(1))) return true;
  }
  return false;
}

function isRipgrepFilesOnly(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (arg === '--files') return true;
  }
  return false;
}

function isRecursiveGrep(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (/^--(?:rec|dir)|^-[^-]*[rRd]/.test(arg)) return true;
  }
  return false;
}

function isGitDiffNoIndex(args: readonly string[]): boolean {
  let seenDiff = false;
  for (const arg of args) {
    if (arg === '--') break;
    if (!seenDiff && !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg)) {
      if (arg !== 'diff') return false;
      seenDiff = true;
      continue;
    }
    if (seenDiff && arg === '--no-index') return true;
  }
  return false;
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
    else if (!/^(?:-[inFvwxHsc]+|--(?:ignore-case|line-number|fixed-strings))$/.test(arg)) return [];
  }
  return explicitPattern ? operands : operands.slice(1);
}

function implicitlyTraverses([name, ...args]: string[]): boolean {
  // Git's tree and worktree queries may include paths absent from the command line.
  if (name === 'git')
    return args.find(arg => !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg)) !== 'branch';
  if (name === 'find') return true;
  if (name === 'grep') return isRecursiveGrep(args);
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
