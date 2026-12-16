import type {
  Account,
  AppearanceConfig,
  Attachment,
  CompactionOutcome,
  CredentialRef,
  ErrorCode,
  GoalHostEvidence,
  McpConnectionState,
  Message,
  ModelEvent,
  ModelInfo,
  PartialAppearanceConfig,
  PromptHistoryEntry,
  PromptHistoryScope,
  Provider,
  QueuedInputEntry,
  RetractQueuedOptions,
  Selection,
  SessionRecord,
  SessionSummary,
  SteerOutcome,
  ThemeManifest,
  WorkspaceDiffOptions,
  WorkspaceDiffReport,
} from '@cosmew/contracts';

export type ImageAttachmentInput = {mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'} & (
  {data: string; path?: never} | {path: string; data?: never}
);

export interface ImageAttachmentView {
  id: string;
  label: string;
  mediaType: ImageAttachmentInput['mediaType'];
}

export type AgentMode = 'chat' | 'plan' | 'review';

export type ReactiveAgentEventKind =
  | 'idle'
  | 'thinking'
  | 'waiting'
  | 'reasoning'
  | 'streaming'
  | 'tool'
  | 'permission'
  | 'error'
  | 'done'
  /** Thông báo Wave 1 (hợp đồng 1.19); chúng không bao giờ thay thế trạng thái hoạt động hiện tại. */
  | 'plan.updated'
  | 'plan.proposed'
  | 'plan.resolved'
  | 'question.asked'
  | 'question.answered'
  /** Thông báo subagent Wave 2 S5a (hợp đồng 1.32); chúng không bao giờ thay thế trạng thái hoạt động hiện tại. */
  | 'subagent.started'
  | 'subagent.progress'
  | 'subagent.finished'
  | 'task.started'
  | 'task.updated'
  | 'task.finished'
  | 'hook.ran'
  | 'memory.extracted'
  | 'lesson.learned';

export interface ReactiveAgentEvent {
  seq: number;
  kind: ReactiveAgentEventKind;
  detail?: string;
  timestamp: number;
}

export interface BackendCapabilitiesReport {
  providerAuth: 'implemented';
  streamingChat: 'implemented';
  sessionPersistence: 'implemented';
  themesAndWallpapers: 'implemented';
  workspaceDiff: 'implemented';
  permissionDialog: 'implemented';
  generalToolsExecution: 'implemented' | 'not-implemented';
  mcpIntegration: 'partial' | 'not-implemented';
  hooks: 'implemented' | 'not-implemented';
  pluginHost: 'implemented' | 'not-implemented';
  delegatedSubagents: 'implemented' | 'not-implemented';
}

export interface ConnectAccountInput {
  providerId: string;
  alias: string;
  credential: CredentialRef;
  secret?: string;
  manualModelId?: string;
  /** Lưu tài khoản mà không chuyển rời khỏi hội thoại hiện tại. */
  activate?: boolean;
  reauthenticateAccountId?: string;
  validate?: boolean | 'non-billable';
  authChallengeId?: string;
  authorizationCode?: string;
}

export interface FetchCustomModelsInput {
  baseURL: string;
  protocol: 'chat' | 'responses' | 'anthropic';
  apiKey?: string;
  envKey?: string;
  accountId?: string;
}

export interface QuickConnectProviderInput {
  /** Định dạng một dòng: `https://host/v1 | api-key | model (optional)`. */
  raw?: string;
  baseURL?: string;
  apiKey?: string;
  modelId?: string;
  alias?: string;
  project?: string;
  /** Chọn mô hình trước khi sinh kết quả hoặc lưu trữ. Danh sách rỗng cho phép nhập ID thủ công. */
  chooseModel?: (models: readonly ModelInfo[], signal?: AbortSignal) => Promise<string>;
}

export interface QuickConnectProviderResult {
  provider: Provider;
  account: Account;
  model: ModelInfo;
  modelsCount: number;
  protocol: Provider['protocol'];
  catalog: Provider['catalog'];
  reusedProvider: boolean;
  summary: string;
}

export interface TerminalRuntimeReport {
  label: string;
  available: boolean;
  reason?: string;
  /** `enabled`: sandbox hệ điều hành kèm proxy lọc tên miền; `disabled`: `sandbox.enabled` đang tắt trong settings. */
  sandbox: 'enabled' | 'disabled' | 'unavailable';
  /** `sandbox.allowUnsandboxedCommands` khác false (lối thoát `dangerouslyDisableSandbox` được phép dùng). */
  unsandboxedAllowed: boolean;
  limitations: string[];
}

/** Thông tin `/mcp` được phép hiển thị. Không kèm dòng lệnh, biến môi trường, URL hay header. */
export interface McpStatusReport {
  configPath: string;
  servers: {name: string; transport: 'stdio' | 'http'; state: McpConnectionState; tools: number; error?: string}[];
  problems: string[];
}

export type AccountVerificationFailure =
  | {ok: false; reason: 'no-account' | 'auth' | 'network' | 'model'}
  | {ok: false; reason: 'billing'; providerHint?: string};

