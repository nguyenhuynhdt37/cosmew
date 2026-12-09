import {closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {dirname, isAbsolute, join, relative, sep} from 'node:path';
import type {PermissionKind} from '@cosmew/contracts';

/**
 * Command classification for the approval policy (ADR 0040), ported from Codex at
 * openai/codex 090be4df0724cdef5758e6a0934ba557af8b6bbe (read 2026-11-17):
 * - `core/src/exec_policy.rs` `commands_for_exec_policy`: a script that parses as plain commands
 *   (`try_parse_word_only_commands_sequence`) is judged per sub-command; anything else is one
 *   opaque command;
 * - `shell-command/src/command_safety/is_dangerous_command.rs`: `rm` with force, through `sudo`,
 *   `env`, a `trap` action and the literal commands of a `bash|zsh|sh -c|-lc` script.
 *
 * The dangerous check is a best-effort display hint, as in Codex, NOT a security boundary: the
 * boundary is the sandbox (writes only in the working directory, `.git` read-only, Cosmew state and
 * credential directories denied, network only through the domain-filtering proxy).
 */

/** Codex `MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH`. */
export const MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH = 8;

/** Tree-sitter parsers supplied by `@cosmew/tools` (Codex `bash.rs`); null = cannot parse. */
export interface ShellParsers {
  /** `try_parse_word_only_commands_sequence`: allowlist; null when anything else appears. */
  plain(script: string): string[][] | null;
  /** `parse_shell_lc_literal_commands` on a script: literal words of every command node. */
  literal(script: string): string[][] | null;
}

export type DangerousCommandMatch = 'forced-rm' | 'other';

const basename = (word: string) => word.split('/').filter(Boolean).at(-1) ?? '';

const READ_ONLY_COMMANDS = new Set([
  'cat',
  'echo',
  'false',
  'head',
  'id',
  'nl',
  'paste',
  'pwd',
  'rev',
  'seq',
  'stat',
  'tr',
  'true',
  'uname',
  'which',
  'whoami',
]);
const GIT_READ_COMMANDS = new Set(['status', 'log', 'diff', 'show', 'branch']);
export const SAFE_GIT_GLOBAL_OPTIONS = ['--no-pager', '--no-optional-locks', '--literal-pathspecs'] as const;
// Allowlist options because Git accepts abbreviations for some long options and future flags may write.
const GIT_READ_OPTIONS = new Set([
  'short',
  'porcelain',
  'long',
  'branch',
  'show-stash',
  'ahead-behind',
  'no-ahead-behind',
  'untracked-files',
  'ignored',
  'oneline',
  'graph',
  'all',
  'decorate',
  'no-decorate',
  'first-parent',
  'reverse',
  'no-merges',
  'merges',
  'abbrev-commit',
  'no-abbrev-commit',
  'abbrev',
  'no-abbrev',
  'max-count',
  'skip',
  'format',
  'pretty',
  'since',
  'until',
  'author',
  'committer',
  'grep',
  'date',
  'stat',
  'shortstat',
  'numstat',
  'name-only',
  'name-status',
  'summary',
  'patch',
  'no-patch',
  'color',
  'no-color',
  'no-ext-diff',
  'no-textconv',
  'cached',
  'staged',
  'check',
  'exit-code',
  'quiet',
  'no-index',
  'ignore-space-at-eol',
  'ignore-space-change',
  'ignore-all-space',
  'ignore-blank-lines',
  'word-diff',
  'word-diff-regex',
  'diff-filter',
  'unified',
  'relative',
  'find-renames',
  'find-copies',
  'no-renames',
  'renames',
  'full-index',
  'binary',
]);
const GIT_BRANCH_OPTIONS = new Set([
  'list',
  'all',
  'remotes',
  'show-current',
  'verbose',
  'no-color',
  'color',
  'sort',
  'format',
  'ignore-case',
]);
const gitLongOption = (arg: string, allowed: ReadonlySet<string>) =>
  arg.startsWith('--') && allowed.has(arg.slice(2).split('=', 1)[0]!);

/** Conservative adaptation of Codex is_known_safe_command / is_safe_to_call_with_exec. */
export function isKnownSafeCommand([name, ...args]: readonly string[]): boolean {
  // Bare executable names select trusted PATH entries. Repository-relative executables never qualify.
  if (!name) return false;
  if (READ_ONLY_COMMANDS.has(name)) return true;
  switch (name) {
    // Recursive traversal through symlinks can escape all explicit path arguments.
    case 'grep':
      return !args.some(arg => /^--d(?!ir)|^-[^-]*[RDS]/.test(arg));
    case 'ls':
      return !args.some(arg => /^--d|^-[^-]*L/.test(arg));
    case 'tail':
      // Follow can reopen a different file long after the dispatcher checked the operand.
      return !args.some(arg => /^--f|^-[^-]*[fF]/.test(arg));
    case 'wc':
      return !args.some(arg => arg.startsWith('--f')); // GNU --files0-from reads implicit paths.
    case 'cd':
      return args.length === 1 && !!args[0] && !args[0].startsWith('-');
    case 'find':
      // find treats predicates as options even after its optional '--'.
      return !args.some(arg =>
        /^-(?:[EHLPXdsx]*L|(?:exec|execdir|ok|okdir|delete|fls|fprint.*|fprintf|files0-from|follow)$)/.test(arg),
      );
    case 'rg':
      return !args.some(arg => /^--(?:pre|hostname-bin|search-zip|follow)(?:=|$)|^-[^-]*[zL]/.test(arg));
    case 'sed':
      return (
        args[0] === '-n' &&
        /^\d+(?:,\d+)?p$/.test(args[1] ?? '') &&
        (args[2] === '--' || args.slice(2).every(arg => !arg.startsWith('-') || arg === '-'))
      );
    case 'base64':
      // An option that takes a value can consume an apparent `--` terminator.
      return !args.some(arg => /^--(?:o|ou|out|outp|outpu|output)(?:=|$)|^-[^-]*o/.test(arg));
    case 'uniq': {
      const first = args.findIndex(arg => arg === '-' || arg === '--' || !arg.startsWith('-'));
      return first === -1 || args.length - first <= (args[first] === '--' ? 2 : 1);
    }
    case 'git': {
      const options = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
      const start = options.findIndex(arg => !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg));
      if (start === -1) return false;
      const subcommand = options[start];
      if (!subcommand || !GIT_READ_COMMANDS.has(subcommand)) return false;
      const flags = args.slice(start + 1);
      if (subcommand === 'branch') {
        const list = options.slice(start + 1).includes('--list');
        return flags.every((arg, index) =>
          arg === '--' || !arg.startsWith('-')
            ? list
            : arg === '--sort' || arg === '--format'
              ? !!flags[index + 1] && !flags[index + 1]!.startsWith('-')
              : gitLongOption(arg, GIT_BRANCH_OPTIONS) || /^-[arv]+$/.test(arg),
        );
      }
      return flags.every(
        arg =>
          !arg.startsWith('-') ||
          arg === '-' ||
          arg === '--' ||
          gitLongOption(arg, GIT_READ_OPTIONS) ||
          /^-(?:[0-9]+|[sbzpvw]+|[nU][0-9]*|u(?:no|normal|all)?)$/.test(arg),
      );
    }
    default:
      return false;
  }
}

