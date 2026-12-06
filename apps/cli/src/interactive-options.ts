import {parseArgs} from 'node:util';
import type {VerificationMode} from '@cosmew/contracts';

const VERIFICATION_MODES = new Set<VerificationMode>(['off', 'light', 'strict', 'adaptive']);
import {PERMISSION_CLI_OPTIONS, resolvePermissionFlags, permissionFlagsToCliArgs} from './bootstrap/permission-flags';
import type {BackendTuiOptions} from './interactive-entry';

export type RoutedSubcommandName = 'mcp' | 'plugin' | 'exec' | 'acp' | 'update' | 'upgrade';

const ROUTED_SUBCOMMANDS = new Set<string>(['mcp', 'plugin', 'exec', 'acp', 'update', 'upgrade']);

const SUBCOMMAND_STRING_OPTIONS = [
  'provider',
  'account',
  'alias',
  'name',
  'url',
  'protocol',
  'catalog',
  'auth',
  'method',
  'env',
  'model',
  'verify',
  'timeout-ms',
  'capability',
  'max-output-tokens',
  'max-estimated-cost-usd',
  'tab',
  'query',
  'speed',
  'motion',
  'cell-size',
  'veil',
  'enabled',
  'reduced-motion',
  'css',
  'id',
  'models',
  'env-key',
  'auth-command',
  'auth-mode',
  'aws-region',
  'aws-profile',
  'gcp-project',
  'gcp-location',
  'credential-file',
  'azure-api-version',
  'azure-api-mode',
  'catalog-url',
  'idle-timeout-ms',
  'request-retries',
  'stream-retries',
  'header',
  'env-header',
  'auth-arg',
  'resume',
  'goal',
  'max-time',
  'verify-qa',
  'verify-qa-model',
  'effort',
  'fallback-model',
  'json-schema',
  'max-turns',
  'max-budget-usd',
  'system-prompt',
  'append-system-prompt',
  'add-dir',
  'channel',
  'command',
  'args',
  'package',
  'integrity',
  'lockfile',
  'bin',
  'cursor',
  'from',
  'hash',
  'ref',
  'branch',
  'subpath',
  'path',
] as const;

const SUBCOMMAND_BOOLEAN_OPTIONS = new Set([
  'json',
  'help',
  'version',
  'continue',
  'tui',
  'backend-process',
  'standalone',
  'dangerously-skip-permissions',
  'key-stdin',
  'offline',
  'all',
  'project',
  'generate',
  'stream-usage',
  'no-auth',
  'replay-reasoning',
  'azure-deployment-urls',
  'fast',
  'verify-account',
  'check',
  'force',
  'managed',
  'bearer-stdin',
  'clear',
  'yes',
  'from-stdin',
  'secret',
]);

const SUBCOMMAND_STRING_OPTION_SET = new Set<string>([
  ...SUBCOMMAND_STRING_OPTIONS,
  'permission-mode',
  'allowedTools',
  'allowed-tools',
  'disallowedTools',
  'disallowed-tools',
  'cd',
  'output-last-message',
]);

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
        const optionName = arg.slice(2, eq);
        if (!SUBCOMMAND_STRING_OPTION_SET.has(optionName)) return undefined;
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
      if (arg === '-C' || arg === '-o') {
        if (i + 1 >= args.length) return undefined;
        i++;
        continue;
      }
      if ((arg.startsWith('-C') || arg.startsWith('-o')) && arg.length > 2) continue;
      if (/^-[hvVc]+$/.test(arg)) continue;
      return undefined;
    }
    if (!ROUTED_SUBCOMMANDS.has(arg)) return undefined;
    return {
      name: arg as RoutedSubcommandName,
      args: [...args.slice(0, i), ...args.slice(i + 1)],
    };
  }
  return undefined;
}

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
    parsed = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        ...PERMISSION_CLI_OPTIONS,
        account: {type: 'string'},
        model: {type: 'string'},
        verify: {type: 'string'},
        resume: {type: 'string'},
        continue: {type: 'boolean', short: 'c'},
        tui: {type: 'boolean'},
        'backend-process': {type: 'boolean'},
        standalone: {type: 'boolean'},
      },
    });
  } catch {
    return;
  }
  const values = parsed.values;
  if (
    env.COSMEW_BACKEND_PROCESS === '0' &&
    env.COSMEW_STANDALONE !== '1' &&
    values['backend-process'] !== true &&
    values.standalone !== true
  )
    return;
  let verify: VerificationMode | undefined;
  if (values.verify !== undefined) {
    if (!VERIFICATION_MODES.has(values.verify as VerificationMode)) return;
    verify = values.verify as VerificationMode;
  }
  const [group, action] =
    values.resume && (!parsed.positionals.length || parsed.positionals[0] === 'tui')
      ? ['resume', values.resume]
      : parsed.positionals;
  const commandGroup =
    ['login', 'connect', 'model', 'config', 'permissions', 'resume', 'clear'].includes(group ?? '') &&
    !(group === 'model' && action === 'doctor') &&
    !(group === 'login' && action && /^https?:\/\//i.test(action.trim()));
  const explicitTui = group === 'tui' || values.tui === true;
  if (!commandGroup && !explicitTui && group) return;
  const permissions = resolvePermissionFlags(values);
  return {
    options: {
      ...(values.standalone ? {standalone: true} : {}),
      permissionArgs: permissionFlagsToCliArgs(permissions),
      account: values.account,
      model: values.model,
      ...(verify === undefined ? {} : {verify}),
      continueLatest: values.continue === true && !values.resume,
      initialCommand: explicitTui
        ? action
          ? `/${action}`
          : undefined
        : commandGroup && group
          ? `/${group}${action ? ' ' + action : ''}`
          : undefined,
    },
    bypassWarning: permissions.mode === 'bypassPermissions',
  };
}
