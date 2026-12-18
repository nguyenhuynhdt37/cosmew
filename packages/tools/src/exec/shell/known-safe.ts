import {lstatSync, readlinkSync, realpathSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve, sep} from 'node:path';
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

const MAX_PATH_RESOLUTION_DEPTH = 16;

function statPath(path: string) {
  try {
    return statSync(path, {throwIfNoEntry: false});
  } catch {
    return undefined;
  }
}

function sensitiveHomeRoots(): string[] {
  const home = homedir();
  const roots = [home];
  try {
    const canonical = realpathSync.native(home);
    if (canonical !== home) roots.push(canonical);
  } catch {
    // Bỏ qua khi thư mục home chưa tồn tại hoặc không chuẩn hoá được.
  }
  return roots;
}

function isSensitiveHomePath(path: string, homeRoots: readonly string[]): boolean {
  const candidate = path.toLowerCase();
  return homeRoots.some(root =>
    SENSITIVE_HOME_PATHS.some(entry => {
      const protectedPath = join(root, entry).toLowerCase();
      return candidate === protectedPath || candidate.startsWith(protectedPath + sep);
    }),
  );
}

/** Giải đường dẫn có mục lá chưa tồn tại hoặc symlink gãy mà không rơi vào vòng lặp vô hạn. */
function resolveCanonicalMissing(target: string, depth = 0): string | null {
  if (depth > MAX_PATH_RESOLUTION_DEPTH) return null;
  try {
    return realpathSync.native(target);
  } catch {
    const trimmed = target.length > 1 ? target.replace(/\/+$/, '') : target;
    try {
      if (lstatSync(trimmed).isSymbolicLink()) {
        const linkTarget = readlinkSync(trimmed);
        const next = isAbsolute(linkTarget) ? linkTarget : resolve(dirname(trimmed), linkTarget);
        return resolveCanonicalMissing(next, depth + 1);
      }
    } catch {
      // Mục hiện tại chưa tồn tại; tiếp tục chuẩn hoá thư mục cha.
    }
    const parent = dirname(trimmed);
    if (parent === trimmed) return null;
    const resolvedParent = resolveCanonicalMissing(parent, depth + 1);
    if (!resolvedParent) return null;
    const leaf = basename(trimmed);
    return leaf ? join(resolvedParent, leaf) : resolvedParent;
  }
}

function resolveCommandPath(
  raw: string,
  hasDotDot: boolean,
): {absolute: string; missingParentWithDotDot: boolean; unresolved: boolean} {
  try {
    return {absolute: realpathSync.native(raw), missingParentWithDotDot: false, unresolved: false};
  } catch {
    let missingParentWithDotDot = false;
    if (hasDotDot) {
      try {
        realpathSync.native(dirname(raw));
      } catch {
        missingParentWithDotDot = true;
      }
    }
    const resolved = resolveCanonicalMissing(raw);
    if (resolved !== null) return {absolute: resolved, missingParentWithDotDot, unresolved: false};
    return {absolute: resolve(raw), missingParentWithDotDot, unresolved: true};
  }
}