const SCRIPT_INTERPRETERS = new Set([
  'node',
  'bun',
  'deno',
  'python',
  'python3',
  'ruby',
  'perl',
  'php',
  'Rscript',
  'tsx',
  'ts-node',
]);

// Both Bun launch forms can resolve the operand as a package script.
function bunHasUnambiguousFile(script: string, cwd: string, workspaceRoot: string): boolean {
  let directory = cwd;
  while (true) {
    const path = join(directory, 'package.json');
    if (lstatSync(path, {throwIfNoEntry: false})) {
      // Inspect a regular file without blocking on a repository-controlled FIFO.
      const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        if (!fstatSync(fd).isFile()) return false;
        const manifest = JSON.parse(readFileSync(fd, 'utf8')) as {scripts?: unknown} | null;
        const scripts = manifest?.scripts;
        if (typeof scripts === 'object' && scripts !== null && Object.hasOwn(scripts, script)) return false;
      } finally {
        closeSync(fd);
      }
    }
    const parent = dirname(directory);
    if (directory === workspaceRoot || directory === parent) return true;
    directory = parent;
  }
}

/** True when a single plain launch identifies a program that can receive approved terminal input. */
export function isProgramLaunch(
  commands: readonly string[][] | null,
  cwd: string,
  workspaceRoot: string,
  additionalDirectories: readonly string[] = [],
): boolean {
  if (commands?.length !== 1) return false;
  const [word, ...args] = commands[0]!;
  if (!word || args.some(arg => /^--(?:interactive|inspect[\w-]*)(?:=|$)|^-[^-]*i/.test(arg))) return false;
  try {
    if (!SCRIPT_INTERPRETERS.has(word) && !/^python3\.\d+$/.test(word)) return false;
    const run = (word === 'bun' || word === 'deno') && args[0] === 'run';
    if (word === 'deno' && !run) return false;
    const fileFlag = word === 'php' && (args[0] === '-f' || args[0] === '--file');
    const script = args[run || fileFlag || args[0] === '--' ? 1 : 0];
    if (!script || script.startsWith('-') || (!isAbsolute(script) && /^[\w.+-]+:/.test(script))) return false;
    if (word === 'node' && ['inspect', 'debug', 'repl'].includes(script)) return false;
    if (word === 'tsx' && script === 'watch') return false;
    if (word === 'bun' && !run && !/[./]/.test(script)) return false;
    // Preserve symlink traversal before resolving any `..` components in the operand.
    const target = realpathSync.native(isAbsolute(script) ? script : `${cwd}${sep}${script}`);
    const inside = (root: string) => {
      const path = relative(root, target);
      return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
    };
    if (
      !inside(workspaceRoot) &&
      !additionalDirectories.some(directory => {
        try {
          return inside(realpathSync.native(directory));
        } catch {
          return false;
        }
      })
    ) {
      return false;
    }
    const file = statSync(target);
    if (!file.isFile() || file.nlink !== 1) return false;
    return word !== 'bun' || bunHasUnambiguousFile(script, cwd, workspaceRoot);
  } catch {
    return false;
  }
}

