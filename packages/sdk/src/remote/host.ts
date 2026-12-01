import {
  CosmewError,
  type AppearanceConfig,
  type ModelEvent,
  type ModelInfo,
  type PermissionResolutionScope,
  type PlanApprovalResolution,
  type UserAnswers,
} from '@cosmew/contracts';
import type {FutrynClient, GoalTurnExecutionResult} from '../client';
import {
  REMOTE_IPC_PROTOCOL_VERSION,
  decodeWireValue,
  deserializeError,
  encodeWireValue,
  serializeError,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteEventChannel,
  type RemoteHostTransport,
  type RemoteStateSnapshot,
  type WireValue,
} from './protocol';
import {COSMEW_CLIENT_SURFACE, type CosmewClientMethodName} from './surface';

const APPEARANCE_KEYS: readonly (keyof AppearanceConfig)[] = [
  'theme',
  'mode',
  'wallpaper',
  'animations',
  'syncWithSystem',
  'lightTheme',
  'darkTheme',
];

function safeCall<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** Captures every synchronous getter needed by `RemoteCosmewClient` into one wire-safe snapshot. */
export function buildRemoteSnapshot(client: FutrynClient): RemoteStateSnapshot {
  const accounts = safeCall(() => client.listAccounts(), []);
  const cachedModelsByAccount: Record<string, ModelInfo[]> = {};
  for (const account of accounts) {
    cachedModelsByAccount[account.id] = safeCall(() => client.cachedModels(account.id), []);
  }
  const appearanceSources = {} as Record<keyof AppearanceConfig, 'default' | 'user' | 'workspace'>;
  for (const key of APPEARANCE_KEYS) {
    appearanceSources[key] = safeCall(() => client.appearanceSource(key), 'default');
  }
  return {
    workspace: client.workspace(),
    statusDefault: client.status(false),
    statusProject: client.status(true),
    appearanceProject: client.getAppearance(true),
    appearanceGlobal: client.getAppearance(false),
    appearanceSources,
    appearanceNotices: client.appearanceNotices(),
    editorMode: client.editorMode(),
    userPreferences: client.userPreferences(),
    verification: client.verification(),
    onboardingState: client.onboardingState(),
    mode: client.mode(),
    permissionMode: client.permissionMode(),
    initialPermissionMode: client.initialPermissionMode(),
    permissionRules: client.permissionRules(),
    permissionSettings: client.permissionSettings(),
    permissions: client.listPermissions(),
    pendingPermissions: client.listPendingPermissions(),
    toolGrants: client.listToolGrants(),
    toolsEnabled: client.toolsEnabled(),
    workspaceTrusted: client.workspaceTrusted(),
    turnBudget: client.turnBudget(),
    defaultTurnBudget: client.defaultTurnBudget(),
    additionalInstructions: client.additionalInstructions(),
    currentTurnId: client.currentTurnId(),
    isSending: client.isSending(),
    activeSession: client.activeSession(),
    sessions: client.listSessions(),
    checkpoints: client.checkpoints(),
    imageAttachments: client.imageAttachments(),
    queuedMessages: client.queuedMessages(),
    queuedInput: client.queuedInput(),
    currentReactiveEvent: client.currentReactiveEvent(),
    capabilities: client.capabilities(),
    availableTools: client.availableTools(),
    plan: client.plan(),
    pendingPlanApproval: client.pendingPlanApproval(),
    planProposal: client.planProposal(),
    canProposePlan: client.canProposePlan(),
    userInputReady: client.userInputReady(),
    pendingQuestions: client.listPendingQuestions(),
    subagents: client.subagents(),
    agentTypes: client.agentTypes(),
    backgroundTasks: client.backgroundTasks(),
    // Never call `client.backgroundCurrentTask()` here: it is a mutator (Ctrl+B) that moves the
    // active foreground command to the background, not a read-only getter.
    backgroundCurrentTask: undefined,
    scheduledJobs: client.scheduledJobs(),
    goal: client.goal(),
    hooks: client.hooks(),
    plugins: client.plugins(),
    skills: client.skills(),
    memories: safeCall(() => client.memories(), []),
    lessons: safeCall(() => client.lessons(), []),
    memoryDirectory: safeCall(() => client.memoryDirectory(), null),
    projectContext: client.projectContext(),
    mcpStatus: client.mcpStatus(),
    mcpServers: client.mcpServers(),
    mcpPrompts: client.mcpPrompts(),
    integrations: client.listIntegrations(),
    providers: client.listProviders(),
    providerPresets: client.listProviderPresets(),
    accounts,
    recentModels: safeCall(() => client.recentModels(), []),
    cachedModelsByAccount,
    defaultCachedModels: safeCall(() => client.cachedModels(), []),
    usage: client.usage(),
    limits: client.limits(),
    context: client.context(''),
    customThemes: safeCall(() => client.loadCustomThemes(), {themes: [], errors: []}),
  };
}

