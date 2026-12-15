import {FutrynError, GOAL_LIMITS, goalStartSpecSchema} from '@cosmew/contracts';
import {compileOutputJsonSchema, type CompiledOutputSchema} from '@cosmew/models';
import {applyExecSelection} from './fallback';
import type {ExecClient, ExecFailed, ExecOptions} from './types';

export type ExecGoalSpec = Parameters<ExecClient['startGoal']>[0];

export function validateGoalAndSchema(
  options: ExecOptions,
  failed: ExecFailed,
): {ok: true; goal?: ExecGoalSpec; compiledSchema?: CompiledOutputSchema} | {ok: false; exitCode: number} {
  const goal =
    options.goal === undefined
      ? undefined
      : goalStartSpecSchema.safeParse({
          objective: options.goal,
          ...(options.maxTurns !== undefined ? {maxTurns: Math.min(options.maxTurns, GOAL_LIMITS.maxTurnsCap)} : {}),
          ...(options.maxBudgetUsd !== undefined ? {maxEstimatedCostUSD: options.maxBudgetUsd} : {}),
          ...(options.maxTimeMs !== undefined ? {maxDurationMs: options.maxTimeMs} : {}),
        });
  if (goal && (!goal.success || options.prompt !== undefined)) {
    failed(new FutrynError('INVALID_INPUT'));
    return {ok: false, exitCode: 64};
  }
  let compiledSchema: CompiledOutputSchema | undefined;
  if (options.jsonSchema !== undefined) {
    try {
      compiledSchema = compileOutputJsonSchema(options.jsonSchema);
    } catch {
      failed(new FutrynError('INVALID_INPUT'));
      return {ok: false, exitCode: 64};
    }
  }
  if (!options.workspace) {
    failed(new FutrynError('POLICY'));
    return {ok: false, exitCode: goal ? 1 : 2};
  }
  return {ok: true, goal: goal?.data, compiledSchema};
}

function exitCodeForClientError(error: FutrynError, isGoal: boolean): number {
  if (error.code === 'INVALID_INPUT') return 64;
  if (error.code === 'STORAGE') return 1;
  return isGoal ? 1 : 2;
}

export function resumeAndConfigureClient(
  client: ExecClient,
  options: ExecOptions,
  goal: ExecGoalSpec | undefined,
  compiledSchema: CompiledOutputSchema | undefined,
  failed: ExecFailed,
): number | undefined {
  const isGoal = Boolean(goal);
  try {
    if (options.resume) client.resumeSession(options.resume);
    else if (options.continueLatest) {
      const latest = client.listSessions()[0];
      if (latest) client.resumeSession(latest.id);
    }
  } catch (error) {
    const resolved = error instanceof FutrynError ? error : new FutrynError('NOT_FOUND');
    failed(resolved);
    return exitCodeForClientError(resolved, isGoal);
  }
  try {
    applyExecSelection(client, options);
  } catch (error) {
    const resolved = error instanceof FutrynError ? error : new FutrynError('AUTH');
    failed(resolved);
    return exitCodeForClientError(resolved, isGoal);
  }
  if (options.addDirs?.length) {
    try {
      for (const dir of options.addDirs) client.addAdditionalDirectory(dir, {persist: false});
    } catch (error) {
      failed(error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT'));
      return error instanceof FutrynError && error.code === 'POLICY' ? (isGoal ? 1 : 2) : 64;
    }
  }
  if (!isGoal && (options.maxTurns !== undefined || options.maxBudgetUsd !== undefined)) {
    try {
      client.setTurnBudget({
        ...(options.maxTurns !== undefined ? {maxSteps: options.maxTurns} : {}),
        ...(options.maxBudgetUsd !== undefined ? {maxCostUSD: options.maxBudgetUsd} : {}),
      });
    } catch {
      failed(new FutrynError('INVALID_INPUT'));
      return 64;
    }
  }
  const extraParts = [
    options.systemPrompt?.trim(),
    options.appendSystemPrompt?.trim(),
    compiledSchema
      ? `Output format requirement: your final answer MUST be a single raw JSON value (no prose, no markdown fences) strictly conforming to this JSON Schema:\n${JSON.stringify(compiledSchema.schema)}`
      : undefined,
  ].filter((part): part is string => !!part);
  if (extraParts.length) {
    try {
      client.setAdditionalInstructions(extraParts.join('\n\n'));
    } catch {
      failed(new FutrynError('INVALID_INPUT'));
      return 64;
    }
  }
  return undefined;
}