/** Codex `extract_bash_command`: exactly `[bash|zsh|sh, -c|-lc, script]`. */
export function extractShellScript(argv: string[]): string | null {
  if (argv.length !== 3) return null;
  const [shell, flag, script] = argv as [string, string, string];
  if (flag !== '-c' && flag !== '-lc') return null;
  return ['bash', 'zsh', 'sh'].includes(basename(shell)) ? script : null;
}

/** Codex `rm_args_include_force_option`. */
function rmForces(args: string[]): boolean {
  for (const arg of args) {
    if (arg === '--') return false;
    if (arg === '--force') return true;
    if (arg.startsWith('-') && !arg.startsWith('--') && arg.slice(1).includes('f')) return true;
  }
  return false;
}

/** Codex `dangerous_command_match_with_depth` (POSIX). */
export function dangerousCommandMatch(argv: string[], parsers: ShellParsers, depth = 0): DangerousCommandMatch | null {
  if (depth > MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH) return 'other';
  const name = argv[0] === undefined ? '' : basename(argv[0]);
  if (name === 'rm' && rmForces(argv.slice(1))) return 'forced-rm';
  const wrapped = unwrapPlainWrapper(argv);
  if (wrapped === null) return 'other';
  if (wrapped !== undefined) return wrapped.length ? dangerousCommandMatch(wrapped, parsers, depth + 1) : null;
  if (name === 'trap') {
    const action = argv[1] === '--' ? argv[2] : argv[1];
    if (action === undefined || action.startsWith('-')) return null;
    return dangerousCommandMatch(['sh', '-c', action], parsers, depth + 1);
  }
  // Any literal command inside a `bash -lc` script, including control flow and substitutions.
  const script = extractShellScript(argv);
  if (script !== null) {
    for (const command of parsers.literal(script) ?? []) {
      const match = dangerousCommandMatch(command, parsers, depth + 1);
      if (match) return match;
    }
  }
  return null;
}