export interface CosmewIpcHostOptions {
  onShutdown?: () => Promise<void> | void;
}

interface PendingReverseCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface ActiveStream {
  controller: AbortController;
  cancelled: boolean;
  iterator?: AsyncIterator<ModelEvent>;
  push(event: ModelEvent): void;
  flush(): void;
}

type StreamDelta = Extract<ModelEvent, {type: 'textDelta' | 'reasoningDelta'}>;
const STREAM_DELTA_INTERVAL_MS = 50;

function batchStreamDeltas(send: (event: ModelEvent) => void) {
  let pending: StreamDelta | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const event = pending;
    pending = undefined;
    if (event) send(event);
  };
  return {
    flush,
    push(event: ModelEvent) {
      if (
        (event.type !== 'textDelta' && event.type !== 'reasoningDelta') ||
        (event.type === 'textDelta' && event.source !== undefined)
      ) {
        flush();
        send(event);
        return;
      }
      if (pending && pending.type !== event.type) flush();
      if (pending) pending.text += event.text;
      else {
        pending = {type: event.type, text: event.text};
        timer = setTimeout(flush, STREAM_DELTA_INTERVAL_MS);
      }
    },
  };
}

/**
 * Serves a real `FutrynClient` over a bidirectional IPC transport (`RemoteHostTransport`).
 * All permission decisions, persistence writes and tool execution stay in this process.
 */
export class CosmewIpcHost {
  private handshakeDone = false;
  private closed = false;
  private revision = 0;
  private eventSeq = 0;
  private reverseSeq = 0;
  private snapshotScheduled = false;
  private snapshotDirty = false;
  private streamPhase?: {kind: 'streaming' | 'reasoning'; detail?: string};
  private uiHandlers = {permission: false, question: false, plan: false};
  private readonly unsubscribers: (() => void)[] = [];
  private readonly activeCalls = new Map<string, AbortController[]>();
  private readonly activeStreams = new Map<string, ActiveStream>();
  private readonly pendingReverse = new Map<string, PendingReverseCall>();
  private readonly unsubscribeTransport: () => void;
  private readonly unsubscribeDisconnect?: () => void;

  constructor(
    private readonly client: FutrynClient,
    private readonly transport: RemoteHostTransport,
    private readonly options: CosmewIpcHostOptions = {},
  ) {
    this.unsubscribeTransport = this.transport.onMessage(message => {
      void this.handleMessage(message);
    });
    this.unsubscribeDisconnect = this.transport.onDisconnect?.(() => {
      void this.dispose();
    });
  }

  private send(message: RemoteBackendMessage): void {
    if (this.closed) return;
    try {
      this.transport.send(message);
    } catch {
      // Transport already closed; cleanup runs via disconnect/shutdown.
    }
  }

