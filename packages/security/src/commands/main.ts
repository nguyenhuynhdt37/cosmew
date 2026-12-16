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

/** Không được nhầm lẫn dạng wrapper/trình thông dịch lạ với lệnh đơn giản đã kiểm tra. */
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
 * Phân loại script mà `exec_command` chạy dưới dạng `<shell> -c <script>`. Script đơn giản được
 * tách thành lệnh con; lệnh con đơn `bash|zsh|sh -c|-lc <script>` cũng được bóc tách tương tự cách
 * Codex phân tích `bash -lc`. Mọi lệnh con (hoặc `<shell> -c <script>` mờ đục) đều qua bộ đánh giá
 * nguy hiểm.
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
    // Codex chỉ phân tích `bash -lc <script>` khi script đơn giản; nếu không nó giữ nguyên dạng mờ đục.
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

/** Biểu diễn văn bản lệnh con cho rule dự án (`Bash(npm test:*)`); bọc ngoặc kép khi cần. */
export function commandText(argv: string[]): string {
  return argv.map(word => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)).join(' ');
}

/** Loại quyền tương ứng với lý do policy, để mọi tool dùng chung một bảng chế độ (ADR 0061). */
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
