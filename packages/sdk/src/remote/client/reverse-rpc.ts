import {
  CosmewError,
  type GoalView,
  type PendingQuestion,
  type PermissionPromptRequest,
  type PlanProposal,
  type ScheduledJobView,
} from '@cosmew/contracts';
import type {CosmewClient} from '../../client';
import {serializeError} from '../errors';
import type {RemoteBackendMessage, RemoteClientMessage} from '../protocol';
import {decodeWireValue, encodeWireValue, type WireValue} from '../wire-codec';
import type {PendingRpc, RemoteUiHandlers} from './types';

export interface RemoteReverseRpcDeps {
  isClosedOrExited(): boolean;
  send(message: RemoteClientMessage): void;
  nextCallId(): string;
  registerPendingCall(id: string, pending: PendingRpc): void;
  deletePendingCall(id: string): void;
}

/** Quản lý callback reverse-RPC phía client, UI prompt handler và đăng ký bộ thực thi. */
export class RemoteReverseRpc {
  private callbackSeq = 0;
  readonly callbacks = new Map<string, (...args: unknown[]) => unknown>();
  private scheduledExecutorCallbackId: string | null = null;
  private goalExecutorCallbackId: string | null = null;
  private readonly reverseControllers = new Map<string, AbortController>();
  private uiHandlers: RemoteUiHandlers = {};

  constructor(private readonly deps: RemoteReverseRpcDeps) {}

  registerCallback(fn: (...args: unknown[]) => unknown): string {
    const cbId = `cb-${++this.callbackSeq}`;
    this.callbacks.set(cbId, fn);
    return cbId;
  }

  deleteCallback(cbId: string): void {
    this.callbacks.delete(cbId);
  }

  cancelReverseCall(id: string): void {
    this.reverseControllers.get(id)?.abort();
  }

  resetAndAbort(): void {
    this.callbacks.clear();
    this.scheduledExecutorCallbackId = null;
    this.goalExecutorCallbackId = null;
    for (const controller of this.reverseControllers.values()) controller.abort();
    this.reverseControllers.clear();
  }

  setUiHandlers(handlers: RemoteUiHandlers): void {
    this.uiHandlers = {...handlers};
    if (this.deps.isClosedOrExited()) return;
    try {
      this.deps.send({
        type: 'set-ui-handlers',
        permission: typeof handlers.onPermissionPrompt === 'function',
        question: typeof handlers.onQuestionPrompt === 'function',
        plan: typeof handlers.onPlanApproval === 'function',
      });
    } catch {
      // Transport có thể đang đóng trong quá trình dọn dẹp.
    }
  }

  async handleReverseCall(message: Extract<RemoteBackendMessage, {type: 'reverse-call'}>): Promise<void> {
    try {
      const args = message.args.map(arg =>
        decodeWireValue(arg, {
          onSignal: () => {
            const controller = this.reverseControllers.get(message.id) ?? new AbortController();
            this.reverseControllers.set(message.id, controller);
            return controller.signal;
          },
        }),
      );
      let value: unknown;
      if (message.target === 'ui.permissionPrompt') {
        if (!this.uiHandlers.onPermissionPrompt) throw new CosmewError('UNSUPPORTED');
        value = await this.uiHandlers.onPermissionPrompt(args[0] as PermissionPromptRequest);
      } else if (message.target === 'ui.questionPrompt') {
        if (!this.uiHandlers.onQuestionPrompt) throw new CosmewError('UNSUPPORTED');
        value = await this.uiHandlers.onQuestionPrompt(args[0] as PendingQuestion);
      } else if (message.target === 'ui.planApproval') {
        if (!this.uiHandlers.onPlanApproval) throw new CosmewError('UNSUPPORTED');
        value = await this.uiHandlers.onPlanApproval(args[0] as PlanProposal);
      } else {
        const fn = this.callbacks.get(message.target);
        if (!fn) throw new CosmewError('NOT_FOUND');
        value = await fn(...args);
      }
      if (!this.deps.isClosedOrExited()) {
        try {
          this.deps.send({type: 'reverse-result', id: message.id, value: encodeWireValue(value)});
        } catch {
          // Transport có thể đang đóng trong quá trình dọn dẹp.
        }
      }
    } catch (error) {
      if (!this.deps.isClosedOrExited()) {
        try {
          this.deps.send({type: 'reverse-error', id: message.id, error: serializeError(error)});
        } catch {
          // Transport có thể đang đóng trong quá trình dọn dẹp.
        }
      }
    } finally {
      this.reverseControllers.delete(message.id);
    }
  }

  private sendExecutorRegistration(
    method: 'setScheduledTurnExecutor' | 'setGoalTurnExecutor',
    callbackId: string | null,
    args: WireValue[],
    clearField: (expectedId: string) => void,
  ): void {
    const id = this.deps.nextCallId();
    if (callbackId) {
      this.deps.registerPendingCall(id, {
        resolve: () => {},
        reject: () => {
          this.callbacks.delete(callbackId);
          clearField(callbackId);
        },
        cleanup: () => {},
      });
    }
    try {
      this.deps.send({type: 'call', id, method, args});
    } catch {
      this.deps.deletePendingCall(id);
      if (callbackId) {
        this.callbacks.delete(callbackId);
        clearField(callbackId);
      }
    }
  }

  setScheduledTurnExecutor(
    executor:
      | ((job: ScheduledJobView, iteration: number, signal: AbortSignal) => Promise<{text?: string; costUSD?: number}>)
      | undefined,
  ): void {
    if (this.scheduledExecutorCallbackId) {
      this.callbacks.delete(this.scheduledExecutorCallbackId);
      this.scheduledExecutorCallbackId = null;
    }
    if (this.deps.isClosedOrExited()) return;
    if (executor) {
      const cbId = `sched-${++this.callbackSeq}`;
      this.scheduledExecutorCallbackId = cbId;
      this.callbacks.set(cbId, (job: unknown, iteration: unknown, signal: unknown) =>
        executor(
          job as ScheduledJobView,
          iteration as number,
          signal instanceof AbortSignal ? signal : new AbortController().signal,
        ),
      );
      this.sendExecutorRegistration(
        'setScheduledTurnExecutor',
        cbId,
        [{__cosmewWire: 'callback', callbackId: cbId}],
        expectedId => {
          if (this.scheduledExecutorCallbackId === expectedId) this.scheduledExecutorCallbackId = null;
        },
      );
    } else {
      this.sendExecutorRegistration('setScheduledTurnExecutor', null, [{__cosmewWire: 'undefined'}], () => {});
    }
  }

  setGoalTurnExecutor(executor?: Parameters<CosmewClient['setGoalTurnExecutor']>[0]): void {
    if (this.goalExecutorCallbackId) this.callbacks.delete(this.goalExecutorCallbackId);
    this.goalExecutorCallbackId = null;
    if (this.deps.isClosedOrExited()) return;
    if (!executor) {
      this.sendExecutorRegistration('setGoalTurnExecutor', null, [], () => {});
      return;
    }
    const callbackId = `goal-${++this.callbackSeq}`;
    this.goalExecutorCallbackId = callbackId;
    this.callbacks.set(callbackId, (prompt, context, signal) =>
      executor(
        prompt as string,
        context as {goal: GoalView; turn: number},
        signal instanceof AbortSignal ? signal : new AbortController().signal,
      ),
    );
    this.sendExecutorRegistration(
      'setGoalTurnExecutor',
      callbackId,
      [{__cosmewWire: 'callback', callbackId}],
      expectedId => {
        if (this.goalExecutorCallbackId === expectedId) this.goalExecutorCallbackId = null;
      },
    );
  }
}
