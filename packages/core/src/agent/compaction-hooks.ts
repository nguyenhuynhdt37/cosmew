import {FutrynError, type HookPort, type ModelEvent, type Usage} from '@cosmew/contracts';
import {summarizeWithModel, type SummarizeWithModelInput} from '../context/model-compaction';
import {runWithModelHooks} from './model-hooks';
import type {HookBasePayload} from './turn-types';

export class CompactionHookBlocked extends FutrynError {
  constructor(reason?: string) {
    super('POLICY');
    this.message = reason || 'Compaction model request blocked by PreModelRequest hook.';
  }
}

/** Dùng vòng đời hook mới và mức dùng theo từng request cho mỗi mục tiêu compaction. */
export function compactionHookRunner(hooks: HookPort, baseInput: HookBasePayload, notices: ModelEvent[]) {
  return (input: SummarizeWithModelInput, providerId?: string) => {
    const signal = input.signal ?? new AbortController().signal;
    return runWithModelHooks(
      {
        hooks,
        baseInput: {...baseInput, model: input.selection.modelId, providerId},
        samplingKind: 'compaction',
        signal,
        notices,
        onBlocked: reason => {
          throw new CompactionHookBlocked(reason);
        },
      },
      async ctx => {
        let usage: Usage | undefined;
        try {
          const summary = await summarizeWithModel({
            ...input,
            onDispatch: ctx.markDispatched,
            onUsage: reported => {
              usage = reported;
              input.onUsage?.(reported);
            },
          });
          ctx.setOutcome({status: 'completed', usage, postSignal: signal});
          return summary;
        } catch (error) {
          const cancelled = signal.aborted || (error instanceof FutrynError && error.code === 'CANCELLED');
          ctx.setOutcome({
            status: cancelled ? 'cancelled' : 'failed',
            errorCode: cancelled ? 'CANCELLED' : error instanceof FutrynError ? error.code : 'ERROR',
            usage,
          });
          throw error;
        }
      },
    );
  };
}
