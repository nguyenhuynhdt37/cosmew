import type {
  Account,
  AgentTypesReport,
  AppearanceConfig,
  BackgroundTask,
  CheckpointView,
  DesktopNotificationEvent,
  GoalView,
  HooksSnapshot,
  ImageModelStatus,
  Integration,
  Lesson,
  McpPromptView,
  McpServersSnapshot,
  MemoryInfo,
  Message,
  ModelInfo,
  PendingQuestion,
  PermissionMode,
  PermissionPromptRequest,
  PermissionRuleSet,
  PermissionSettingsSnapshot,
  PlanProposal,
  PlanState,
  PluginSnapshot,
  ProjectContextReport,
  Provider,
  ScheduledJobView,
  Selection,
  SessionSummary,
  SkillsReport,
  SubagentSummaryView,
  ThemeManifest,
  TurnBudget,
  VoiceStatus,
  WebSearchStatus,
} from '@cosmew/contracts';
import type {CosmewClient} from '../client';
import type {
  AgentMode,
  BackendCapabilitiesReport,
  EditorMode,
  ImageAttachmentView,
  McpStatusReport,
  ReactiveAgentEvent,
  UserPreferences,
} from '../domains/types/client-types';
import type {AccountLimits} from '../limits';
import type {SerializedError} from './errors';
import type {WireValue} from './wire-codec';

/** Giao thức IPC có phiên bản giữa UI (`RemoteCosmewClient`) và tiến trình con backend (ADR 0129 §2.2). */
export const REMOTE_IPC_PROTOCOL_VERSION = 6 as const;

export type RemoteEventChannel =
  | 'reactive'
  | 'interaction'
  | 'plan.proposed'
  | 'subagent.notice'
  | 'background.task'
  | 'hook.ran'
  | 'scheduled.job'
  | 'goal'
  | 'editor.mode';

export interface BackendExitedEvent {
  exitCode: number | null;
  signalCode: string | null;
  reason: string;
}

/**
 * Snapshot trạng thái do backend đẩy xuống sau mỗi lần đổi trạng thái để các getter
 * đồng bộ trên `RemoteCosmewClient` trả dữ liệu mới, nhất quán mà không chặn IPC.
 */
export interface RemoteStateSnapshot {
  activeStreamId?: string | null;
  activeStreamPrompt?: string | null;
  workspace: string;
  statusDefault: ReturnType<CosmewClient['status']>;
  statusProject: ReturnType<CosmewClient['status']>;
  appearanceProject: AppearanceConfig;
  appearanceGlobal: AppearanceConfig;
  appearanceSources: Record<keyof AppearanceConfig, 'default' | 'user' | 'workspace'>;
  appearanceNotices: readonly string[];
  editorMode: EditorMode;
  userPreferences: UserPreferences;
  onboardingState: ReturnType<CosmewClient['onboardingState']>;
  mode: AgentMode;
  permissionMode: PermissionMode;
  initialPermissionMode: PermissionMode;
  permissionRules: PermissionRuleSet;
  permissionSettings: PermissionSettingsSnapshot;
  permissions: PermissionPromptRequest[];
  pendingPermissions: PermissionPromptRequest[];
  toolGrants: string[];
  toolsEnabled: boolean;
  workspaceTrusted: boolean;
  turnBudget: TurnBudget | undefined;
  defaultTurnBudget: {value: TurnBudget | undefined; source: 'default' | 'user'};
  additionalInstructions: string | undefined;
  currentTurnId: string | undefined;
  isSending: boolean;
  activeSession: {id: string; selection: Selection; messages: Message[]} | null;
  sessions: SessionSummary[];
  /** Mọi session của các dự án (có đặt `scope`/`workspace`); `sessions` là tập con tiếp tục được. */
  allSessions: SessionSummary[];
  checkpoints: CheckpointView[];
  imageAttachments: ImageAttachmentView[];
  queuedMessages: readonly string[];
  queuedInput: readonly {steerId: string; content: string}[];
  currentReactiveEvent: ReactiveAgentEvent;
  capabilities: BackendCapabilitiesReport;
  availableTools: string[];
  plan: PlanState | null;
  pendingPlanApproval: PlanProposal | null;
  planProposal: PlanProposal | null;
  canProposePlan: boolean;
  userInputReady: boolean;
  pendingQuestions: PendingQuestion[];
  subagents: SubagentSummaryView[];
  agentTypes: AgentTypesReport;
  backgroundTasks: BackgroundTask[];
  backgroundCurrentTask: BackgroundTask | undefined;
  scheduledJobs: ScheduledJobView[];
  goal: GoalView | null;
  hooks: HooksSnapshot;
  plugins: PluginSnapshot;
  skills: SkillsReport;
  memories: MemoryInfo[];
  lessons: Lesson[];
  memoryDirectory: string | null;
  projectContext: ProjectContextReport | null;
  mcpStatus: McpStatusReport;
  mcpServers: McpServersSnapshot;
  mcpPrompts: McpPromptView[];
  webSearchStatus: WebSearchStatus;
  voiceStatus: VoiceStatus;
  integrations: Integration[];
  providers: Provider[];
  providerPresets: Provider[];
  accounts: Account[];
  recentModels: Selection[];
  imageModelStatus: ImageModelStatus;
  cachedModelsByAccount: Record<string, ModelInfo[]>;
  defaultCachedModels: ModelInfo[];
  usage: ReturnType<CosmewClient['usage']>;
  sessionInterventions?: ReturnType<CosmewClient['sessionInterventions']>;
  limits: AccountLimits[];
  context: ReturnType<CosmewClient['context']>;
  customThemes: {themes: ThemeManifest[]; errors: {file: string; message: string}[]};
}

