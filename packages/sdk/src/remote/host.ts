import {
  isSessionInScope,
  CosmewError,
  type Attachment,
  sanitizeNotificationText,
  type AppearanceConfig,
  type DesktopNotificationEvent,
  type InteractionEvent,
  type ModelEvent,
  type ModelInfo,
  type Message,
  type PermissionResolutionScope,
  type PlanApprovalResolution,
  type PlanProposal,
  type UserAnswers,
} from '@cosmew/contracts';
import type {FutrynClient, GoalTurnExecutionResult, ReactiveAgentEvent} from '../client';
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
import {IpcFrameTooLargeError} from './unix-socket';
import {backgroundTurnStreams} from './background-turn-stream';
import {COSMEW_CLIENT_SURFACE, type CosmewClientMethodName} from './surface';

const APPEARANCE_KEYS: readonly (keyof AppearanceConfig)[] = [
  'theme',
  'mode',
  'wallpaper',
  'animations',
  'syntaxHighlighting',
  'sidebar',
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

function readSnapshotMetadata(client: FutrynClient) {
  const allSessions = client.listAllSessions();
  return {
    sessions: allSessions.filter(session => isSessionInScope(session, client.workspace())),
    allSessions,
    checkpoints: client.checkpoints(),
    memories: safeCall(() => client.memories(), []),
    lessons: safeCall(() => client.lessons(), []),
    memoryDirectory: safeCall(() => client.memoryDirectory(), null),
    integrations: client.listIntegrations(),
    providerPresets: client.listProviderPresets(),
    limits: client.limits(),
    customThemes: safeCall(() => client.loadCustomThemes(), {themes: [], errors: []}),
  };
}

type SnapshotMetadata = ReturnType<typeof readSnapshotMetadata>;
const SNAPSHOT_METADATA_MS = 500;
const MAX_SETTLED_PERMISSIONS = 50;

function attachmentLabels(attachments: Attachment[]): Attachment[] {
  // This is the transcript display projection. Model context and persistence own the original bytes.
  return attachments.map(({mime, name}) => ({mime, name, data: ''}));
}

function transcriptView(session: RemoteStateSnapshot['activeSession']): RemoteStateSnapshot['activeSession'] {
  if (!session) return session;
  let display: Message[] | undefined;
  session.messages.forEach((message, index) => {
    if (!message.attachments?.length) return;
    display ??= session.messages.slice();
    display[index] = {...message, attachments: attachmentLabels(message.attachments)};
  });
  return display ? {...session, messages: display} : session;
}

function recentPermissions(permissions: RemoteStateSnapshot['permissions']) {
  let settled = 0;
  return permissions.filter(permission => permission.status === 'pending' || ++settled <= MAX_SETTLED_PERMISSIONS);
}

/** Captures every synchronous getter needed by `RemoteCosmewClient` into one wire-safe snapshot. */
export function buildRemoteSnapshot(
  client: FutrynClient,
  metadata: (sessionId?: string) => SnapshotMetadata = () => readSnapshotMetadata(client),
  resolveContext: (sessionId?: string) => RemoteStateSnapshot['context'] = () => client.context(''),
): RemoteStateSnapshot {
  const accounts = safeCall(() => client.listAccounts(), []);
  const cachedModelsByAccount: Record<string, ModelInfo[]> = {};
  for (const account of accounts) {
    cachedModelsByAccount[account.id] = safeCall(() => client.cachedModels(account.id), []);
  }
  const appearanceSources = {} as Record<keyof AppearanceConfig, 'default' | 'user' | 'workspace'>;
  for (const key of APPEARANCE_KEYS) {
    appearanceSources[key] = safeCall(() => client.appearanceSource(key), 'default');
  }
  const workspace = client.workspace();
  const activeSession = client.activeSession();
  const statusDefault = client.status(false);
  const subagents = client.subagents();
  return {
    ...metadata(activeSession?.id),
    workspace,
    statusDefault,
    statusProject: client.status(true),
    appearanceProject: client.getAppearance(true),
    appearanceGlobal: client.getAppearance(false),
    appearanceSources,
    appearanceNotices: client.appearanceNotices(),
    editorMode: client.editorMode(),
    userPreferences: client.userPreferences(),
    onboardingState: client.onboardingState(),
    mode: client.mode(),
    permissionMode: client.permissionMode(),
    initialPermissionMode: client.initialPermissionMode(),
    permissionRules: client.permissionRules(),
    permissionSettings: client.permissionSettings(),
    permissions: recentPermissions(client.listPermissions()),
    pendingPermissions: client.listPendingPermissions(),
    toolGrants: client.listToolGrants(),
    toolsEnabled: client.toolsEnabled(),
    workspaceTrusted: client.workspaceTrusted(),
    turnBudget: client.turnBudget(),
    defaultTurnBudget: client.defaultTurnBudget(),
    additionalInstructions: client.additionalInstructions(),
    currentTurnId: client.currentTurnId(),
    isSending: client.isSending(),
    activeSession: transcriptView(activeSession),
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
    subagents,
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
    projectContext: client.projectContext(),
    mcpStatus: client.mcpStatus(),
    mcpServers: client.mcpServers(),
    mcpPrompts: client.mcpPrompts(),
    providers: client.listProviders(),
    accounts,
    recentModels: safeCall(() => client.recentModels(), []),
    cachedModelsByAccount,
    defaultCachedModels: safeCall(() => client.cachedModels(), []),
    usage: statusDefault.usage,
    context: resolveContext(activeSession?.id),
  };
}

const STREAM_CONTEXT_CACHE_MS = 250;
const IPC_ATTACHMENT_STRIP_THRESHOLD_BYTES = 8 * 1024 * 1024;
const SESSION_WIRE_METHODS = new Set(['resumeSession', 'forkSession', 'createSession', 'getSession']);

function stripLargeAttachmentsFromMessages(messages: readonly Message[]): Message[] | undefined {
  let estimatedBytes = 0;
  for (const msg of messages) {
    if (!msg.attachments?.length) continue;
    for (const att of msg.attachments) estimatedBytes += att.data.length;
    if (estimatedBytes > IPC_ATTACHMENT_STRIP_THRESHOLD_BYTES) break;
  }
  if (estimatedBytes <= IPC_ATTACHMENT_STRIP_THRESHOLD_BYTES) return undefined;
  return messages.map(msg =>
    msg.attachments?.length ? {...msg, attachments: attachmentLabels(msg.attachments)} : msg,
  );
}

function wireSafeSessionResult(method: string, result: unknown): unknown {
  if (!SESSION_WIRE_METHODS.has(method) || !result || typeof result !== 'object') return result;
  const record = result as {messages?: Message[]; recovery?: {messages?: Message[]}};
  const strippedMessages = Array.isArray(record.messages)
    ? stripLargeAttachmentsFromMessages(record.messages)
    : undefined;
  const strippedRecovery =
    record.recovery && Array.isArray(record.recovery.messages)
      ? stripLargeAttachmentsFromMessages(record.recovery.messages)
      : undefined;
  if (!strippedMessages && !strippedRecovery) return result;
  return {
    ...record,
    ...(strippedMessages ? {messages: strippedMessages} : {}),
    ...(strippedRecovery ? {recovery: {...record.recovery, messages: strippedRecovery}} : {}),
  };
}

export interface CosmewIpcHostOptions {
  onShutdown?: (options?: {timeoutMs?: number}) => Promise<void> | void;
  detachOnDisconnect?: boolean;
  onClientsChanged?: (count: number) => void;
  onSnapshotChanged?: () => void;
  isBusy?: () => boolean;
  onIdleProtocolMismatch?: () => void;
  redactPrompt?: (prompt: string) => string;
  onBackgroundNotification?: (notification: DesktopNotificationEvent) => void;
}

type UiHandlers = {permission: boolean; question: boolean; plan: boolean};
type StreamItem = Extract<RemoteBackendMessage, {type: 'stream-item'}>;

interface ClientConnection {
  id: number;
  transport: RemoteHostTransport;
  handshakeDone: boolean;
  lastState?: RemoteStateSnapshot;
  focused?: boolean;
  uiHandlers: UiHandlers;
  attachedStreams: Set<string>;
}

interface PendingReverseCall {
  connection: ClientConnection;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface ActiveStream {
  history: ReturnType<FutrynClient['activeSession']>;
  prompt: string | null;
  replay: Map<StreamItem, number>;
  replayBytes: number;
  controller: AbortController;
  cancelled: boolean;
  iterator?: AsyncIterator<ModelEvent>;
  push(event: ModelEvent): void;
  flush(): void;
}

type StreamDelta = Extract<ModelEvent, {type: 'textDelta' | 'reasoningDelta'}>;
const STREAM_DELTA_INTERVAL_MS = 50;
const MAX_BUFFER_EVENTS = 2_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;

function saveReplay(stream: ActiveStream, item: StreamItem): void {
  const bytes = Buffer.byteLength(JSON.stringify(item));
  stream.replay.set(item, bytes);
  stream.replayBytes += bytes;
  for (const [oldest, size] of stream.replay) {
    if (stream.replay.size <= MAX_BUFFER_EVENTS && stream.replayBytes <= MAX_BUFFER_BYTES) break;
    stream.replay.delete(oldest);
    stream.replayBytes -= size;
  }
}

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
  private closed = false;
  private revision = 0;
  private eventSeq = 0;
  private reverseSeq = 0;
  private connectionSeq = 0;
  private snapshotMetadata?: {sessionId?: string; expires: number; value: SnapshotMetadata};
  private cachedStreamContext?: {sessionId?: string; expires: number; value: RemoteStateSnapshot['context']};
  private snapshotScheduled = false;
  private snapshotDirty = false;
  private subscribed = false;
  private streamPhase?: {kind: 'streaming' | 'reasoning'; detail?: string};
  private readonly unsubscribers: (() => void)[] = [];
  private readonly clients = new Map<ClientConnection, () => void>();
  private readonly activeCalls = new Map<string, AbortController[]>();
  private readonly activeStreams = new Map<string, ActiveStream>();
  private readonly pendingReverse = new Map<string, PendingReverseCall>();

  constructor(
    private readonly client: FutrynClient,
    transport?: RemoteHostTransport,
    private readonly options: CosmewIpcHostOptions = {},
  ) {
    if (options.detachOnDisconnect) {
      this.attachClientSubscriptions();
      backgroundTurnStreams.set(client, (prompt, signal) => this.streamBackgroundTurn(prompt, signal));
      this.unsubscribers.push(() => backgroundTurnStreams.delete(client));
    }
    if (transport) this.attachTransport(transport);
    this.unsubscribers.push(
      this.client.onDesktopNotification(notification => {
        if (this.closed) return;
        const focused = [...this.clients.keys()].some(client => client.handshakeDone && client.focused);
        if (this.hasUi()) {
          this.flushStreams();
          this.broadcast({
            type: 'event',
            seq: ++this.eventSeq,
            event: {type: 'notification', notification},
          });
        }
        if (!focused) this.options.onBackgroundNotification?.(notification);
      }),
    );
  }

  attachTransport(transport: RemoteHostTransport): () => void {
    if (this.closed) {
      transport.close?.();
      return () => {};
    }
    const connection: ClientConnection = {
      id: ++this.connectionSeq,
      transport,
      handshakeDone: false,
      uiHandlers: {permission: false, question: false, plan: false},
      attachedStreams: new Set(),
    };
    let unsubscribeDisconnect: (() => void) | undefined;
    const unsubscribeMessage = transport.onMessage(message => {
      void this.handleMessage(connection, message).catch(() => {
        disconnect();
        transport.close?.();
      });
    });
    const disconnect = () => {
      if (!this.clients.delete(connection)) return;
      if (!this.hasUi()) this.snapshotMetadata = undefined;
      unsubscribeMessage();
      unsubscribeDisconnect?.();
      if (!this.options.detachOnDisconnect) {
        void this.dispose();
        return;
      }
      const prefix = `${connection.id}:`;
      for (const [key, controllers] of this.activeCalls) {
        if (!key.startsWith(prefix)) continue;
        this.activeCalls.delete(key);
        for (const controller of controllers) controller.abort();
      }
      for (const [id, pending] of this.pendingReverse) {
        if (pending.connection !== connection) continue;
        this.pendingReverse.delete(id);
        pending.reject(new CosmewError('CANCELLED'));
      }
      this.options.onClientsChanged?.(this.clients.size);
    };
    this.clients.set(connection, disconnect);
    unsubscribeDisconnect = transport.onDisconnect?.(disconnect);
    this.options.onClientsChanged?.(this.clients.size);
    return disconnect;
  }

  private hasUi(): boolean {
    return [...this.clients.keys()].some(client => client.handshakeDone);
  }

  private send(connection: ClientConnection, message: RemoteBackendMessage): void {
    if (this.closed || !this.clients.has(connection)) return;
    try {
      connection.transport.send(message);
    } catch (error) {
      if (error instanceof IpcFrameTooLargeError) {
        if (message.type === 'hello-ack' || message.type === 'result') throw error;
        if (message.type === 'stream-item') {
          connection.attachedStreams.delete(message.id);
          this.send(connection, {type: 'stream-error', id: message.id, error: serializeError(error)});
          return;
        }
        connection.transport.close?.();
      }
      this.clients.get(connection)?.();
    }
  }

  private broadcast(message: RemoteBackendMessage): void {
    for (const connection of this.clients.keys()) {
      if (connection.handshakeDone) this.send(connection, message);
    }
  }

  private buildSnapshotObject(refresh = false): RemoteStateSnapshot {
    const state = buildRemoteSnapshot(
      this.client,
      sessionId => {
        const cached = this.snapshotMetadata;
        if (!refresh && cached && cached.sessionId === sessionId && cached.expires > performance.now())
          return cached.value;
        const value = readSnapshotMetadata(this.client);
        this.snapshotMetadata = {sessionId, value, expires: performance.now() + SNAPSHOT_METADATA_MS};
        return value;
      },
      sessionId => {
        if (refresh || this.activeStreams.size === 0) {
          this.cachedStreamContext = undefined;
          return this.client.context('');
        }
        const cached = this.cachedStreamContext;
        if (cached && cached.sessionId === sessionId && cached.expires > performance.now()) {
          return cached.value;
        }
        const value = this.client.context('');
        this.cachedStreamContext = {sessionId, value, expires: performance.now() + STREAM_CONTEXT_CACHE_MS};
        return value;
      },
    );
    if (this.options.detachOnDisconnect) {
      const [id, stream] = this.activeStreams.entries().next().value ?? [];
      state.activeStreamId = id ?? null;
      state.activeStreamPrompt = stream?.prompt ?? null;
      // The SDK can commit the answer while the stream still owns its replay.
      // Publish the pre-stream history until the terminal snapshot hands it back.
      if (stream && state.activeSession && (!stream.history || stream.history.id === state.activeSession.id))
        state.activeSession.messages = stream.history?.messages ?? [];
    }
    return state;
  }

  private pushSnapshotNow(refresh = false): void {
    this.snapshotScheduled = false;
    this.snapshotDirty = false;
    if (this.closed) return;
    this.options.onSnapshotChanged?.();
    if (!this.hasUi()) return;

    const next = this.buildSnapshotObject(refresh);
    const keys = Object.keys(next) as (keyof RemoteStateSnapshot)[];
    let revision: number | undefined;
    for (const connection of this.clients.keys()) {
      if (!connection.handshakeDone) continue;
      const previous = connection.lastState;
      const delta: Partial<RemoteStateSnapshot> = previous ? {} : next;
      const compare = <K extends keyof RemoteStateSnapshot>(key: K) => {
        if (previous && !Bun.deepEquals(previous[key], next[key], true)) delta[key] = next[key];
      };
      if (previous) keys.forEach(compare);
      const entries = Object.entries(delta);
      if (entries.length === 0) continue;

      // Encode each field so an explicit undefined clears its prior value on the client.
      const state = Object.fromEntries(entries.map(([key, value]) => [key, encodeWireValue(value)]));
      // Snapshot getters can expose nested mutable values. Copy only the fields we publish.
      connection.lastState = previous ? {...previous, ...structuredClone(delta)} : structuredClone(next);
      revision ??= ++this.revision;
      this.send(connection, {type: 'snapshot', revision, state});
    }
  }

  private scheduleSnapshot(): void {
    this.snapshotDirty = true;
    if (this.snapshotScheduled || this.closed || (!this.options.detachOnDisconnect && !this.hasUi())) return;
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
    if (!this.hasUi() || this.closed) return;
    this.flushStreams();
    this.broadcast({
      type: 'event',
      seq: ++this.eventSeq,
      channel,
      payload: encodeWireValue(payload),
    });
  }

  private handleReactiveEvent(event: ReactiveAgentEvent): void {
    const {kind, detail} = event;
    if (
      (detail === 'state-changed' && !this.activeStreams.size) ||
      kind === 'memory.extracted' ||
      kind === 'lesson.learned'
    )
      this.snapshotMetadata = undefined;
    const deltaPhase = (kind === 'streaming' || kind === 'reasoning') && detail !== 'state-changed';
    // The stream itself carries each fragment. A repeated activity label has
    // no new state for the TUI and must not interrupt a pending text batch.
    if (deltaPhase && this.activeStreams.size) {
      if (this.streamPhase?.kind === kind && this.streamPhase.detail === detail) return;
      this.streamPhase = {kind, detail};
    } else this.streamPhase = undefined;
    this.emitEvent('reactive', event);
    if (!deltaPhase) this.scheduleSnapshot();
  }

  private handleInteractionEvent(event: InteractionEvent): void {
    this.emitEvent('interaction', event);
    this.scheduleSnapshot();
    // Detached UIs resolve the backend's pending snapshot entries directly.
    // Their socket lifetime does not own any approval or question.
    if (this.options.detachOnDisconnect) return;
    for (const connection of this.clients.keys()) {
      if (event.type === 'permission.requested' && connection.uiHandlers.permission) {
        void this.dispatchPermissionReverseRpc(connection, event.request);
        break;
      }
      if (event.type === 'question.asked' && connection.uiHandlers.question) {
        void this.dispatchQuestionReverseRpc(connection, event.request);
        break;
      }
    }
  }

  private handlePlanProposed(proposal: PlanProposal): void {
    this.emitEvent('plan.proposed', proposal);
    this.scheduleSnapshot();
    if (this.options.detachOnDisconnect) return;
    const connection = [...this.clients.keys()].find(client => client.uiHandlers.plan);
    if (connection) void this.dispatchPlanReverseRpc(connection, proposal);
  }

  private attachClientSubscriptions(): void {
    if (this.subscribed) return;
    this.subscribed = true;
    const forward =
      (channel: RemoteEventChannel, snapshot = true, mapPayload?: () => unknown) =>
      (payload: unknown) => {
        this.emitEvent(channel, mapPayload ? mapPayload() : payload);
        if (snapshot) this.scheduleSnapshot();
      };
    const bindings: [keyof FutrynClient, (payload: never) => void][] = [
      ['onReactiveEvent', event => this.handleReactiveEvent(event)],
      ['onInteractionEvent', event => this.handleInteractionEvent(event)],
      ['onPlanProposed', proposal => this.handlePlanProposed(proposal)],
      ['onSubagentNotice', forward('subagent.notice')],
      ['onBackgroundTaskEvent', forward('background.task')],
      ['onHookRan', forward('hook.ran', false)],
      ['observeScheduledJobs', forward('scheduled.job')],
      ['observeGoal', forward('goal')],
      ['subscribeEditorMode', forward('editor.mode', true, () => this.client.editorMode())],
    ];
    for (const [method, listener] of bindings) {
      const subscribe = this.client[method] as ((cb: (payload: never) => void) => () => void) | undefined;
      if (typeof subscribe === 'function') this.unsubscribers.push(subscribe.call(this.client, listener));
    }
  }

  private invokeReverse(
    connection: ClientConnection,
    target: string,
    args: unknown[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.closed || !this.clients.has(connection) || !connection.handshakeDone || signal?.aborted) {
      return Promise.reject(new CosmewError('CANCELLED'));
    }
    this.flushStreams();
    const id = `rev-${++this.reverseSeq}`;
    const abort = () => {
      const pending = this.pendingReverse.get(id);
      if (!pending) return;
      this.pendingReverse.delete(id);
      this.send(connection, {type: 'reverse-cancel', id});
      pending.reject(new CosmewError('CANCELLED'));
    };
    return new Promise((resolve, reject) => {
      this.pendingReverse.set(id, {connection, resolve, reject});
      signal?.addEventListener('abort', abort, {once: true});
      this.send(connection, {
        type: 'reverse-call',
        id,
        target,
        args: args.map(arg => encodeWireValue(arg, {onSignal: () => id})),
      });
    }).finally(() => signal?.removeEventListener('abort', abort));
  }

  private async dispatchPermissionReverseRpc(
    connection: ClientConnection,
    request: {approvalId: string; scopeHash: string},
  ): Promise<void> {
    try {
      const answer = (await this.invokeReverse(connection, 'ui.permissionPrompt', [request])) as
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

  private async dispatchQuestionReverseRpc(connection: ClientConnection, request: {questionId: string}): Promise<void> {
    try {
      const answers = (await this.invokeReverse(connection, 'ui.questionPrompt', [request])) as
        UserAnswers | null | undefined;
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

  private async dispatchPlanReverseRpc(connection: ClientConnection, proposal: unknown): Promise<void> {
    try {
      const resolution = (await this.invokeReverse(connection, 'ui.planApproval', [proposal])) as
        PlanApprovalResolution | undefined;
      if (resolution) this.client.resolvePlanApproval(resolution);
    } catch {
      // Leave proposal resolution to explicit UI cancel/fallback.
    } finally {
      this.scheduleSnapshot();
    }
  }

  private async handleMessage(connection: ClientConnection, message: RemoteClientMessage): Promise<void> {
    if (this.closed || (!connection.handshakeDone && message.type !== 'hello')) return;
    switch (message.type) {
      case 'hello': {
        if (message.protocolVersion !== REMOTE_IPC_PROTOCOL_VERSION) {
          if (
            message.restartWhenIdle &&
            this.clients.size === 1 &&
            !this.busy() &&
            this.options.onIdleProtocolMismatch
          ) {
            this.options.onIdleProtocolMismatch();
            return;
          }
          this.send(connection, {
            type: 'hello-error',
            protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
            message: `IPC protocol version mismatch: expected ${REMOTE_IPC_PROTOCOL_VERSION}, received ${message.protocolVersion}.`,
          });
          return;
        }
        try {
          const snapshot = this.buildSnapshotObject(true);
          const state = encodeWireValue(snapshot);
          connection.lastState = structuredClone(snapshot);
          this.attachClientSubscriptions();
          connection.handshakeDone = true;
          this.send(connection, {
            type: 'hello-ack',
            protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
            revision: ++this.revision,
            state,
          });
        } catch (error) {
          this.send(connection, {
            type: 'startup-error',
            protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
            error: serializeError(
              error instanceof CosmewError || error instanceof IpcFrameTooLargeError
                ? error
                : new CosmewError('INVALID_INPUT'),
            ),
          });
        }
        return;
      }
      case 'client-focus': {
        if (typeof message.focused === 'boolean') connection.focused = message.focused;
        return;
      }
      case 'set-ui-handlers': {
        connection.uiHandlers = {
          permission: Boolean(message.permission),
          question: Boolean(message.question),
          plan: Boolean(message.plan),
        };
        return;
      }
      case 'reverse-result': {
        const pending = this.pendingReverse.get(message.id);
        if (pending?.connection !== connection) return;
        this.pendingReverse.delete(message.id);
        pending.resolve(decodeWireValue(message.value));
        return;
      }
      case 'reverse-error': {
        const pending = this.pendingReverse.get(message.id);
        if (pending?.connection !== connection) return;
        this.pendingReverse.delete(message.id);
        pending.reject(deserializeError(message.error));
        return;
      }
      case 'stream-attach': {
        const stream = this.activeStreams.get(message.id);
        if (connection.attachedStreams.has(message.id)) return;
        if (!this.options.detachOnDisconnect || !stream) {
          this.send(connection, {type: 'stream-end', id: message.id});
          return;
        }
        stream.flush();
        for (const item of stream.replay.keys()) this.send(connection, item);
        connection.attachedStreams.add(message.id);
        return;
      }
      case 'stream-detach': {
        if (this.options.detachOnDisconnect) connection.attachedStreams.delete(message.id);
        return;
      }
      case 'cancel': {
        const callControllers = this.activeCalls.get(this.callKey(connection, message.id));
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
        await this.handleCall(connection, message);
        return;
      }
      case 'stream-open': {
        await this.handleStreamOpen(connection, message);
        return;
      }
      case 'shutdown': {
        if (!this.options.detachOnDisconnect || (this.clients.size === 1 && !this.busy())) {
          await this.dispose(message.timeoutMs);
        }
        try {
          connection.transport.send({type: 'shutdown-ack'});
        } catch {
          // Ignore if parent already closed IPC.
        }
        return;
      }
    }
  }

  private busy(): boolean {
    return this.activeStreams.size > 0 || this.activeCalls.size > 0 || this.options.isBusy?.() === true;
  }

  private callKey(connection: ClientConnection, id: string): string {
    return `${connection.id}:${id}`;
  }

  private decodeArgs(
    connection: ClientConnection,
    callId: string,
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
          return (...cbArgs: unknown[]) => this.invokeReverse(connection, callbackId, cbArgs);
        },
      }),
    );
    if (controllers.length) this.activeCalls.set(this.callKey(connection, callId), controllers);
    return {args, controllers};
  }

  private async handleCall(
    connection: ClientConnection,
    message: Extract<RemoteClientMessage, {type: 'call'}>,
  ): Promise<void> {
    if (
      this.options.detachOnDisconnect &&
      (message.method === 'setScheduledTurnExecutor' || message.method === 'setGoalTurnExecutor')
    ) {
      this.send(connection, {type: 'error', id: message.id, error: serializeError(new CosmewError('UNSUPPORTED'))});
      return;
    }

    if (message.method === 'setScheduledTurnExecutor') {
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
          this.client.setScheduledTurnExecutor(
            async (job, iteration, signal) =>
              (await this.invokeReverse(connection, target, [job, iteration, signal], signal)) as {
                text?: string;
                costUSD?: number;
              },
          );
        } else if (callback === undefined || decodeWireValue(callback) === undefined) {
          this.client.setScheduledTurnExecutor(undefined);
        } else {
          throw new CosmewError('INVALID_INPUT');
        }
        this.send(connection, {type: 'result', id: message.id, value: encodeWireValue(undefined)});
      } catch (error) {
        this.send(connection, {type: 'error', id: message.id, error: serializeError(error)});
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
              (await this.invokeReverse(
                connection,
                target,
                [prompt, context, signal],
                signal,
              )) as GoalTurnExecutionResult,
          );
        } else if (callback === undefined || decodeWireValue(callback) === undefined) {
          this.client.setGoalTurnExecutor(undefined);
        } else {
          throw new CosmewError('INVALID_INPUT');
        }
        this.send(connection, {type: 'result', id: message.id, value: encodeWireValue(undefined)});
      } catch (error) {
        this.send(connection, {type: 'error', id: message.id, error: serializeError(error)});
      }
      return;
    }

    const entry = COSMEW_CLIENT_SURFACE[message.method as CosmewClientMethodName];
    if (!entry || !entry.rpcCallable) {
      this.send(connection, {type: 'error', id: message.id, error: serializeError(new CosmewError('UNSUPPORTED'))});
      return;
    }

    const fn = (this.client as unknown as Record<string, unknown>)[message.method];
    if (typeof fn !== 'function') {
      this.send(connection, {type: 'error', id: message.id, error: serializeError(new CosmewError('UNSUPPORTED'))});
      return;
    }

    const {args} = this.decodeArgs(connection, message.id, message.args);
    try {
      const result = await (fn as (...callArgs: unknown[]) => unknown).apply(this.client, args);
      if (entry.mutatesState || this.snapshotDirty) this.pushSnapshotNow(entry.mutatesState);
      const wireResult = wireSafeSessionResult(message.method, result);
      this.send(connection, {type: 'result', id: message.id, value: encodeWireValue(wireResult)});
    } catch (error) {
      if (this.snapshotDirty) this.pushSnapshotNow();
      this.send(connection, {type: 'error', id: message.id, error: serializeError(error)});
    } finally {
      this.activeCalls.delete(this.callKey(connection, message.id));
    }
  }

  private sendStream(message: Extract<RemoteBackendMessage, {type: 'stream-item' | 'stream-end' | 'stream-error'}>) {
    for (const connection of this.clients.keys()) {
      if (!connection.attachedStreams.has(message.id)) continue;
      if (message.type !== 'stream-item') connection.attachedStreams.delete(message.id);
      this.send(connection, message);
    }
  }

  private async handleStreamOpen(
    connection: ClientConnection,
    message: Extract<RemoteClientMessage, {type: 'stream-open'}>,
  ): Promise<void> {
    const {id} = message;
    const entry = COSMEW_CLIENT_SURFACE[message.method as CosmewClientMethodName];
    if (!entry || entry.category !== 'stream') {
      this.send(connection, {type: 'stream-error', id, error: serializeError(new CosmewError('UNSUPPORTED'))});
      return;
    }
    if (this.activeStreams.has(id)) return;
    if (this.options.detachOnDisconnect && this.activeStreams.size) {
      this.send(connection, {type: 'stream-error', id, error: serializeError(new CosmewError('POLICY'))});
      return;
    }

    const controller = new AbortController();
    const decodedArgs = message.args.map(arg =>
      decodeWireValue(arg, {
        onSignal: () => controller.signal,
        onCallback:
          callbackId =>
          (...cbArgs: unknown[]) =>
            this.invokeReverse(connection, callbackId, cbArgs),
      }),
    );
    const [prompt, rawOptions] = decodedArgs;
    if (typeof prompt !== 'string') {
      this.send(connection, {type: 'stream-error', id, error: serializeError(new CosmewError('INVALID_INPUT'))});
      return;
    }
    const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
    const active = this.beginStream(id, prompt, controller);
    connection.attachedStreams.add(id);
    try {
      for await (const _event of this.forwardStream(
        id,
        active,
        this.client.sendMessage(prompt, {
          ...options,
          signal: controller.signal,
        }),
      )) {
        // The backend owns the iterator. Events are published by forwardStream.
      }
    } catch {
      // The error was already delivered to stream subscribers.
    }
  }

  private async *streamBackgroundTurn(prompt: string, signal: AbortSignal): AsyncIterable<ModelEvent> {
    if (this.closed || signal.aborted) throw new CosmewError('CANCELLED');
    if (this.activeStreams.size) throw new CosmewError('POLICY');
    const id = `stream-${crypto.randomUUID()}`;
    const controller = new AbortController();
    const active = this.beginStream(id, prompt, controller);
    yield* this.forwardStream(
      id,
      active,
      this.client.sendMessage(prompt, {
        signal: AbortSignal.any([signal, controller.signal]),
      }),
    );
  }

  private beginStream(id: string, prompt: string, controller: AbortController): ActiveStream {
    let seq = 0;
    const session = this.options.detachOnDisconnect ? this.client.activeSession() : null;
    const active: ActiveStream = {
      history: transcriptView(session),
      controller,
      cancelled: false,
      prompt: this.options.detachOnDisconnect
        ? sanitizeNotificationText(this.options.redactPrompt?.(prompt) ?? prompt, 512)
        : null,
      replay: new Map(),
      replayBytes: 0,
      ...batchStreamDeltas(event => {
        const value =
          event.type === 'toolResult' && event.result.attachments?.length
            ? {...event, result: {...event.result, attachments: attachmentLabels(event.result.attachments)}}
            : event;
        const item: StreamItem = {
          type: 'stream-item',
          id,
          seq: ++seq,
          value: value.type === 'textDelta' || value.type === 'reasoningDelta' ? value : encodeWireValue(value),
        };
        if (this.options.detachOnDisconnect) saveReplay(active, item);
        this.sendStream(item);
      }),
    };
    this.activeStreams.set(id, active);
    if (this.options.detachOnDisconnect) this.scheduleSnapshot();
    return active;
  }

  private async *forwardStream(
    id: string,
    active: ActiveStream,
    iterable: AsyncIterable<ModelEvent>,
  ): AsyncIterable<ModelEvent> {
    let terminal: Extract<RemoteBackendMessage, {type: 'stream-end' | 'stream-error'}> = {type: 'stream-end', id};
    let exhausted = false;
    try {
      const iterator = iterable[Symbol.asyncIterator]();
      active.iterator = iterator;
      while (!active.cancelled && !this.closed) {
        const next = await iterator.next();
        if (next.done) {
          exhausted = true;
          break;
        }
        if (active.cancelled || this.closed) break;
        active.push(next.value);
        yield next.value;
      }
    } catch (error) {
      terminal = {type: 'stream-error', id, error: serializeError(error)};
      throw error;
    } finally {
      if (!exhausted && active.iterator) {
        active.controller.abort();
        await active.iterator.return?.().catch(() => undefined);
      }
      this.finishStream(id, active, terminal);
    }
  }

  private finishStream(
    id: string,
    stream: ActiveStream,
    message: Extract<RemoteBackendMessage, {type: 'stream-end' | 'stream-error'}>,
  ): void {
    if (this.closed) return;
    stream.flush();
    this.activeStreams.delete(id);
    if (!this.activeStreams.size) this.streamPhase = undefined;
    this.pushSnapshotNow(true);
    this.sendStream(message);
  }

  async dispose(timeoutMs?: number): Promise<void> {
    if (this.closed) return;
    for (const [id, stream] of this.activeStreams) {
      stream.flush();
      this.sendStream({type: 'stream-end', id});
    }
    this.closed = true;
    for (const disconnect of this.clients.values()) disconnect();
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
    const stops = [];
    for (const stream of this.activeStreams.values()) {
      stream.cancelled = true;
      stream.controller.abort();
      if (stream.iterator?.return) stops.push(stream.iterator.return());
    }
    this.activeStreams.clear();
    for (const pending of this.pendingReverse.values()) {
      pending.reject(new CosmewError('CANCELLED'));
    }
    this.pendingReverse.clear();
    const settled = Promise.allSettled(stops);
    if (this.options.detachOnDisconnect && stops.length) {
      await new Promise<void>(resolve => {
        const timeout = setTimeout(resolve, 350);
        void settled.then(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }
    try {
      if (this.client.goal?.()?.status === 'active') this.client.pauseGoal('Paused on backend shutdown.');
    } finally {
      await this.options.onShutdown?.(timeoutMs === undefined ? undefined : {timeoutMs});
    }
  }
}
