import {
  isSessionInScope,
  type AppearanceConfig,
  type Attachment,
  type ImageModelStatus,
  type Message,
  type ModelInfo,
} from '@cosmew/contracts';
import type {FutrynClient} from '../../client';
import type {RemoteBackendMessage, RemoteStateSnapshot} from '../protocol';
import {encodeWireValue} from '../wire-codec';
import type {ActiveStream, ClientConnection, CosmewIpcHostOptions} from './types';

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

function emptyImageModelStatus(): ImageModelStatus {
  return {pinned: null, configuredModel: null, fallbackEnabled: false, resolved: null, candidates: []};
}

export function readSnapshotMetadata(client: FutrynClient) {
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

export type SnapshotMetadata = ReturnType<typeof readSnapshotMetadata>;
const SNAPSHOT_METADATA_MS = 500;
const STREAM_CONTEXT_CACHE_MS = 250;
const MAX_SETTLED_PERMISSIONS = 50;
const IPC_ATTACHMENT_STRIP_THRESHOLD_BYTES = 8 * 1024 * 1024;
const SESSION_WIRE_METHODS = new Set(['resumeSession', 'forkSession', 'createSession', 'getSession']);

export function attachmentLabels(attachments: Attachment[]): Attachment[] {
  // This is the transcript display projection. Model context and persistence own the original bytes.
  return attachments.map(({mime, name}) => ({mime, name, data: ''}));
}

export function transcriptView(session: RemoteStateSnapshot['activeSession']): RemoteStateSnapshot['activeSession'] {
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
    imageModelStatus: safeCall(() => client.imageModelStatus(), emptyImageModelStatus()),
    cachedModelsByAccount,
    defaultCachedModels: safeCall(() => client.cachedModels(), []),
    usage: statusDefault.usage,
    context: resolveContext(activeSession?.id),
  };
}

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

export function wireSafeSessionResult(method: string, result: unknown): unknown {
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

export interface HostSnapshotPublisherDeps {
  readonly client: FutrynClient;
  readonly options: CosmewIpcHostOptions;
  isClosed(): boolean;
  hasUi(): boolean;
  clients(): Iterable<ClientConnection>;
  activeStreamCount(): number;
  firstActiveStream(): [string, ActiveStream] | undefined;
  send(connection: ClientConnection, message: RemoteBackendMessage): void;
}

/** Owns host snapshot caching, delta diffing, monotonic revisions, and scheduled microtask pushes. */
export class HostSnapshotPublisher {
  private revision = 0;
  private snapshotMetadata?: {sessionId?: string; expires: number; value: SnapshotMetadata};
  private cachedStreamContext?: {sessionId?: string; expires: number; value: RemoteStateSnapshot['context']};
  private snapshotScheduled = false;
  private snapshotDirty = false;

  constructor(private readonly deps: HostSnapshotPublisherDeps) {}

  isDirty(): boolean {
    return this.snapshotDirty;
  }

  nextRevision(): number {
    return ++this.revision;
  }

  invalidateMetadata(): void {
    this.snapshotMetadata = undefined;
  }

  buildSnapshotObject(refresh = false): RemoteStateSnapshot {
    const state = buildRemoteSnapshot(
      this.deps.client,
      sessionId => {
        const cached = this.snapshotMetadata;
        if (!refresh && cached && cached.sessionId === sessionId && cached.expires > performance.now())
          return cached.value;
        const value = readSnapshotMetadata(this.deps.client);
        this.snapshotMetadata = {sessionId, value, expires: performance.now() + SNAPSHOT_METADATA_MS};
        return value;
      },
      sessionId => {
        if (refresh || this.deps.activeStreamCount() === 0) {
          this.cachedStreamContext = undefined;
          return this.deps.client.context('');
        }
        const cached = this.cachedStreamContext;
        if (cached && cached.sessionId === sessionId && cached.expires > performance.now()) {
          return cached.value;
        }
        const value = this.deps.client.context('');
        this.cachedStreamContext = {sessionId, value, expires: performance.now() + STREAM_CONTEXT_CACHE_MS};
        return value;
      },
    );
    if (this.deps.options.detachOnDisconnect) {
      const [id, stream] = this.deps.firstActiveStream() ?? [];
      state.activeStreamId = id ?? null;
      state.activeStreamPrompt = stream?.prompt ?? null;
      // The SDK can commit the answer while the stream still owns its replay.
      // Publish the pre-stream history until the terminal snapshot hands it back.
      if (stream && state.activeSession && (!stream.history || stream.history.id === state.activeSession.id))
        state.activeSession.messages = stream.history?.messages ?? [];
    }
    return state;
  }

  pushSnapshotNow(refresh = false): void {
    this.snapshotScheduled = false;
    this.snapshotDirty = false;
    if (this.deps.isClosed()) return;
    this.deps.options.onSnapshotChanged?.();
    if (!this.deps.hasUi()) return;

    const next = this.buildSnapshotObject(refresh);
    const keys = Object.keys(next) as (keyof RemoteStateSnapshot)[];
    let revision: number | undefined;
    for (const connection of this.deps.clients()) {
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
      this.deps.send(connection, {type: 'snapshot', revision, state});
    }
  }

  scheduleSnapshot(): void {
    this.snapshotDirty = true;
    if (this.snapshotScheduled || this.deps.isClosed() || (!this.deps.options.detachOnDisconnect && !this.deps.hasUi()))
      return;
    this.snapshotScheduled = true;
    queueMicrotask(() => {
      if (this.snapshotDirty && !this.deps.isClosed()) this.pushSnapshotNow();
      else this.snapshotScheduled = false;
    });
  }
}