  private pushSnapshotNow(): void {
    this.snapshotScheduled = false;
    this.snapshotDirty = false;
    if (!this.handshakeDone || this.closed) return;
    const state = encodeWireValue(buildRemoteSnapshot(this.client));
    this.send({type: 'snapshot', revision: ++this.revision, state});
  }

  private scheduleSnapshot(): void {
    this.snapshotDirty = true;
    if (this.snapshotScheduled || !this.handshakeDone || this.closed) return;
    this.snapshotScheduled = true;
    queueMicrotask(() => {
      if (this.snapshotDirty && !this.closed) this.pushSnapshotNow();
      else this.snapshotScheduled = false;
    });
  }

  private flushStreams(): void {
    for (const stream of this.activeStreams.values()) stream.flush();
  }

  private emitEvent(channel: RemoteEventChannel, payload: unknown): void {
    if (!this.handshakeDone || this.closed) return;
    this.flushStreams();
    this.send({
      type: 'event',
      seq: ++this.eventSeq,
      channel,
      payload: encodeWireValue(payload),
    });
  }

  private attachClientSubscriptions(): void {
    this.unsubscribers.push(
      this.client.onReactiveEvent(event => {
        const {kind, detail} = event;
        const deltaPhase = (kind === 'streaming' || kind === 'reasoning') && detail !== 'state-changed';
        // The stream itself carries each fragment. A repeated activity label has
        // no new state for the TUI and must not interrupt a pending text batch.
        if (deltaPhase && this.activeStreams.size) {
          if (this.streamPhase?.kind === kind && this.streamPhase.detail === detail) return;
          this.streamPhase = {kind, detail};
        } else this.streamPhase = undefined;
        this.emitEvent('reactive', event);
        if (!deltaPhase) this.scheduleSnapshot();
      }),
      this.client.onInteractionEvent(event => {
        this.emitEvent('interaction', event);
        this.scheduleSnapshot();
        if (event.type === 'permission.requested' && this.uiHandlers.permission) {
          void this.dispatchPermissionReverseRpc(event.request);
        } else if (event.type === 'question.asked' && this.uiHandlers.question) {
          void this.dispatchQuestionReverseRpc(event.request);
        }
      }),
      this.client.onPlanProposed(proposal => {
        this.emitEvent('plan.proposed', proposal);
        this.scheduleSnapshot();
        if (this.uiHandlers.plan) {
          void this.dispatchPlanReverseRpc(proposal);
        }
      }),
      this.client.onSubagentNotice(notice => {
        this.emitEvent('subagent.notice', notice);
        this.scheduleSnapshot();
      }),
      this.client.onBackgroundTaskEvent(event => {
        this.emitEvent('background.task', event);
        this.scheduleSnapshot();
      }),
      this.client.onHookRan(event => {
        this.emitEvent('hook.ran', event);
      }),
      this.client.observeScheduledJobs(event => {
        this.emitEvent('scheduled.job', event);
        this.scheduleSnapshot();
      }),
      this.client.observeGoal(event => {
        this.emitEvent('goal', event);
        this.scheduleSnapshot();
      }),
      this.client.subscribeEditorMode(() => {
        this.emitEvent('editor.mode', this.client.editorMode());
        this.scheduleSnapshot();
      }),
    );
  }

  private invokeReverse(target: string, args: unknown[], signal?: AbortSignal): Promise<unknown> {
    if (this.closed || !this.handshakeDone || signal?.aborted) {
      return Promise.reject(new CosmewError('CANCELLED'));
    }
    this.flushStreams();
    const id = `rev-${++this.reverseSeq}`;
    const abort = () => {
      const pending = this.pendingReverse.get(id);
      if (!pending) return;
      this.pendingReverse.delete(id);
      this.send({type: 'reverse-cancel', id});
      pending.reject(new CosmewError('CANCELLED'));
    };
    return new Promise((resolve, reject) => {
      this.pendingReverse.set(id, {resolve, reject});
      signal?.addEventListener('abort', abort, {once: true});
      this.send({
        type: 'reverse-call',
        id,
        target,
        args: args.map(arg => encodeWireValue(arg, {onSignal: () => id})),
      });
    }).finally(() => signal?.removeEventListener('abort', abort));
  }