export function reviewKnownSafePaths(
  options: ToolDispatcherOptions,
  commands: string[][],
  cwd: string,
): {decision: PermissionDecision; targets: string[]; sensitivePath: boolean; explicitAskRule: boolean} {
  let ask: PermissionDecision | undefined;
  let sensitivePath = false;
  let explicitAskRule = false;
  let traversalBlocked = false;
  const targets: string[] = [];
  const directories = new Set([cwd]);
  const homeRoots = sensitiveHomeRoots();
  if (isSensitiveHomePath(cwd, homeRoots)) sensitivePath = true;
  const config = sandboxConfig(options);
  const hasReadRestrictions = !!config.denyRead?.length || (config.hasReadRestrictions ?? !!options.readPolicy);
  const protectTraversal = process.env.COSMEW_SANDBOX_HIDE_SECRETS !== undefined || hasReadRestrictions;
  const traversalAsk: PermissionDecision = {effect: 'ask', reason: 'known-safe-command-ask'};
  const checkPath = (
    directory: string,
    path: string,
    requireFile: boolean,
  ): {deny?: PermissionDecision; absolute: string} => {
    const raw = isAbsolute(path) ? path : directory + sep + path;
    const hasDotDot = path.split(sep).includes('..');
    const resolved = resolveCommandPath(raw, hasDotDot);
    const {absolute} = resolved;
    if (resolved.missingParentWithDotDot || resolved.unresolved) {
      ask ??= {effect: 'ask', reason: 'outside-command-path'};
    }
    if (resolved.unresolved) sensitivePath = true;
    const relative = options.workspace.relativeOf(absolute);
    const outside = outsideWorkingDirectories(options, absolute);
    const ruleTarget = outside || isAbsolute(relative) || relative.startsWith('../') ? absolute : relative;
    const decision = readDecision(options, ruleTarget, absolute);
    const stats = statPath(absolute);
    const dirPolicy =
      options.readPolicy && stats?.isDirectory() && ruleTarget !== '.' && ruleTarget !== '/'
        ? options.readPolicy(`${ruleTarget.replace(/\/+$/, '')}/`, `${absolute.replace(/\/+$/, '')}/`)
        : undefined;
    targets.push(absolute);
    if (decision.effect === 'deny') return {deny: decision, absolute};
    if (dirPolicy === 'deny') return {deny: {effect: 'deny', reason: 'project-read-rule'}, absolute};
    if (options.readPolicy?.(ruleTarget, absolute) === 'ask' || dirPolicy === 'ask') {
      explicitAskRule = true;
    }
    const sensitive = isSensitiveHomePath(absolute, homeRoots) || isSensitiveHomePath(resolve(raw), homeRoots);
    if (sensitive) sensitivePath = true;
    if (sensitive || outside) ask = {effect: 'ask', reason: 'outside-command-path'};
    else if (decision.effect === 'ask' || dirPolicy === 'ask')
      ask ??= {effect: 'ask', reason: 'known-safe-command-ask'};
    if (requireFile && !(stats?.isFile() ?? false)) {
      ask ??= traversalAsk;
      traversalBlocked = true;
    }
    return {absolute};
  };

  for (const command of commands) {
    const [name, ...args] = command;
    // Luôn hỏi với lệnh đọc nội dung đệ quy ngoài SAFE_GIT ngay cả ở cấu hình mặc định
    // (ADR 0081), để chúng không thể âm thầm quét qua `.git/config`, `.env` hay tệp khóa.
    if (name === 'grep' && isRecursiveGrep(args)) {
      ask ??= traversalAsk;
      traversalBlocked = true;
    }
    const rgFilesOnly = name === 'rg' && isRipgrepFilesOnly(args);
    const rgUnsafe = name === 'rg' && hasUnsafeRipgrepFlags(args);
    if (rgUnsafe) {
      ask ??= traversalAsk;
      traversalBlocked = true;
    }
    const checkRgFileOnly = name === 'rg' && (protectTraversal || !rgFilesOnly);
    const searchPaths = checkRgFileOnly ? ripgrepSearchPaths(args) : undefined;
    if (checkRgFileOnly && (searchPaths?.length === 0 || searchPaths?.includes(''))) {
      ask ??= traversalAsk;
      traversalBlocked = true;
    }
    if (protectTraversal && implicitlyTraverses(command)) {
      ask ??= traversalAsk;
      traversalBlocked = true;
    }
    const gitNoIndex = name === 'git' && isGitDiffNoIndex(args);

    const extracted = fileOperands(command);
    if (extracted.ambiguous) {
      ask ??= traversalAsk;
      traversalBlocked = true;
    }
    const cdTargets: string[] = [];
    for (const directory of directories) {
      for (const path of extracted.paths) {
        if (!path || path === '-') continue;
        const requireFile = (searchPaths?.includes(path) ?? false) || gitNoIndex;
        const checked = checkPath(directory, path, requireFile);
        if (checked.deny) {
          if (traversalBlocked && hasReadRestrictions) explicitAskRule = true;
          return {decision: checked.deny, targets, sensitivePath, explicitAskRule};
        }
        if (name === 'cd') cdTargets.push(checked.absolute);
      }
    }
    if (extracted.repoRelativePaths.length) {
      const repoRoot = options.workspace.root;
      if (!directories.has(repoRoot)) {
        for (const path of extracted.repoRelativePaths) {
          if (!path || path === '-') continue;
          const checked = checkPath(repoRoot, path, false);
          if (checked.deny) {
            if (traversalBlocked && hasReadRestrictions) explicitAskRule = true;
            return {decision: checked.deny, targets, sensitivePath, explicitAskRule};
          }
        }
      }
    }
    // Lệnh cd có điều kiện hoặc nối pipe có thể có hoặc không ảnh hưởng tới lệnh kế tiếp.
    for (const target of cdTargets) directories.add(target);
    if (directories.size > 16) {
      if (traversalBlocked && hasReadRestrictions) explicitAskRule = true;
      return {
        decision: {effect: 'ask', reason: 'outside-command-path'},
        targets,
        sensitivePath: true,
        explicitAskRule,
      };
    }
  }
  if (traversalBlocked && hasReadRestrictions) explicitAskRule = true;
  return {decision: ask ?? {effect: 'allow', reason: 'known-safe-command'}, targets, sensitivePath, explicitAskRule};
}

// Wrapper Git do host tạo. Dùng metadata chỉ đọc của repository thực và common dir cô lập
// để các thay đổi đồng thời trong config repository không thể cài bộ lọc thực thi.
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

/** Guard là metadata nội bộ của tiến trình và không thể đến từ model hay fixture runtime. */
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
