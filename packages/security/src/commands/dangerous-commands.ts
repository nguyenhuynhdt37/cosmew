import {closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {dirname, isAbsolute, join, relative, sep} from 'node:path';
import {
  MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH,
  commandBasename,
  type DangerousCommandMatch,
  type ShellParsers,
} from './types';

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
  return ['bash', 'zsh', 'sh'].includes(commandBasename(shell)) ? script : null;
}

/** A single allowlisted wrapper grammar shared by inspection and ambiguity checks. */
export function unwrapPlainWrapper(argv: string[]): string[] | null | undefined {
  const name = commandBasename(argv[0] ?? '');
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
  const name = argv[0] === undefined ? '' : commandBasename(argv[0]);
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
    ['bash', 'zsh', 'sh', 'dash'].includes(commandBasename(real))
  );
}