/** Thông điệp gửi từ UI (`RemoteCosmewClient`) tới tiến trình con backend. */
export type RemoteClientMessage =
  | {type: 'hello'; protocolVersion: number; restartWhenIdle?: boolean}
  | {type: 'call'; id: string; method: string; args: WireValue[]}
  | {type: 'stream-open'; id: string; method: string; args: WireValue[]}
  | {type: 'stream-attach'; id: string}
  | {type: 'stream-detach'; id: string}
  | {type: 'cancel'; id: string}
  | {type: 'reverse-result'; id: string; value: WireValue}
  | {type: 'reverse-error'; id: string; error: SerializedError}
  | {type: 'set-ui-handlers'; permission: boolean; question: boolean; plan: boolean}
  | {type: 'client-focus'; focused: boolean}
  | {type: 'shutdown'; timeoutMs?: number};

/** Thông điệp gửi từ tiến trình con backend tới UI (`RemoteCosmewClient`). */
export type RemoteBackendMessage =
  | {type: 'hello-ack'; protocolVersion: number; revision: number; state: WireValue}
  | {type: 'hello-error'; protocolVersion: number; message: string}
  | {type: 'startup-error'; protocolVersion: number; error: SerializedError}
  | {type: 'result'; id: string; value: WireValue}
  | {type: 'error'; id: string; error: SerializedError}
  | {type: 'stream-item'; id: string; seq: number; value: WireValue}
  | {type: 'stream-end'; id: string}
  | {type: 'stream-error'; id: string; error: SerializedError}
  | {type: 'snapshot'; revision: number; state: WireValue}
  | {type: 'event'; seq: number; channel: RemoteEventChannel; payload: WireValue}
  | {type: 'event'; seq: number; event: {type: 'notification'; notification: DesktopNotificationEvent}}
  | {type: 'reverse-call'; id: string; target: string; args: WireValue[]}
  | {type: 'reverse-cancel'; id: string}
  | {type: 'shutdown-ack'};

export interface RemoteClientTransport {
  send(message: RemoteClientMessage): void;
  onMessage(listener: (message: RemoteBackendMessage) => void): () => void;
  onExit(listener: (event: BackendExitedEvent) => void): () => void;
  close(): void;
}

export interface RemoteHostTransport {
  send(message: RemoteBackendMessage): void;
  onMessage(listener: (message: RemoteClientMessage) => void): () => void;
  onDisconnect?(listener: () => void): () => void;
  close?(): void;
}
