import {parseArgs} from 'node:util';
import type {DisplayMode} from '@cosmew/sdk';
import {PERMISSION_CLI_OPTIONS, permissionFlagsToCliArgs, resolvePermissionFlags} from '../bootstrap/permission-flags';
import type {BackendTuiOptions} from '../interactive-entry';
import type {CliOptions} from './main-options';

const DISPLAY_MODES = new Set<DisplayMode>(['fullscreen', 'inline']);

export function resolveDisplayModeFlag(
  values: {inline?: unknown; fullscreen?: unknown; view?: unknown},
  env: Record<string, string | undefined> = process.env,
): {mode?: DisplayMode; invalid?: boolean} {
  const inline = values.inline === true;
  const fullscreen = values.fullscreen === true;
  const rawView = typeof values.view === 'string' ? values.view.trim().toLowerCase() : undefined;
  if (inline && fullscreen) return {invalid: true};
  if (rawView !== undefined) {
    if (!DISPLAY_MODES.has(rawView as DisplayMode)) return {invalid: true};
    if ((inline && rawView !== 'inline') || (fullscreen && rawView !== 'fullscreen')) return {invalid: true};
    return {mode: rawView as DisplayMode};
  }
  if (inline) return {mode: 'inline'};
  if (fullscreen) return {mode: 'fullscreen'};
  const fromEnv = env.COSMEW_DISPLAY_MODE?.trim().toLowerCase();
  if (fromEnv) {
    if (!DISPLAY_MODES.has(fromEnv as DisplayMode)) return {invalid: true};
    return {mode: fromEnv as DisplayMode};
  }
  return {};
}

export type RoutedSubcommandName = 'mcp' | 'plugin' | 'hooks' | 'hook' | 'exec' | 'acp' | 'web' | 'update' | 'upgrade';

const ROUTED_SUBCOMMANDS = new Set<string>([
  'mcp',
  'plugin',
  'hooks',
  'hook',
  'exec',
  'acp',
  'web',
  'update',
  'upgrade',
]);

const SUBCOMMAND_STRING_OPTION_SET = new Set<string>(
  [
    'provider account alias name url protocol catalog auth method env model timeout-ms capability',
    'max-output-tokens max-estimated-cost-usd id models env-key auth-command auth-mode',
    'aws-region aws-profile gcp-project gcp-location credential-file azure-api-version azure-api-mode',
    'catalog-url idle-timeout-ms request-retries stream-retries header env-header auth-arg',
    'tab query speed motion cell-size veil enabled reduced-motion css view',
    'resume goal max-time effort fallback-model json-schema max-turns max-budget-usd',
    'system-prompt append-system-prompt add-dir permission-mode allowedTools allowed-tools',
    'disallowedTools disallowed-tools cd output-last-message',
    'channel command args package integrity lockfile bin cursor from hash ref branch subpath path',
    'category marketplace event matcher scope prompt mcp on-failure status-message tool input-json source port',
  ].flatMap(group => group.split(' ')),
);

const SUBCOMMAND_BOOLEAN_OPTIONS = new Set<string>(
  [
    'json help version continue tui inline fullscreen backend-process standalone dangerously-skip-permissions',
    'key-stdin offline all project generate stream-usage no-auth replay-reasoning azure-deployment-urls',
    'fast verify-account check force managed bearer-stdin clear yes from-stdin secret github live async',
    'include-workspace disabled',
  ].flatMap(group => group.split(' ')),
);

/**
 * Identify the first top-level subcommand even when leading flags (such as `--json`) precede it,
 * while never misinterpreting option values, unknown options' arguments, or anything after `--`.
 */
export function extractSubcommand(args: readonly string[]): {name: RoutedSubcommandName; args: string[]} | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') return undefined;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        if (!SUBCOMMAND_STRING_OPTION_SET.has(arg.slice(2, eq))) return undefined;
        continue;
      }
      const optionName = arg.slice(2);
      if (SUBCOMMAND_STRING_OPTION_SET.has(optionName)) {
        if (i + 1 >= args.length) return undefined;
        i++;
        continue;
      }
      if (SUBCOMMAND_BOOLEAN_OPTIONS.has(optionName)) continue;
      return undefined;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      if (arg === '-C' || arg === '-o' || arg === '-p') {
        if (i + 1 >= args.length) return undefined;
        i++;
        continue;
      }
      if ((arg.startsWith('-C') || arg.startsWith('-o') || arg.startsWith('-p')) && arg.length > 2) continue;
      if (/^-[hvVc]+$/.test(arg)) continue;
      return undefined;
    }
    if (!ROUTED_SUBCOMMANDS.has(arg)) return undefined;
    return {name: arg as RoutedSubcommandName, args: [...args.slice(0, i), ...args.slice(i + 1)]};
  }
  return undefined;
}

