import type {PermissionKind} from '@cosmew/contracts';
import {dangerousCommandMatch, extractShellScript, trustedShell, unwrapPlainWrapper} from './dangerous-commands';
import {
  MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH,
  commandBasename,
  type CommandClassification,
  type DangerousCommandMatch,
  type ShellParsers,
} from './types';

const SHELL_PROGRAMS = new Set(['bash', 'zsh', 'sh', 'dash', 'ksh', 'fish']);

/** Unknown wrapper/interpreter forms must not be mistaken for a checked plain command. */
function ambiguousCommand(
  argv: string[],
  parsers: ShellParsers,
  workspaceRoot: string | undefined,
  depth = 0,
): boolean {
  if (depth > MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH || !argv.length) return true;
  const name = commandBasename(argv[0]!);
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