/** System directories a shell named by absolute path must resolve into to be unwrapped. */
export const TRUSTED_SHELL_DIRECTORIES = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'] as const;

/**
 * Cosmew deviation from Codex (`shell_detect.rs:39` matches the file stem, so `./bash` counts): a
 * `-c` script is unwrapped for project rules only when the shell is the bare name `bash|zsh|sh`
 * or an absolute path whose real path is a `bash|zsh|sh` in a system directory outside the
 * workspace. A repository-planted `./bash` stays one opaque sub-command, so `Bash(npm test:*)`
 * never covers `./bash -lc "npm test"`.
 */
export function trustedShell(word: string, workspaceRoot?: string): boolean {
  if (['bash', 'zsh', 'sh'].includes(word)) return true;
  if (!word.startsWith('/')) return false;
  let real: string;
  try {
    real = realpathSync.native(word);
  } catch {
    return false;
  }
  if (workspaceRoot && (real === workspaceRoot || real.startsWith(workspaceRoot.replace(/\/+$/, '') + '/')))
    return false;
  const directory = real.slice(0, real.lastIndexOf('/'));
  // Symlinks such as /bin/sh → dash resolve to another shell: accept any system shell binary.
  return (
    (TRUSTED_SHELL_DIRECTORIES as readonly string[]).includes(directory) &&
    ['bash', 'zsh', 'sh', 'dash'].includes(basename(real))
  );
}

export interface CommandClassification {
  /**
   * The parsed sub-commands (Codex `commands_for_exec_policy`), or null when the script is
   * unparsed: then it is one opaque command that no allow rule can match.
   */
  commands: string[][] | null;
  dangerous: DangerousCommandMatch | null;
  /** The parser could not load: nothing was checked (fail closed). */
  parserUnavailable?: boolean;
}

/** A single allowlisted wrapper grammar shared by inspection and ambiguity checks. */
function unwrapPlainWrapper(argv: string[]): string[] | null | undefined {
  const name = basename(argv[0] ?? '');
  let offset: number | undefined;
  if (name === 'sudo') {
    offset = 1;
    while (offset < argv.length) {
      const word = argv[offset]!;
      if (word === '--') {
        offset++;
        break;
      }
      if (word === '-u' || word === '-g') {
        if (!argv[offset + 1]) return null;
        offset += 2;
        continue;
      }
      if (word.startsWith('-')) return null;
      break;
    }
  } else if (name === 'nohup' || name === 'exec' || name === 'command') {
    if (name === 'command' && (argv[1] === '-v' || argv[1] === '-V')) return [];
    offset = argv[1] === '--' ? 2 : 1;
    if (argv[offset]?.startsWith('-')) return null;
  } else if (name === 'env') {
    offset = 1;
    while (offset < argv.length) {
      const word = argv[offset]!;
      if (word === '--') {
        offset++;
        break;
      }
      if (word === '-u') {
        if (!argv[offset + 1]) return null;
        offset += 2;
        continue;
      }
      if (
        word === '-i' ||
        word === '--ignore-environment' ||
        word.startsWith('--unset=') ||
        /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)
      ) {
        offset++;
        continue;
      }
      if (word.startsWith('-')) return null;
      break;
    }
  } else if (name === 'nice') {
    offset = 1;
    if (argv[offset] === '-n') {
      if (!/^[+-]?\d+$/.test(argv[offset + 1] ?? '')) return null;
      offset += 2;
    } else if (argv[offset]?.startsWith('-')) return null;
  } else if (name === 'timeout') {
    offset = 1;
    while (offset < argv.length) {
      const word = argv[offset]!;
      if (word === '--') {
        offset++;
        break;
      }
      if (word === '--foreground' || word === '--preserve-status') {
        offset++;
        continue;
      }
      if (word === '-k' || word === '-s' || word === '--kill-after' || word === '--signal') {
        if (!argv[offset + 1]) return null;
        offset += 2;
        continue;
      }
      if (word.startsWith('-')) return null;
      break;
    }
    if (!/^\d+(?:\.\d+)?[smhd]?$/.test(argv[offset] ?? '')) return null;
    offset++;
  }
  return offset === undefined ? undefined : offset < argv.length ? argv.slice(offset) : null;
}

