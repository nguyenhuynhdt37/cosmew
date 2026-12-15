import {realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {FutrynError, GOAL_LIMITS, goalStartSpecSchema, parseDurationMs} from '@cosmew/contracts';
import {compileOutputJsonSchema} from '@cosmew/models';
import {PERMISSION_CLI_OPTIONS, resolvePermissionFlags} from '../bootstrap/permission-flags';
import {invalidSchemaError, loadJsonSchemaArg} from './schema';
import type {ExecOptions} from './types';

export type ParsedExecArgs = {help: true} | {help: false; options: ExecOptions};

const EXEC_PARSE_OPTIONS = {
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
} as const;

function parseMaxTurnsOption(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) throw new FutrynError('INVALID_INPUT');
  const maxTurns = Number(trimmed);
  if (!Number.isSafeInteger(maxTurns) || maxTurns < 1 || maxTurns > 200) throw new FutrynError('INVALID_INPUT');
  return maxTurns;
}

function parseMaxBudgetOption(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const maxBudgetUsd = Number(raw.trim());
  if (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0 || maxBudgetUsd > 1000) {
    throw new FutrynError('INVALID_INPUT');
  }
  return maxBudgetUsd;
}

function parseJsonSchemaOption(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const jsonSchema = loadJsonSchemaArg(raw);
  try {
    compileOutputJsonSchema(jsonSchema);
  } catch (cause) {
    throw invalidSchemaError(cause instanceof Error ? cause.message : String(cause));
  }
  return jsonSchema;
}

function parseMaxTimeOption(raw: string | undefined, hasGoal: boolean): number | undefined {
  if (raw === undefined) return undefined;
  const maxTimeMs = parseDurationMs(raw, {
    minIntervalMs: GOAL_LIMITS.minDurationMs,
    maxIntervalMs: GOAL_LIMITS.maxDurationMs,
  });
  if (!hasGoal || maxTimeMs === undefined) throw new FutrynError('INVALID_INPUT');
  return maxTimeMs;
}

function validateNonEmptyStrings(values: Array<string | undefined>): void {
  for (const value of values) {
    if (value !== undefined && !value.trim()) throw new FutrynError('INVALID_INPUT');
  }
}

export function parseExecArgs(args: string[]): ParsedExecArgs {
  const {values, positionals} = parseArgs({args, allowPositionals: true, strict: true, options: EXEC_PARSE_OPTIONS});
  if (values.help) return {help: true};

  if (values.goal === undefined) {
    if (positionals.length !== 1 || !positionals[0]?.trim()) throw new FutrynError('INVALID_INPUT');
  } else if (positionals.length || !goalStartSpecSchema.safeParse({objective: values.goal}).success) {
    throw new FutrynError('INVALID_INPUT');
  }
  if (values.resume && values.continue) throw new FutrynError('INVALID_INPUT');

  const workspace = values.cd === undefined ? undefined : realpathSync(resolve(values.cd));
  if (workspace && !statSync(workspace).isDirectory()) throw new FutrynError('INVALID_INPUT');

  validateNonEmptyStrings([
    values.cd,
    values.account,
    values.model,
    values.effort,
    values['fallback-model'],
    values['output-last-message'],
    values['system-prompt'],
    values['append-system-prompt'],
    values.resume,
  ]);
  const addDirs = values['add-dir']?.map(dir => dir.trim());
  if (addDirs?.some(dir => !dir)) throw new FutrynError('INVALID_INPUT');

  return {
    help: false,
    options: {
      prompt: positionals[0],
      goal: values.goal,
      maxTimeMs: parseMaxTimeOption(values['max-time'], values.goal !== undefined),
      workspace,
      permissions: resolvePermissionFlags(values),
      json: values.json ?? false,
      account: values.account,
      model: values.model,
      effort: values.effort,
      fast: values.fast,
      verifyAccount: values['verify-account'],
      fallbackModel: values['fallback-model'],
      outputLastMessage: values['output-last-message'],
      jsonSchema: parseJsonSchemaOption(values['json-schema']),
      maxTurns: parseMaxTurnsOption(values['max-turns']),
      maxBudgetUsd: parseMaxBudgetOption(values['max-budget-usd']),
      systemPrompt: values['system-prompt'],
      appendSystemPrompt: values['append-system-prompt'],
      addDirs,
      resume: values.resume,
      continueLatest: values.continue ?? false,
    },
  };
}
