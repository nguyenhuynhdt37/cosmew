import {FutrynError} from '@cosmew/contracts';
import type {Application} from '../bootstrap/startup';
import type {ExecTimings} from '../shared/exec-timings';
import {installStdoutEpipeGuard, isBrokenPipeError} from '../shared/startup-error';
import {attachExecApprovalBridge} from './approval-bridge';
import {runGoalExecution} from './goal-runner';
import {prepareExecSession} from './setup';
import {runPromptTurnLoop} from './turn-loop';
import type {ExecOptions} from './types';

/** Chạy vòng lặp agent SDK; các tool hệ thống tệp/tiến trình/mạng vẫn do ToolDispatcher quản lý. */
export async function runExec(
  app: Application,
  options: ExecOptions,
  signal?: AbortSignal,
  interactive = false,
  timings?: ExecTimings,
): Promise<number> {
  const epipeController = new AbortController();
  const epipe = installStdoutEpipeGuard(epipeController);
  try {
    const runSignal = signal ? AbortSignal.any([signal, epipeController.signal]) : epipeController.signal;
    const prepared = await prepareExecSession({app, options, runSignal, epipe, interactive, timings});
    if (!prepared.ok) return prepared.exitCode;

    const {ctx} = prepared;
    const approvalBridge = attachExecApprovalBridge({
      client: ctx.client,
      interactive,
      runSignal,
      emit: ctx.emit,
      redact: ctx.redact,
    });
    try {
      if (ctx.goal) {
        return await runGoalExecution({
          client: ctx.client,
          goal: ctx.goal,
          options,
          runSignal,
          epipe,
          timings,
          fallbackState: ctx.fallbackState,
          getFirstModelFailure: ctx.getFirstModelFailure,
          redact: ctx.redact,
          writeStdout: ctx.writeStdout,
          emit: ctx.emit,
          failed: ctx.failed,
        });
      }
      return await runPromptTurnLoop({
        client: ctx.client,
        options,
        compiledSchema: ctx.compiledSchema,
        runSignal,
        epipe,
        timings,
        fallbackState: ctx.fallbackState,
        redact: ctx.redact,
        writeStdout: ctx.writeStdout,
        emit: ctx.emit,
        failed: ctx.failed,
      });
    } catch (error) {
      if (epipe.broken || isBrokenPipeError(error)) return 0;
      const firstModelFailure = ctx.getFirstModelFailure();
      if (!runSignal.aborted && firstModelFailure) {
        ctx.failed(firstModelFailure.error);
        return firstModelFailure.exitCode;
      }
      ctx.failed(
        runSignal.aborted
          ? new FutrynError('CANCELLED')
          : error instanceof FutrynError
            ? error
            : new FutrynError('STORAGE'),
      );
      if (!runSignal.aborted && error instanceof FutrynError && error.code === 'BUDGET') return 4;
      return ctx.goal && !runSignal.aborted && error instanceof FutrynError && error.code === 'INVALID_INPUT' ? 64 : 1;
    } finally {
      await approvalBridge.dispose();
    }
  } finally {
    epipe.dispose();
  }
}