  private async dispatchPermissionReverseRpc(request: {approvalId: string; scopeHash: string}): Promise<void> {
    try {
      const answer = (await this.invokeReverse('ui.permissionPrompt', [request])) as
        PermissionResolutionScope | 'dismiss' | undefined;
      if (answer === 'dismiss' || answer === undefined) {
        this.client.dismissPermissionDialog(request.approvalId);
      } else {
        this.client.resolvePermission(request.approvalId, request.scopeHash, answer);
      }
    } catch {
      try {
        this.client.dismissPermissionDialog(request.approvalId);
      } catch {
        // Already resolved or expired.
      }
    } finally {
      this.scheduleSnapshot();
    }
  }

  private async dispatchQuestionReverseRpc(request: {questionId: string}): Promise<void> {
    try {
      const answers = (await this.invokeReverse('ui.questionPrompt', [request])) as UserAnswers | null | undefined;
      if (answers) this.client.answerQuestion(request.questionId, answers);
      else this.client.dismissQuestion(request.questionId);
    } catch {
      try {
        this.client.dismissQuestion(request.questionId);
      } catch {
        // Already answered or dismissed.
      }
    } finally {
      this.scheduleSnapshot();
    }
  }

  private async dispatchPlanReverseRpc(proposal: unknown): Promise<void> {
    try {
      const resolution = (await this.invokeReverse('ui.planApproval', [proposal])) as
        PlanApprovalResolution | undefined;
      if (resolution) this.client.resolvePlanApproval(resolution);
    } catch {
      // Leave proposal resolution to explicit UI cancel/fallback.
    } finally {
      this.scheduleSnapshot();
    }
  }

  private async handleMessage(message: RemoteClientMessage): Promise<void> {
    if (this.closed) return;
    switch (message.type) {
      case 'hello': {
        if (message.protocolVersion !== REMOTE_IPC_PROTOCOL_VERSION) {
          this.send({
            type: 'hello-error',
            protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
            message: `IPC protocol version mismatch: expected ${REMOTE_IPC_PROTOCOL_VERSION}, received ${message.protocolVersion}.`,
          });
          return;
        }
        try {
          const state = encodeWireValue(buildRemoteSnapshot(this.client));
          if (!this.handshakeDone) {
            this.attachClientSubscriptions();
            this.handshakeDone = true;
          }
          this.send({
            type: 'hello-ack',
            protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
            revision: ++this.revision,
            state,
          });
        } catch (error) {
          this.send({
            type: 'startup-error',
            protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
            error: serializeError(error instanceof CosmewError ? error : new CosmewError('INVALID_INPUT')),
          });
        }
        return;
      }
      case 'set-ui-handlers': {
        this.uiHandlers = {
          permission: Boolean(message.permission),
          question: Boolean(message.question),
          plan: Boolean(message.plan),
        };
        return;
      }
      case 'reverse-result': {
        const pending = this.pendingReverse.get(message.id);
        if (!pending) return;
        this.pendingReverse.delete(message.id);
        pending.resolve(decodeWireValue(message.value));
        return;
      }
      case 'reverse-error': {
        const pending = this.pendingReverse.get(message.id);
        if (!pending) return;
        this.pendingReverse.delete(message.id);
        pending.reject(deserializeError(message.error));
        return;
      }
      case 'cancel': {
        const callControllers = this.activeCalls.get(message.id);
        if (callControllers) {
          for (const controller of callControllers) controller.abort();
        }
        const stream = this.activeStreams.get(message.id);
        if (stream) {
          stream.flush();
          stream.cancelled = true;
          stream.controller.abort();
          void stream.iterator?.return?.().catch(() => undefined);
        }
        return;
      }
      case 'call': {
        await this.handleCall(message);
        return;
      }
      case 'stream-open': {
        await this.handleStreamOpen(message);
        return;
      }
      case 'shutdown': {
        await this.dispose();
        try {
          this.transport.send({type: 'shutdown-ack'});
        } catch {
          // Ignore if parent already closed IPC.
        }
        return;
      }
    }
  }

