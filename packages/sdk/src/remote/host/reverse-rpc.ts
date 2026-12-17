import {
  CosmewError,
  type PermissionResolutionScope,
  type PlanApprovalResolution,
  type UserAnswers,
} from '@cosmew/contracts';
import type {CosmewClient} from '../../client';
import type {GoalTurnExecutionResult} from '../../domains/types/client-types';
import {deserializeError, serializeError} from '../errors';
import type {RemoteBackendMessage, RemoteClientMessage} from '../protocol';
import {decodeWireValue, encodeWireValue, type WireValue} from '../wire-codec';
import type {ClientConnection, CosmewIpcHostOptions, PendingReverseCall} from './types';

export interface HostReverseRpcDeps {
  readonly client: CosmewClient;
  readonly options: CosmewIpcHostOptions;
  isClosed(): boolean;
  hasClient(connection: ClientConnection): boolean;
  flushStreams(): void;
  send(connection: ClientConnection, message: RemoteBackendMessage): void;
  scheduleSnapshot(): void;
}

function isWireCallback(value: WireValue | undefined): value is {__cosmewWire: 'callback'; callbackId: string} {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    '__cosmewWire' in value! &&
    value.__cosmewWire === 'callback' &&
    typeof value.callbackId === 'string'
  );
}

/** Quản lý lệnh gọi reverse-RPC host -> UI, điều phối prompt UI và gắn callback bộ thực thi. */
export class HostReverseRpc {
  private reverseSeq = 0;
  private readonly pendingReverse = new Map<string, PendingReverseCall>();

  constructor(private readonly deps: HostReverseRpcDeps) {}

  invoke(connection: ClientConnection, target: string, args: unknown[], signal?: AbortSignal): Promise<unknown> {
    if (this.deps.isClosed() || !this.deps.hasClient(connection) || !connection.handshakeDone || signal?.aborted) {
      return Promise.reject(new CosmewError('CANCELLED'));
    }
    this.deps.flushStreams();
    const id = `rev-${++this.reverseSeq}`;
    const abort = () => {
      const pending = this.pendingReverse.get(id);
      if (!pending) return;
      this.pendingReverse.delete(id);
      this.deps.send(connection, {type: 'reverse-cancel', id});
      pending.reject(new CosmewError('CANCELLED'));
    };
    return new Promise((resolve, reject) => {
      this.pendingReverse.set(id, {connection, resolve, reject});
      signal?.addEventListener('abort', abort, {once: true});
      this.deps.send(connection, {
        type: 'reverse-call',
        id,
        target,
        args: args.map(arg => encodeWireValue(arg, {onSignal: () => id})),
      });
    }).finally(() => signal?.removeEventListener('abort', abort));
  }

  handleResult(connection: ClientConnection, message: Extract<RemoteClientMessage, {type: 'reverse-result'}>): void {
    const pending = this.pendingReverse.get(message.id);
    if (pending?.connection !== connection) return;
    this.pendingReverse.delete(message.id);
    pending.resolve(decodeWireValue(message.value));
  }

  handleError(connection: ClientConnection, message: Extract<RemoteClientMessage, {type: 'reverse-error'}>): void {
    const pending = this.pendingReverse.get(message.id);
    if (pending?.connection !== connection) return;
    this.pendingReverse.delete(message.id);
    pending.reject(deserializeError(message.error));
  }

  cancelForConnection(connection: ClientConnection): void {
    for (const [id, pending] of this.pendingReverse) {
      if (pending.connection !== connection) continue;
      this.pendingReverse.delete(id);
      pending.reject(new CosmewError('CANCELLED'));
    }
  }

  cancelAll(): void {
    for (const pending of this.pendingReverse.values()) {
      pending.reject(new CosmewError('CANCELLED'));
    }
    this.pendingReverse.clear();
  }