const SHELL_PROGRAMS = new Set(['bash', 'zsh', 'sh', 'dash', 'ksh', 'fish']);
/** Unknown wrapper/interpreter forms must not be mistaken for a checked plain command. */
function ambiguousCommand(
  argv: string[],
  parsers: ShellParsers,
  workspaceRoot: string | undefined,
  depth = 0,
): boolean {
  if (depth > MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH || !argv.length) return true;
  const name = basename(argv[0]!);
  if (SHELL_PROGRAMS.has(name)) {
    if (!trustedShell(argv[0]!, workspaceRoot)) return true;
    const script = extractShellScript(argv);
    if (script === null) return true;
    const nested = parsers.plain(script);
    return !nested || nested.some(command => ambiguousCommand(command, parsers, workspaceRoot, depth + 1));
  }
  if (['eval', 'source', '.', 'xargs'].includes(name)) return true;
  if (name === 'trap') {
    const action = argv[1] === '--' ? argv[2] : argv[1];
    if (action === undefined || action.startsWith('-')) return true;
    const parsed = parsers.plain(action);
    return !parsed || parsed.some(command => ambiguousCommand(command, parsers, workspaceRoot, depth + 1));
  }
  const wrapped = unwrapPlainWrapper(argv);
  return (
    wrapped === null ||
    (wrapped !== undefined && wrapped.length > 0 && ambiguousCommand(wrapped, parsers, workspaceRoot, depth + 1))
  );
}

/**
 * Classify the script `exec_command` runs as `<shell> -c <script>`. A plain script is split into
 * sub-commands; a single `bash|zsh|sh -c|-lc <script>` sub-command is unwrapped the same way, as
 * Codex parses `bash -lc` invocations. Every sub-command (or the opaque `<shell> -c <script>`) goes
 * through the dangerous heuristic.
 */
export function classifyCommand(
  script: string,
  shell: string,
  parsers: ShellParsers,
  ready = true,
  workspaceRoot?: string,
): CommandClassification {
  if (!ready) return {commands: null, dangerous: null, parserUnavailable: true};
  let commands = parsers.plain(script);
  if (commands && commands.length === 1 && trustedShell(commands[0]![0] ?? '', workspaceRoot)) {
    const inner = extractShellScript(commands[0]!);
    // Codex parses `bash -lc <script>` only when the script is plain; otherwise it stays opaque.
    if (inner !== null) commands = parsers.plain(inner);
  }
  if (commands && (!commands.length || commands.some(command => ambiguousCommand(command, parsers, workspaceRoot))))
    commands = null;
  const judged = commands ?? [[shell, '-c', script]];
  let dangerous: DangerousCommandMatch | null = null;
  for (const command of judged) dangerous ??= dangerousCommandMatch(command, parsers);
  if (commands === null && !dangerous) dangerous = 'other';
  return {commands, dangerous};
}

/** A sub-command as text for project rules (`Bash(npm test:*)`); quoted when needed. */
export function commandText(argv: string[]): string {
  return argv.map(word => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)).join(' ');
}

/** Permission kind for a policy reason, so every tool shares one mode table (ADR 0061). */
export const APPROVAL_KIND_FOR_REASON: Record<string, PermissionKind> = {
  'secret-file': 'secret',
  'workspace-patch': 'edit',
  'secret-file-write': 'edit',
  'outside-writable-roots': 'edit',
  'sandboxed-command': 'sandboxed-command',
  'process-execute': 'command',
  'unsandboxed-session': 'command',
  'excluded-command': 'command',
  'unsandboxed-escalation': 'escalation',
  'stdin-sandboxed': 'sandboxed-command',
  'stdin-process': 'command',
  'stdin-unsandboxed': 'command',
};
