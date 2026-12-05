import {parseArgs} from 'node:util';
import type {VerificationMode} from '@cosmew/contracts';

const VERIFICATION_MODES = new Set<VerificationMode>(['off', 'light', 'strict', 'adaptive']);
import {PERMISSION_CLI_OPTIONS, resolvePermissionFlags, permissionFlagsToCliArgs} from './bootstrap/permission-flags';
import type {BackendTuiOptions} from './interactive-entry';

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
    ['login', 'connect', 'model', 'config', 'permissions', 'resume', 'clear', 'switch'].includes(group ?? '') &&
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
