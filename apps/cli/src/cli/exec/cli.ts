import {realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {FutrynError, GOAL_LIMITS, goalStartSpecSchema, parseDurationMs} from '@cosmew/contracts';
import {compileOutputJsonSchema} from '@cosmew/models';
import {terminalText} from '@cosmew/security';
import {withApplication} from '../../app/app-lifecycle';
import {PERMISSION_CLI_OPTIONS, resolvePermissionFlags} from '../../bootstrap/permission-flags';
import {ExecTimings} from '../../shared/exec-timings';
import {installStdoutEpipeGuard, isBrokenPipeError} from '../../shared/startup-error';
import {readBoundedStdin} from './format';
import {runExec} from './main';
import {invalidSchemaError, loadJsonSchemaArg} from './schema';
import {EXEC_HELP, type ExecOptions} from './types';

export async function execCli(args: string[]): Promise<number> {
  let options: ExecOptions;
  try {
    const {values, positionals} = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        cd: {type: 'string', short: 'C'},
        ...PERMISSION_CLI_OPTIONS,
        json: {type: 'boolean'},
        goal: {type: 'string'},
        'max-time': {type: 'string'},
        'verify-account': {type: 'boolean'},
        'output-last-message': {type: 'string', short: 'o'},
        account: {type: 'string'},
        model: {type: 'string'},
        effort: {type: 'string'},
        fast: {type: 'boolean'},
        'fallback-model': {type: 'string'},
        'json-schema': {type: 'string'},
        'max-turns': {type: 'string'},
        'max-budget-usd': {type: 'string'},
        'system-prompt': {type: 'string'},
        'append-system-prompt': {type: 'string'},
        'add-dir': {type: 'string', multiple: true},
        resume: {type: 'string'},
        continue: {type: 'boolean'},
        help: {type: 'boolean', short: 'h'},
      },
    });
    if (values.help) {
      process.stdout.write(EXEC_HELP);
      return 0;
    }
    if (values.goal === undefined) {
      if (positionals.length !== 1 || !positionals[0]?.trim()) throw new FutrynError('INVALID_INPUT');
    } else if (positionals.length || !goalStartSpecSchema.safeParse({objective: values.goal}).success) {
      throw new FutrynError('INVALID_INPUT');
    }
    let maxTimeMs: number | undefined;
    if (values['max-time'] !== undefined) {
      maxTimeMs = parseDurationMs(values['max-time'], {
        minIntervalMs: GOAL_LIMITS.minDurationMs,
        maxIntervalMs: GOAL_LIMITS.maxDurationMs,
      });
      if (values.goal === undefined || maxTimeMs === undefined) throw new FutrynError('INVALID_INPUT');
    }
    if (values.resume && values.continue) throw new FutrynError('INVALID_INPUT');
    const permissionFlags = resolvePermissionFlags(values);
    const workspace = values.cd === undefined ? undefined : realpathSync(resolve(values.cd));
    if (workspace && !statSync(workspace).isDirectory()) throw new FutrynError('INVALID_INPUT');
    for (const value of [
      values.cd,
      values.account,
      values.model,
      values.effort,
      values['fallback-model'],
      values['output-last-message'],
      values['system-prompt'],
      values['append-system-prompt'],
      values.resume,
    ])
      if (value !== undefined && !value.trim()) throw new FutrynError('INVALID_INPUT');
    const addDirs = values['add-dir']?.map(dir => dir.trim());
    if (addDirs?.some(dir => !dir)) throw new FutrynError('INVALID_INPUT');
    let maxTurns: number | undefined;
    if (values['max-turns'] !== undefined) {
      if (!/^\d+$/.test(values['max-turns'].trim())) throw new FutrynError('INVALID_INPUT');
      maxTurns = Number(values['max-turns'].trim());
      if (!Number.isSafeInteger(maxTurns) || maxTurns < 1 || maxTurns > 200) throw new FutrynError('INVALID_INPUT');
    }
    let maxBudgetUsd: number | undefined;
    if (values['max-budget-usd'] !== undefined) {
      maxBudgetUsd = Number(values['max-budget-usd'].trim());
      if (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0 || maxBudgetUsd > 1000)
        throw new FutrynError('INVALID_INPUT');
    }
    let jsonSchema: string | undefined;
    if (values['json-schema'] !== undefined) {
      jsonSchema = loadJsonSchemaArg(values['json-schema']);
      try {
        compileOutputJsonSchema(jsonSchema);
      } catch (cause) {
        throw invalidSchemaError(cause instanceof Error ? cause.message : String(cause));
      }
    }
    options = {
      prompt: positionals[0],
      goal: values.goal,
      maxTimeMs,
      workspace,
      permissions: permissionFlags,
      json: values.json ?? false,
      account: values.account,
      model: values.model,
      effort: values.effort,
      fast: values.fast,
      verifyAccount: values['verify-account'],
      fallbackModel: values['fallback-model'],
      outputLastMessage: values['output-last-message'],
      jsonSchema,
      maxTurns,
      maxBudgetUsd,
      systemPrompt: values['system-prompt'],
      appendSystemPrompt: values['append-system-prompt'],
      addDirs,
      resume: values.resume,
      continueLatest: values.continue ?? false,
    };
  } catch (error) {
    const detail = error instanceof Error && error.message.trim() ? terminalText(error.message.trim()) : undefined;
    if (detail) process.stderr.write(`Error: ${detail}\n`);
    process.stderr.write(EXEC_HELP);
    return 64;
  }
  const timings = options.json && process.env.COSMEW_EXEC_TIMINGS === '1' ? new ExecTimings() : undefined;
  timings?.mark('cliParsedMs');
  // Never block on interactive [y/N] prompts in machine-readable --json mode or when stderr is redirected/piped.
  const interactive = !!process.stdin.isTTY && !!process.stderr.isTTY && !options.json && options.prompt !== '-';
  const controller = new AbortController();
  const epipe = installStdoutEpipeGuard(controller);
  try {
    return await withApplication<number>(
      {
        controller,
        services: {permissions: options.permissions ?? {}, execTimings: timings},
        destroyStdinOnInterrupt: options.prompt === '-',
        beforeStartup: async signal => {
          if (options.prompt === '-') {
            options.prompt = await readBoundedStdin(process.stdin, signal);
            if (!options.prompt.trim()) return {done: true, result: 64};
          }
          timings?.mark('startupStartedMs');
          return undefined;
        },
        onAfterStartup: () => {
          timings?.mark('applicationReadyMs');
        },
        onShutdownStart: () => {
          timings?.finishTurn();
        },
        onAfterShutdown: closedApp => {
          if (closedApp) timings?.mark('shutdownFinishedMs');
        },
      },
      async (app, signal) => runExec(app, options, signal, interactive, timings),
    ).then(code => (epipe.broken ? 0 : code));
  } catch (error) {
    if (epipe.broken || isBrokenPipeError(error)) return 0;
    const safe = controller.signal.aborted
      ? new FutrynError('CANCELLED')
      : error instanceof FutrynError
        ? error
        : new FutrynError('STORAGE');
    process.stderr.write(JSON.stringify(safe) + '\n');
    return safe.code === 'INVALID_INPUT' ? 64 : 1;
  } finally {
    if (timings && !epipe.broken) process.stdout.write(JSON.stringify(timings.record()) + '\n');
    epipe.dispose();
  }
}