export type AccountVerification = {ok: true; cached?: true} | AccountVerificationFailure;

export interface VerifyAccountOptions {
  /** Cho phép dùng lại kết quả xác minh bền vững gần đây của lựa chọn hiện tại. */
  reuseRecent?: boolean;
}

export type EditorMode = 'normal' | 'vim';

export interface AppearanceStore {
  read(): AppearanceConfig;
  write(patch: PartialAppearanceConfig): void;
  notices?(): readonly string[];
  readEditorMode?(): EditorMode;
  writeEditorMode?(mode: EditorMode): void;
  onboardingState?(): {completed: readonly string[]; hasStoredTheme: boolean};
  completeOnboardingStep?(id: string): void;
}

export type DisplayMode = 'fullscreen' | 'inline';

export type UiLanguage = 'en' | 'vi';

export interface UserPreferences {
  autoCompact: boolean;
  autoFormat: boolean;
  verbose: boolean;
  showTurnDuration: boolean;
  learnFromMistakes?: boolean;
  desktopNotifications: boolean;
  displayMode?: DisplayMode;
  uiLanguage?: UiLanguage;
}

export interface UserPreferencesStore {
  readPreferences(): UserPreferences;
  writePreferences(patch: Partial<UserPreferences>): void;
}

export interface GoalTurnExecutionResult {
  text: string;
  costUSD?: number;
  evidence?: GoalHostEvidence;
  errorCode?: ErrorCode;
}

export interface ClientSessionState {
  id: string;
  selection: Selection;
  messages: Message[];
  title?: string;
}

/** Các cổng lưu session, streaming turn, steering/hàng đợi, chủ đề và diff nhúng trong `CosmewBackendPorts`. */
export interface CosmewSessionAndWorkspacePorts {
  listSessions(): SessionSummary[];
  getSession(id: string): SessionRecord | undefined;
  deleteSession(id: string): boolean;
  setSessionSelection?(id: string, selection: Selection): {id: string; selection: Selection; messages: Message[]};
  forkSession?(id: string, selection: Selection): {id: string; selection: Selection; messages: Message[]};
  startSession(project?: string, selection?: Selection): {id: string; selection: Selection; messages: Message[]};
  resumeSession(id: string): {id: string; selection: Selection; messages: Message[]};
  sendTurn(
    sessionId: string,
    content: string,
    signal?: AbortSignal,
    maxOutputTokens?: number,
    maxEstimatedCostUSD?: number,
    reasoningEffort?: string,
    queuedInputId?: string,
    attachments?: Attachment[],
    fastMode?: boolean,
  ): AsyncIterable<ModelEvent>;
  /** Nén hội thoại đang rảnh `sessionId` bằng mô hình hiện tại của nó (ADR 0054). Vắng mặt khi không hỗ trợ. */
  compactSession?(
    sessionId: string,
    instructions: string | undefined,
    signal?: AbortSignal,
  ): Promise<CompactionOutcome>;
  supersedeRequirement?(sessionId: string, id: string, byId: string): void;
  /** Điều hướng turn đang chạy của `sessionId` (ADR 0033). Vắng mặt khi backend không hỗ trợ steering. */
  steerTurn?(sessionId: string, content: string, expectedTurnId?: string): SteerOutcome;
  /** Các chỉ dẫn đã chấp nhận của `sessionId` chưa turn nào xử lý (bền vững; mở đầu turn kế tiếp). */
  retractQueuedInput?(sessionId: string): string;
  retractQueuedEntries?(
    sessionId: string,
    options: RetractQueuedOptions & {claimedIds?: readonly string[]},
  ): QueuedInputEntry[];
  promptHistory?(input: {
    scope: PromptHistoryScope;
    sessionId?: string;
    workspace: string;
    limit?: number;
  }): PromptHistoryEntry[];
  queueSteeringForNextTurn?(sessionId: string): void;
  queuedInput?(sessionId: string): readonly {steerId: string; content: string}[];
  /** Đầu vào gửi lúc kết thúc turn được lưu bền vững trước khi SDK báo đã chấp nhận. */
  enqueueNextTurn?(sessionId: string, content: string): {id: string; content: string};
  listNextTurn?(sessionId: string): readonly {id: string; content: string}[];
  loadCustomThemes(): {themes: ThemeManifest[]; errors: {file: string; message: string}[]};
  saveCustomTheme(manifest: ThemeManifest): ThemeManifest;
  removeCustomTheme(id: string): boolean;
  listWorkspaceFiles(query?: string): string[];
  getWorkspaceDiff(options?: WorkspaceDiffOptions): WorkspaceDiffReport;
  refreshWorkspaceDiff?(options?: WorkspaceDiffOptions): Promise<WorkspaceDiffReport>;
  /** Chỉ true khi policy đọc cho phép nội dung đường dẫn workspace này gửi tới mô hình mà không cần hỏi duyệt. */
  readAllowedWithoutApproval?(relativePath: string): boolean;
  sanitizeText(text: string): string;
}