const INTERACTIVE_LAUNCH_OPTIONS = {
  ...PERMISSION_CLI_OPTIONS,
  account: {type: 'string'},
  model: {type: 'string'},
  resume: {type: 'string'},
  continue: {type: 'boolean', short: 'c'},
  tui: {type: 'boolean'},
  inline: {type: 'boolean'},
  fullscreen: {type: 'boolean'},
  view: {type: 'string'},
  'backend-process': {type: 'boolean'},
  standalone: {type: 'boolean'},
} as const;

const INTERACTIVE_COMMAND_GROUPS = new Set(['login', 'connect', 'model', 'config', 'permissions', 'resume', 'clear']);

/**
 * Lightweight interactive routing, before loading the administration/composition tree.
 * Unknown CLI options/groups fall through to the canonical CLI parser.
 */
export function interactiveLaunch(
  args: string[],
  interactive: boolean,
  env: Record<string, string | undefined> = process.env,
): {options: BackendTuiOptions; bypassWarning: boolean} | undefined {
  if (!interactive) return;
  let parsed;
  try {
    parsed = parseArgs({args, allowPositionals: true, strict: true, options: INTERACTIVE_LAUNCH_OPTIONS});
  } catch {
    return;
  }
  const values = parsed.values;
  const display = resolveDisplayModeFlag(values, env);
  if (display.invalid) return;
  if (
    env.COSMEW_BACKEND_PROCESS === '0' &&
    env.COSMEW_STANDALONE !== '1' &&
    values['backend-process'] !== true &&
    values.standalone !== true
  ) {
    return;
  }
  const [group, action] =
    values.resume && (!parsed.positionals.length || parsed.positionals[0] === 'tui')
      ? ['resume', values.resume]
      : parsed.positionals;
  const commandGroup =
    INTERACTIVE_COMMAND_GROUPS.has(group ?? '') &&
    !(group === 'model' && action === 'doctor') &&
    !(group === 'login' && action && /^https?:\/\//i.test(action.trim()));
  const explicitTui = group === 'tui' || values.tui === true;
  if (!commandGroup && !explicitTui && group) return;
  const permissions = resolvePermissionFlags(values);
  const initialCommand = explicitTui
    ? action
      ? `/${action}`
      : undefined
    : commandGroup && group
      ? `/${group}${action ? ' ' + action : ''}`
      : undefined;
  return {
    options: {
      ...(values.standalone ? {standalone: true} : {}),
      permissionArgs: permissionFlagsToCliArgs(permissions),
      account: values.account,
      model: values.model,
      ...(display.mode ? {displayMode: display.mode} : {}),
      continueLatest: values.continue === true && !values.resume,
      initialCommand,
    },
    bypassWarning: permissions.mode === 'bypassPermissions',
  };
}

/** Computes TUI vs non-TUI launch flags and positional slots for the full CLI entrypoint. */
export function resolveMainLaunchPlan(options: CliOptions, positionals: string[]) {
  const optStr = (key: string) => (typeof options[key] === 'string' ? (options[key] as string) : undefined);
  const [group, action, argument] =
    optStr('resume') && (positionals.length === 0 || positionals[0] === 'tui')
      ? ['resume', optStr('resume'), undefined]
      : positionals;
  const isTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const useBackendProcess =
    isTty &&
    (options.standalone === true ||
      options['backend-process'] === true ||
      process.env.COSMEW_STANDALONE === '1' ||
      process.env.COSMEW_BACKEND_PROCESS !== '0');
  const isLoginGateway = group === 'login' && Boolean(action && /^https?:\/\//i.test(action.trim()));
  const isTuiCommandGroup =
    INTERACTIVE_COMMAND_GROUPS.has(group ?? '') &&
    !(group === 'model' && action === 'doctor') &&
    !(group === 'login' && (Boolean(optStr('provider')) || isLoginGateway));
  const isBareTui = !group && (options.continue === true || isTty);
  const isExplicitTui = group === 'tui' || options.tui === true;
  return {
    group,
    action,
    argument,
    useBackendProcess,
    isLoginGateway,
    isTuiCommandGroup,
    isBareTui,
    isExplicitTui,
    isTuiLaunch: isTuiCommandGroup || isBareTui || isExplicitTui,
    groupCmd: group ? `/${group}${action ? ` ${action}` : ''}` : undefined,
    tuiCmd: action ? `/${action}` : undefined,
    baseTui: {
      account: optStr('account'),
      model: optStr('model'),
      continueLatest: options.continue === true && !optStr('resume'),
    },
  };
}
