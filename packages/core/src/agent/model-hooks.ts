import {FutrynError, type HookPort, type ModelEvent, type Usage} from '@cosmew/contracts';
import type {HookBasePayload} from './turn-types';

export interface ModelHookOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  errorCode?: string;
  usage?: Usage;
  suppressPostEvents?: () => boolean;
  postSignal?: AbortSignal;
}

export interface ModelHooksContext {
  markDispatched: () => void;
  setOutcome: (outcome: ModelHookOutcome) => void;
}

export interface ModelHooksSpec<T> {
  hooks?: HookPort;
  baseInput: HookBasePayload;
  samplingKind: 'sampling' | 'compaction';
  signal: AbortSignal;
  onBlocked: (reason?: string) => T | Promise<T>;
}

function tokenUsageField(usage?: Usage) {
  if (!usage || (usage.inputTokens === null && usage.outputTokens === null)) return {};
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  return {
    tokenUsage: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    },
  };
}

function resolveHookOutcome(
  explicit: ModelHookOutcome | undefined,
  caught: unknown,
  signal: AbortSignal,
  closedByConsumer = false,
): ModelHookOutcome {
  if (explicit) return explicit;
  const cancelled =
    closedByConsumer || signal.aborted || (caught instanceof FutrynError && caught.code === 'CANCELLED');
  return {
    status: cancelled ? 'cancelled' : 'failed',
    errorCode: cancelled ? 'CANCELLED' : caught instanceof FutrynError ? caught.code : 'ERROR',
    suppressPostEvents: () => true,
  };
}

/**
 * Shared `PreModelRequest` / `PostModelRequest` lifecycle guard used by both main turn sampling
 * and in-turn model compaction so hook payloads, billing telemetry and cancellation order stay identical.
 */
export async function* withModelHooks<T>(
  spec: ModelHooksSpec<T>,
  execute: (ctx: ModelHooksContext) => AsyncGenerator<ModelEvent, T>,
): AsyncGenerator<ModelEvent, T> {
  const {hooks, baseInput, samplingKind, signal} = spec;
  signal.throwIfAborted();
  if (hooks) {
    const preModel = await hooks.run({...baseInput, event: 'PreModelRequest', samplingKind}, signal);
    signal.throwIfAborted();
    for (const ev of preModel.events) yield ev;
    if (preModel.action === 'block') return await spec.onBlocked(preModel.reason);
  }
  let dispatched = false;
  let outcome: ModelHookOutcome | undefined;
  let caught: unknown;
  const ctx: ModelHooksContext = {
    markDispatched: () => {
      dispatched = true;
    },
    setOutcome: value => {
      outcome = value;
    },
  };
  let finished = false;
  try {
    const result = yield* execute(ctx);
    finished = true;
    return result;
  } catch (error) {
    caught = error;
    finished = true;
    throw error;
  } finally {
    if (dispatched && hooks) {
      const resolved = resolveHookOutcome(outcome, caught, signal, !finished);
      const postOutcome = await hooks
        .run(
          {
            ...baseInput,
            event: 'PostModelRequest',
            samplingKind,
            modelRequestStatus: resolved.status,
            ...(resolved.errorCode ? {errorCode: resolved.errorCode} : {}),
            ...tokenUsageField(resolved.usage),
          },
          resolved.postSignal,
        )
        .catch(() => undefined);
      if (finished && postOutcome && !resolved.suppressPostEvents?.()) {
        for (const ev of postOutcome.events) yield ev;
      }
    }
  }
}

/** Promise-returning adapter over `withModelHooks` for callers that collect hook events into a queue. */
export async function runWithModelHooks<T>(
  spec: ModelHooksSpec<T> & {notices: ModelEvent[]},
  run: (ctx: ModelHooksContext) => Promise<T>,
): Promise<T> {
  const iter = withModelHooks(spec, async function* (ctx) {
    return await run(ctx);
  });
  for (;;) {
    const next = await iter.next();
    if (next.done) return next.value;
    spec.notices.push(next.value);
  }
}