  private decodeArgs(callId: string, wireArgs: WireValue[]): {args: unknown[]; controllers: AbortController[]} {
    const controllers: AbortController[] = [];
    const args = wireArgs.map(arg =>
      decodeWireValue(arg, {
        onSignal: () => {
          const controller = new AbortController();
          controllers.push(controller);
          return controller.signal;
        },
        onCallback: callbackId => {
          return (...cbArgs: unknown[]) => this.invokeReverse(callbackId, cbArgs);
        },
      }),
    );
    if (controllers.length) this.activeCalls.set(callId, controllers);
    return {args, controllers};
  }

  private async handleCall(message: Extract<RemoteClientMessage, {type: 'call'}>): Promise<void> {
    if (!this.handshakeDone) {
      this.send({type: 'error', id: message.id, error: serializeError(new CosmewError('PROTOCOL'))});
      return;
    }

    if (message.method === 'setScheduledTurnExecutor') {
      try {
        const {args} = this.decodeArgs(message.id, message.args);
        const executor = args[0] as ((...cbArgs: unknown[]) => Promise<unknown>) | undefined;
        if (executor) {
          this.client.setScheduledTurnExecutor(async (job, iteration, signal) => {
            if (signal.aborted) throw new CosmewError('CANCELLED');
            return (await executor(job, iteration)) as {text?: string; costUSD?: number};
          });
        } else {
          this.client.setScheduledTurnExecutor(undefined);
        }
        this.send({type: 'result', id: message.id, value: encodeWireValue(undefined)});
      } catch (error) {
        this.send({type: 'error', id: message.id, error: serializeError(error)});
      }
      return;
    }

    if (message.method === 'setGoalTurnExecutor') {
      try {
        const callback = message.args[0];
        if (
          callback &&
          typeof callback === 'object' &&
          '__cosmewWire' in callback &&
          callback.__cosmewWire === 'callback' &&
          typeof callback.callbackId === 'string'
        ) {
          const target = callback.callbackId;
          this.client.setGoalTurnExecutor(
            async (prompt, context, signal) =>
              (await this.invokeReverse(target, [prompt, context, signal], signal)) as GoalTurnExecutionResult,
          );
        } else if (callback === undefined || decodeWireValue(callback) === undefined) {
          this.client.setGoalTurnExecutor(undefined);
        } else {
          throw new CosmewError('INVALID_INPUT');
        }
        this.send({type: 'result', id: message.id, value: encodeWireValue(undefined)});
      } catch (error) {
        this.send({type: 'error', id: message.id, error: serializeError(error)});
      }
      return;
    }

    const entry = COSMEW_CLIENT_SURFACE[message.method as CosmewClientMethodName];
    if (!entry || !entry.rpcCallable) {
      this.send({type: 'error', id: message.id, error: serializeError(new CosmewError('UNSUPPORTED'))});
      return;
    }

    const fn = (this.client as unknown as Record<string, unknown>)[message.method];
    if (typeof fn !== 'function') {
      this.send({type: 'error', id: message.id, error: serializeError(new CosmewError('UNSUPPORTED'))});
      return;
    }

    const {args} = this.decodeArgs(message.id, message.args);
    try {
      const result = await (fn as (...callArgs: unknown[]) => unknown).apply(this.client, args);
      if (entry.mutatesState || this.snapshotDirty) this.pushSnapshotNow();
      this.send({type: 'result', id: message.id, value: encodeWireValue(result)});
    } catch (error) {
      if (this.snapshotDirty) this.pushSnapshotNow();
      this.send({type: 'error', id: message.id, error: serializeError(error)});
    } finally {
      this.activeCalls.delete(message.id);
    }
  }

