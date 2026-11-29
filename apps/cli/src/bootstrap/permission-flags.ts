import {parseArgs} from 'node:util';
import {FutrynError, permissionModeSchema, type PermissionMode} from '@cosmew/contracts';
import {splitRuleList} from '@cosmew/security';

/**
 * Claude Code launch flags shared by the interactive TUI/CLI entry points and `cosmew exec`
 * (`claude --permission-mode`, `--dangerously-skip-permissions`, `--allowedTools`, `--disallowedTools`;
 * ADR 0061). They apply to the launched session only and never touch a settings file.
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
  /** Rules from `--allowedTools`. */
  allow?: string[];
  /** Rules from `--disallowedTools`. */
  deny?: string[];
}

/** Validate and resolve parsed CLI permission flags (ADR 0061). */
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
    if (!parsed.success) throw new FutrynError('INVALID_INPUT');
    mode = parsed.data;
  }
  // The skip flag is the bypassPermissions mode; naming another mode as well is a contradiction.
  if (skip && mode !== undefined && mode !== 'bypassPermissions') throw new FutrynError('INVALID_INPUT');
  if (skip) mode = 'bypassPermissions';
  const list = (...inputs: unknown[]) =>
    inputs.flatMap(input =>
      Array.isArray(input) ? input.filter((item): item is string => typeof item === 'string') : [],
    );
  const allow = splitRuleList(list(values.allowedTools, values['allowed-tools']));
  const deny = splitRuleList(list(values.disallowedTools, values['disallowed-tools']));
  if (allow.invalid.length || deny.invalid.length) throw new FutrynError('INVALID_INPUT');
  return {
    ...(mode !== undefined ? {mode} : {}),
    ...(allow.rules.length ? {allow: allow.rules} : {}),
    ...(deny.rules.length ? {deny: deny.rules} : {}),
  };
}

/** Parse raw CLI arguments containing only shared launch permission flags. */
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
    throw new FutrynError('INVALID_INPUT');
  }
  return resolvePermissionFlags(values);
}

/**
 * CLI arguments that reproduce resolved launch permissions in a child process (the backend process of
 * ADR 0129). Built from the resolved flags, never from raw option keys, so no alias (`--disallowed-tools`)
 * can be dropped on the way and the child is never more permissive than the parent.
 */
export function permissionFlagsToCliArgs(flags: LaunchPermissionFlags): string[] {
  const args: string[] = [];
  if (flags.mode !== undefined) args.push('--permission-mode', flags.mode);
  for (const rule of flags.allow ?? []) args.push('--allowedTools', rule);
  for (const rule of flags.deny ?? []) args.push('--disallowedTools', rule);
  return args;
}
