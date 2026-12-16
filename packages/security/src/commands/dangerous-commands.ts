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

// Cả hai dạng chạy Bun đều có thể phân giải toán hạng như một script trong package.
function bunHasUnambiguousFile(script: string, cwd: string, workspaceRoot: string): boolean {
  let directory = cwd;
  while (true) {
    const path = join(directory, 'package.json');
    if (lstatSync(path, {throwIfNoEntry: false})) {
      // Kiểm tra tệp thông thường mà không bị treo trên FIFO do repository kiểm soát.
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

const INTERACTIVE_OR_INSPECT_FLAG_RE = /^--(?:interactive|inspect[\w-]*)(?:=|$)|^-[^-]*i/;
const PYTHON_VERSIONED_RE = /^python3\.\d+$/;
const SCHEME_PREFIX_RE = /^[\w.+-]+:/;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const NICE_ADJUSTMENT_RE = /^[+-]?\d+$/;
const TIMEOUT_DURATION_RE = /^\d+(?:\.\d+)?[smhd]?$/;
const TIMEOUT_FLAG_OPTIONS = new Set(['--foreground', '--preserve-status']);
const TIMEOUT_VALUE_OPTIONS = new Set(['-k', '-s', '--kill-after', '--signal']);

function resolveScriptOperand(word: string, args: readonly string[]): string | null {
  if (!SCRIPT_INTERPRETERS.has(word) && !PYTHON_VERSIONED_RE.test(word)) return null;
  const run = (word === 'bun' || word === 'deno') && args[0] === 'run';
  if (word === 'deno' && !run) return null;
  const fileFlag = word === 'php' && (args[0] === '-f' || args[0] === '--file');
  const script = args[run || fileFlag || args[0] === '--' ? 1 : 0];
  if (!script || script.startsWith('-') || (!isAbsolute(script) && SCHEME_PREFIX_RE.test(script))) return null;
  if (word === 'node' && ['inspect', 'debug', 'repl'].includes(script)) return null;
  if (word === 'tsx' && script === 'watch') return null;
  if (word === 'bun' && !run && !/[./]/.test(script)) return null;
  return script;
}

function isStrictlyInside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

function isInsideAllowedRoots(
  target: string,
  workspaceRoot: string,
  additionalDirectories: readonly string[],
): boolean {
  if (isStrictlyInside(workspaceRoot, target)) return true;
  return additionalDirectories.some(directory => {
    try {
      return isStrictlyInside(realpathSync.native(directory), target);
    } catch {
      return false;
    }
  });
}

/** Đúng khi một lệnh chạy đơn giản xác định chương trình có thể nhận dữ liệu terminal đã duyệt. */
export function isProgramLaunch(
  commands: readonly string[][] | null,
  cwd: string,
  workspaceRoot: string,
  additionalDirectories: readonly string[] = [],
): boolean {
  if (commands?.length !== 1) return false;
  const [word, ...args] = commands[0]!;
  if (!word || args.some(arg => INTERACTIVE_OR_INSPECT_FLAG_RE.test(arg))) return false;
  try {
    const script = resolveScriptOperand(word, args);
    if (!script) return false;
    // Giữ nguyên đường duyệt symlink trước khi phân giải các thành phần `..` trong toán hạng.
    const target = realpathSync.native(isAbsolute(script) ? script : `${cwd}${sep}${script}`);
    if (!isInsideAllowedRoots(target, workspaceRoot, additionalDirectories)) return false;
    const file = statSync(target);
    if (!file.isFile() || file.nlink !== 1) return false;
    return word !== 'bun' || bunHasUnambiguousFile(script, cwd, workspaceRoot);
  } catch {
    return false;
  }
}

/** Theo `extract_bash_command` của Codex: đúng dạng `[bash|zsh|sh, -c|-lc, script]`. */
export function extractShellScript(argv: string[]): string | null {
  if (argv.length !== 3) return null;
  const [shell, flag, script] = argv as [string, string, string];
  if (flag !== '-c' && flag !== '-lc') return null;
  return ['bash', 'zsh', 'sh'].includes(commandBasename(shell)) ? script : null;
}

type WrapperUnwrapper = (argv: string[], name: string) => string[] | null;

function sliceAfter(argv: string[], offset: number): string[] | null {
  return offset < argv.length ? argv.slice(offset) : null;
}

function unwrapSudo(argv: string[]): string[] | null {
  let offset = 1;
  while (offset < argv.length) {
    const word = argv[offset]!;
    if (word === '--') return sliceAfter(argv, offset + 1);
    if (word === '-u' || word === '-g') {
      if (!argv[offset + 1]) return null;
      offset += 2;
      continue;
    }
    if (word.startsWith('-')) return null;
    break;
  }
  return sliceAfter(argv, offset);
}

function unwrapSimple(argv: string[], name: string): string[] | null {
  if (name === 'command' && (argv[1] === '-v' || argv[1] === '-V')) return [];
  const offset = argv[1] === '--' ? 2 : 1;
  if (argv[offset]?.startsWith('-')) return null;
  return sliceAfter(argv, offset);
}

function isEnvInlineOption(word: string): boolean {
  return (
    word === '-i' || word === '--ignore-environment' || word.startsWith('--unset=') || ENV_ASSIGNMENT_RE.test(word)
  );
}

function unwrapEnv(argv: string[]): string[] | null {
  let offset = 1;
  while (offset < argv.length) {
    const word = argv[offset]!;
    if (word === '--') return sliceAfter(argv, offset + 1);
    if (word === '-u') {
      if (!argv[offset + 1]) return null;
      offset += 2;
      continue;
    }
    if (isEnvInlineOption(word)) {
      offset++;
      continue;
    }
    if (word.startsWith('-')) return null;
    break;
  }
  return sliceAfter(argv, offset);
}

function unwrapNice(argv: string[]): string[] | null {
  let offset = 1;
  if (argv[offset] === '-n') {
    if (!NICE_ADJUSTMENT_RE.test(argv[offset + 1] ?? '')) return null;
    offset += 2;
  } else if (argv[offset]?.startsWith('-')) {
    return null;
  }
  return sliceAfter(argv, offset);
}

function unwrapTimeout(argv: string[]): string[] | null {
  let offset = 1;
  while (offset < argv.length) {
    const word = argv[offset]!;
    if (word === '--') {
      offset++;
      break;
    }
    if (TIMEOUT_FLAG_OPTIONS.has(word)) {
      offset++;
      continue;
    }
    if (TIMEOUT_VALUE_OPTIONS.has(word)) {
      if (!argv[offset + 1]) return null;
      offset += 2;
      continue;
    }
    if (word.startsWith('-')) return null;
    break;
  }
  if (!TIMEOUT_DURATION_RE.test(argv[offset] ?? '')) return null;
  return sliceAfter(argv, offset + 1);
}

const WRAPPER_UNWRAPPERS: Readonly<Record<string, WrapperUnwrapper>> = {
  sudo: unwrapSudo,
  nohup: unwrapSimple,
  exec: unwrapSimple,
  command: unwrapSimple,
  env: unwrapEnv,
  nice: unwrapNice,
  timeout: unwrapTimeout,
};

/** Một ngữ pháp wrapper trong allowlist dùng chung cho cả bước kiểm tra và rà soát mơ hồ. */
export function unwrapPlainWrapper(argv: string[]): string[] | null | undefined {
  const name = commandBasename(argv[0] ?? '');
  if (!Object.hasOwn(WRAPPER_UNWRAPPERS, name)) return undefined;
  return WRAPPER_UNWRAPPERS[name]!(argv, name);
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
  // Mọi lệnh literal bên trong script `bash -lc`, gồm cả luồng điều khiển và phép thay thế.
  const script = extractShellScript(argv);
  if (script !== null) {
    for (const command of parsers.literal(script) ?? []) {
      const match = dangerousCommandMatch(command, parsers, depth + 1);
      if (match) return match;
    }
  }
  return null;
}

/** Các thư mục hệ thống mà shell gọi bằng đường dẫn tuyệt đối phải phân giải vào để được bóc tách. */
export const TRUSTED_SHELL_DIRECTORIES = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'] as const;

/**
 * Điểm khác của Cosmew so với Codex (`shell_detect.rs:39` khớp tên gốc file nên `./bash` vẫn tính):
 * script `-c` chỉ được bóc tách cho rule dự án khi shell là tên trần `bash|zsh|sh` hoặc đường dẫn
 * tuyệt đối có đường dẫn thực là `bash|zsh|sh` trong thư mục hệ thống ngoài workspace. File `./bash`
 * cài trong repository giữ nguyên là một lệnh con mờ đục, nên `Bash(npm test:*)` không bao giờ khớp
 * `./bash -lc "npm test"`.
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
  // Symlink như /bin/sh → dash phân giải sang shell khác: chấp nhận mọi binary shell hệ thống.
  return (
    (TRUSTED_SHELL_DIRECTORIES as readonly string[]).includes(directory) &&
    ['bash', 'zsh', 'sh', 'dash'].includes(commandBasename(real))
  );
}
