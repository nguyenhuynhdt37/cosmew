import {CosmewError, permissionModeSchema, type PermissionMode} from '@cosmew/contracts';
import {splitRuleList} from '@cosmew/security';
import {parseArgs} from 'node:util';

/**
 * Các cờ khởi chạy chuẩn Claude Code dùng chung cho điểm vào TUI/CLI tương tác và `cosmew exec`
 * (`claude --permission-mode`, `--dangerously-skip-permissions`, `--allowedTools`, `--disallowedTools`;
 * ADR 0061). Chúng chỉ áp dụng cho session vừa khởi chạy và không bao giờ đụng vào tệp settings.
 */
export const PERMISSION_CLI_OPTIONS = {
  'permission-mode': {type: 'string' as const},
  'dangerously-skip-permissions': {type: 'boolean' as const},
  allowedTools: {type: 'string' as const, multiple: true},
  'allowed-tools': {type: 'string' as const, multiple: true},
  disallowedTools: {type: 'string' as const, multiple: true},
  'disallowed-tools': {type: 'string' as const, multiple: true},
} as const;

export interface LaunchPermissionFlags {
  mode?: PermissionMode;
  /** Các rule từ `--allowedTools`. */
  allow?: string[];
  /** Các rule từ `--disallowedTools`. */
  deny?: string[];
}

/** Kiểm tra hợp lệ và phân giải các cờ quyền CLI đã parse (ADR 0061). */
export function resolvePermissionFlags(values: {
  'permission-mode'?: unknown;
  'dangerously-skip-permissions'?: unknown;
  allowedTools?: unknown;
  'allowed-tools'?: unknown;
  disallowedTools?: unknown;
  'disallowed-tools'?: unknown;
}): LaunchPermissionFlags {
  const skip = values['dangerously-skip-permissions'] === true;
  let mode: PermissionMode | undefined;
  if (values['permission-mode'] !== undefined) {
    const parsed = permissionModeSchema.safeParse(values['permission-mode']);
    if (!parsed.success) throw new CosmewError('INVALID_INPUT');
    mode = parsed.data;
  }
  // Cờ bỏ qua chính là chế độ bypassPermissions; chỉ định thêm chế độ khác sẽ gây mâu thuẫn.
  if (skip && mode !== undefined && mode !== 'bypassPermissions') throw new CosmewError('INVALID_INPUT');
  if (skip) mode = 'bypassPermissions';
  const list = (...inputs: unknown[]) =>
    inputs.flatMap(input =>
      Array.isArray(input) ? input.filter((item): item is string => typeof item === 'string') : [],
    );
  const allow = splitRuleList(list(values.allowedTools, values['allowed-tools']));
  const deny = splitRuleList(list(values.disallowedTools, values['disallowed-tools']));
  if (allow.invalid.length || deny.invalid.length) throw new CosmewError('INVALID_INPUT');
  return {
    ...(mode !== undefined ? {mode} : {}),
    ...(allow.rules.length ? {allow: allow.rules} : {}),
    ...(deny.rules.length ? {deny: deny.rules} : {}),
  };
}

/** Phân tích danh sách đối số CLI thô chỉ chứa các cờ quyền khởi chạy dùng chung. */
export function parsePermissionFlags(args: string[]): LaunchPermissionFlags {
  let values: Record<string, unknown>;
  try {
    ({values} = parseArgs({
      args,
      allowPositionals: false,
      strict: true,
      options: PERMISSION_CLI_OPTIONS,
    }));
  } catch {
    throw new CosmewError('INVALID_INPUT');
  }
  return resolvePermissionFlags(values);
}

/**
 * Các đối số CLI tái tạo quyền khởi chạy đã phân giải trong tiến trình con (tiến trình backend theo
 * ADR 0129). Được dựng từ các cờ đã phân giải chứ không từ khóa tùy chọn thô, để không alias nào
 * (`--disallowed-tools`) bị rơi rớt dọc đường và tiến trình con không bao giờ có quyền rộng hơn tiến trình cha.
 */
export function permissionFlagsToCliArgs(flags: LaunchPermissionFlags): string[] {
  const args: string[] = [];
  if (flags.mode !== undefined) args.push('--permission-mode', flags.mode);
  for (const rule of flags.allow ?? []) args.push('--allowedTools', rule);
  for (const rule of flags.deny ?? []) args.push('--disallowedTools', rule);
  return args;
}