  private async handleStreamOpen(message: Extract<RemoteClientMessage, {type: 'stream-open'}>): Promise<void> {
    if (!this.handshakeDone) {
      this.send({type: 'stream-error', id: message.id, error: serializeError(new CosmewError('PROTOCOL'))});
      return;
    }

    const entry = COSMEW_CLIENT_SURFACE[message.method as CosmewClientMethodName];
    if (!entry || entry.category !== 'stream') {
      this.send({type: 'stream-error', id: message.id, error: serializeError(new CosmewError('UNSUPPORTED'))});
      return;
    }

    const controller = new AbortController();
    let seq = 0;
    const active: ActiveStream = {
      controller,
      cancelled: false,
      ...batchStreamDeltas(value =>
        this.send({
          type: 'stream-item',
          id: message.id,
          seq: ++seq,
          value: value.type === 'textDelta' || value.type === 'reasoningDelta' ? value : encodeWireValue(value),
        }),
      ),
    };
    this.activeStreams.set(message.id, active);

    const decodedArgs = message.args.map(arg =>
      decodeWireValue(arg, {
        onSignal: () => controller.signal,
        onCallback:
          callbackId =>
          (...cbArgs: unknown[]) =>
            this.invokeReverse(callbackId, cbArgs),
      }),
    );

    // Ensure `sendMessage(content, options)` always receives the host's AbortSignal so
    // `return()` / `cancel` from the UI immediately aborts the backend turn.
    if (message.method === 'sendMessage') {
      const options =
        decodedArgs[1] && typeof decodedArgs[1] === 'object' ? {...(decodedArgs[1] as Record<string, unknown>)} : {};
      options.signal = controller.signal;
      decodedArgs[1] = options;
    }

    try {
      const fn = (this.client as unknown as Record<string, (...a: unknown[]) => AsyncIterable<ModelEvent>>)[
        message.method
      ]!;
      const iterable = fn.apply(this.client, decodedArgs);
      const iterator = iterable[Symbol.asyncIterator]();
      active.iterator = iterator;

      while (!active.cancelled && !this.closed) {
        const next = await iterator.next();
        if (next.done) break;
        if (active.cancelled || this.closed) {
          await iterator.return?.().catch(() => undefined);
          break;
        }
        active.push(next.value);
      }
      if (!this.closed) {
        active.flush();
        this.pushSnapshotNow();
        this.send({type: 'stream-end', id: message.id});
      }
    } catch (error) {
      if (!this.closed) {
        active.flush();
        this.pushSnapshotNow();
        this.send({type: 'stream-error', id: message.id, error: serializeError(error)});
      }
    } finally {
      this.activeStreams.delete(message.id);
      if (!this.activeStreams.size) this.streamPhase = undefined;
    }
  }

  async dispose(): Promise<void> {
    if (this.closed) return;
    for (const [id, stream] of this.activeStreams) {
      stream.flush();
      this.send({type: 'stream-end', id});
    }
    this.closed = true;
    this.unsubscribeTransport();
    this.unsubscribeDisconnect?.();
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {
        // Best-effort unsubscribe.
      }
    }
    this.unsubscribers.length = 0;
    for (const controllers of this.activeCalls.values()) {
      for (const controller of controllers) controller.abort();
    }
    this.activeCalls.clear();
    for (const stream of this.activeStreams.values()) {
      stream.cancelled = true;
      stream.controller.abort();
      void stream.iterator?.return?.().catch(() => undefined);
    }
    this.activeStreams.clear();
    for (const pending of this.pendingReverse.values()) {
      pending.reject(new CosmewError('CANCELLED'));
    }
    this.pendingReverse.clear();
    try {
      if (this.client.goal?.()?.status === 'active') this.client.pauseGoal('Paused on backend shutdown.');
    } finally {
      await this.options.onShutdown?.();
    }
  }
}