  async dispatchPermission(
    connection: ClientConnection,
    request: {approvalId: string; scopeHash: string},
  ): Promise<void> {
    try {
      const answer = (await this.invoke(connection, 'ui.permissionPrompt', [request])) as
        PermissionResolutionScope | 'dismiss' | undefined;
      if (answer === 'dismiss' || answer === undefined) {
        this.deps.client.dismissPermissionDialog(request.approvalId);
      } else {
        this.deps.client.resolvePermission(request.approvalId, request.scopeHash, answer);
      }
    } catch {
      try {
        this.deps.client.dismissPermissionDialog(request.approvalId);
      } catch {
        // Đã xử lý hoặc đã hết hạn.
      }
    } finally {
      this.deps.scheduleSnapshot();
    }
  }

  async dispatchQuestion(connection: ClientConnection, request: {questionId: string}): Promise<void> {
    try {
      const answers = (await this.invoke(connection, 'ui.questionPrompt', [request])) as UserAnswers | null | undefined;
      if (answers) this.deps.client.answerQuestion(request.questionId, answers);
      else this.deps.client.dismissQuestion(request.questionId);
    } catch {
      try {
        this.deps.client.dismissQuestion(request.questionId);
      } catch {
        // Đã trả lời hoặc đã bỏ qua.
      }
    } finally {
      this.deps.scheduleSnapshot();
    }
  }

  async dispatchPlan(connection: ClientConnection, proposal: unknown): Promise<void> {
    try {
      const resolution = (await this.invoke(connection, 'ui.planApproval', [proposal])) as
        PlanApprovalResolution | undefined;
      if (resolution) this.deps.client.resolvePlanApproval(resolution);
    } catch {
      // Để việc xử lý đề xuất cho thao tác huỷ hoặc fallback tường minh từ UI.
    } finally {
      this.deps.scheduleSnapshot();
    }
  }

  decodeCallArgs(
    connection: ClientConnection,
    wireArgs: WireValue[],
  ): {args: unknown[]; controllers: AbortController[]} {
    const controllers: AbortController[] = [];
    const args = wireArgs.map(arg =>
      decodeWireValue(arg, {
        onSignal: () => {
          const controller = new AbortController();
          controllers.push(controller);
          return controller.signal;
        },
        onCallback: callbackId => {
          return (...cbArgs: unknown[]) => this.invoke(connection, callbackId, cbArgs);
        },
      }),
    );
    return {args, controllers};
  }

  /** Xử lý lệnh gọi đăng ký callback reverse-RPC `setScheduledTurnExecutor` / `setGoalTurnExecutor`. */
  handleExecutorCall(connection: ClientConnection, message: Extract<RemoteClientMessage, {type: 'call'}>): boolean {
    if (message.method !== 'setScheduledTurnExecutor' && message.method !== 'setGoalTurnExecutor') return false;

    if (this.deps.options.detachOnDisconnect) {
      this.deps.send(connection, {
        type: 'error',
        id: message.id,
        error: serializeError(new CosmewError('UNSUPPORTED')),
      });
      return true;
    }

    try {
      const callback = message.args[0];
      if (message.method === 'setScheduledTurnExecutor') {
        if (isWireCallback(callback)) {
          const target = callback.callbackId;
          this.deps.client.setScheduledTurnExecutor(
            async (job, iteration, signal) =>
              (await this.invoke(connection, target, [job, iteration, signal], signal)) as {
                text?: string;
                costUSD?: number;
              },
          );
        } else if (callback === undefined || decodeWireValue(callback) === undefined) {
          this.deps.client.setScheduledTurnExecutor(undefined);
        } else {
          throw new CosmewError('INVALID_INPUT');
        }
      } else {
        if (isWireCallback(callback)) {
          const target = callback.callbackId;
          this.deps.client.setGoalTurnExecutor(
            async (prompt, context, signal) =>
              (await this.invoke(connection, target, [prompt, context, signal], signal)) as GoalTurnExecutionResult,
          );
        } else if (callback === undefined || decodeWireValue(callback) === undefined) {
          this.deps.client.setGoalTurnExecutor(undefined);
        } else {
          throw new CosmewError('INVALID_INPUT');
        }
      }
      this.deps.send(connection, {type: 'result', id: message.id, value: encodeWireValue(undefined)});
    } catch (error) {
      this.deps.send(connection, {type: 'error', id: message.id, error: serializeError(error)});
    }
    return true;
  }
}
