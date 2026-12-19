import type {
  Account,
  AccountVerificationKey,
  AgentTypesReport,
  Attachment,
  BackgroundTask,
  BackgroundTaskEvent,
  BackgroundTaskStopOptions,
  BatchRunRequest,
  BatchRunResult,
  BatchTaskItemView,
  CheckpointView,
  CommandOutputChunk,
  CredentialRef,
  GoalEvent,
  GoalStartSpec,
  GoalView,
  HookManagementAction,
  HookManagementResult,
  HookNotificationType,
  HooksManagerSnapshot,
  HooksSnapshot,
  ImageModelStatus,
  Integration,
  Lesson,
  SessionInterventionStats,
  LessonAction,
  LessonLearnedEvent,
  McpManagementAction,
  McpManagementResult,
  McpManagerSnapshot,
  McpPromptResolution,
  McpPromptView,
  McpServersSnapshot,
  MemoryInfo,
  MemoryWrite,
  Message,
  ModelInfo,
  PermissionMode,
  PermissionSettingsPort,
  PlanProposal,
  PlanState,
  PluginManagementAction,
  PluginManagementResult,
  PluginSnapshot,
  ProjectContextReport,
  Provider,
  ProviderAuthChallenge,
  ProviderAuthProgress,
  RequestContext,
  RewindOutcome,
  RewindScope,
  SandboxDependenciesReport,
  ScheduledJobEvent,
  ScheduledJobSpec,
  ScheduledJobView,
  Selection,
  SettingsStore,
  SkillsReport,
  SkillVisibility,
  SubagentEvent,
  SubagentNotice,
  SubagentSummaryView,
  TokenOptimizationAudit,
  ToolResult,
  UndoInput,
  UndoPreview,
  UndoRedoOutcome,
  Usage,
  UsageBreakdown,
  VoiceTranscriptionPort,
  WebSearchPort,
} from '@cosmew/contracts';
import type {FetchAccountLimits} from '../../limits';
import type {
  AppearanceStore,
  CosmewSessionAndWorkspacePorts,
  FetchCustomModelsInput,
  ImageAttachmentInput,
  McpStatusReport,
  QuickConnectProviderInput,
  QuickConnectProviderResult,
  TerminalRuntimeReport,
  UserPreferencesStore,
} from './client-types';

export interface AskSideQuestionOptions {
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  onReset?: () => void;
}

export interface CosmewBackendPorts extends CosmewSessionAndWorkspacePorts {
  /** Tuỳ chọn riêng người dùng; bản nhúng không có kho lưu sẽ áp dụng thay đổi trong bộ nhớ. */
  userPreferencesStore?: UserPreferencesStore;
  redactText?(text: string): string;
  /** Kho lưu giao diện người dùng do host quản lý; thiếu cổng này sẽ giữ hành vi nhúng cũ. */
  appearanceStore?: AppearanceStore;
  workspace: string;
  createCommandFile?(filename: string, content: string, signal?: AbortSignal): Promise<ToolResult>;
  renameSession?(id: string, title: string): boolean;
  generateSessionTitle?(id: string, signal?: AbortSignal): Promise<string>;
  checkpoints?(sessionId: string): CheckpointView[];
  previewUndo?(sessionId: string): UndoPreview | null;
  undoLast?(sessionId: string, input: UndoInput, signal?: AbortSignal): Promise<UndoRedoOutcome>;
  redo?(sessionId: string, signal?: AbortSignal): Promise<UndoRedoOutcome>;
  rewindCheckpoint?(
    sessionId: string,
    id: string,
    scope: RewindScope,
    signal?: AbortSignal,
    instructions?: string,
  ): Promise<RewindOutcome>;
  getSessionInterventions?(sessionId: string): SessionInterventionStats;
  prepareImage?(input: ImageAttachmentInput): Promise<Attachment>;
  skills?(): SkillsReport;
  reloadSkills?(): SkillsReport;
  saveSkillOverrides?(changes: Readonly<Record<string, SkillVisibility>>): void;
  /** Kiểm tra các hook vòng đời đã cấu hình (ADR 0120). */
  hooks?(): HooksSnapshot;
  /** Snapshot đầy đủ các hook vòng đời được quản lý từ các nguồn user/project/local/plugin (ADR 0184). */
  hooksManagerSnapshot?(): Promise<HooksManagerSnapshot> | HooksManagerSnapshot;
  /** Thực thi thao tác quản lý, mẫu, nhập hoặc kiểm thử hook vòng đời phía backend (ADR 0184). */
  manageHooks?(action: HookManagementAction, signal?: AbortSignal): Promise<HookManagementResult>;
  /** Điều phối hook vòng đời `Notification` mỗi khi host tạo thông báo trạng thái. */
  onNotificationHook?(event: {
    notificationType: HookNotificationType;
    sessionId: string;
    title: string;
    message: string;
  }): void;
  /** Plugin host cấp người dùng (ADR 0125). Vắng mặt nghĩa là chưa đấu nối plugin host. */
  plugins?(): PluginSnapshot;
  managePlugin?(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult>;
  reloadPlugins?(signal?: AbortSignal): Promise<PluginSnapshot>;
  /** Vòng lặp tự chủ và bộ lập lịch trong session (ADR 0125). */
  scheduledJobs?(sessionId?: string): ScheduledJobView[];
  startScheduledJob?(sessionId: string, spec: ScheduledJobSpec): ScheduledJobView;
  stopScheduledJob?(idOrAll: string, sessionId?: string, reason?: string): ScheduledJobView[];
  observeScheduledJobs?(listener: (event: ScheduledJobEvent) => void): () => void;
  notifyScheduledIdle?(sessionId: string): void;
  goal?(sessionId?: string): GoalView | null;
  startGoal?(sessionId: string, spec: GoalStartSpec): GoalView;
  pauseGoal?(sessionId: string, reason?: string): GoalView | null;
  resumeGoal?(sessionId: string): GoalView;
  clearGoal?(sessionId: string): boolean;
  waitForGoal?(sessionId: string, signal?: AbortSignal): Promise<GoalView | null>;
  observeGoal?(listener: (event: GoalEvent) => void): () => void;
  /** Phân tán song song nhiều subagent (`/batch`, ADR 0125). */
  runBatch?(
    request: BatchRunRequest,
    options?: {signal?: AbortSignal; onProgress?: (items: readonly BatchTaskItemView[]) => void},
  ): Promise<BatchRunResult>;
  /** Câu hỏi phụ tức thời (`/btw`) dùng ngữ cảnh hiện tại mà không gọi tool hay sửa lịch sử bền vững. */
  askSideQuestion?(
    input: {selection: Selection; messages: readonly Message[]; question: string},
    options?: AbortSignal | AskSideQuestionOptions,
  ): Promise<{text: string; usage?: Usage}>;
  /** Hook sau turn tuỳ chọn cho tác vụ nền có kiểm soát của host như trích xuất auto-memory (ADR 0124). */
  afterTurnCompleted?(
    input: {sessionId: string; selection: Selection; messages: readonly Message[]},
    signal?: AbortSignal,
  ): Promise<string[] | void>;
  memories?(): MemoryInfo[];
  lessons?(): Lesson[];
  lessonAction?(id: string, action: LessonAction): void;
  memoryDirectory?(): string | null;
  openMemoryDirectory?(): Promise<void>;
  memoryAction?(action: 'read' | 'delete' | 'write', name: string, entry?: MemoryWrite): Promise<ToolResult>;
  terminalRuntime?(): TerminalRuntimeReport;
  sandboxDependencies?(): Promise<SandboxDependenciesReport>;
  /** Tên các tool Cosmew thực tế đang cung cấp lúc này (đồng thuận thư mục + khả dụng runtime). */
  availableTools?(): string[];
  /**
   * Bước chuẩn bị nền tuỳ chọn khởi chạy khi bật tool workspace (vd: kết nối MCP,
   * khám phá skill/agent, tự kiểm sandbox). Không được chặn `setToolsEnabled(true)` hay
   * `trustWorkspace()`; `sendMessage` sẽ chờ bước này trước khi bắt đầu turn.
   */
  prepareWorkspace?(signal?: AbortSignal, onUpdate?: () => void): Promise<void>;
  /**
   * Máy chủ MCP người dùng (ADR 0068). Có mặt khi tiến trình này kết nối được `mcp.json`.
   * Vắng mặt nghĩa là chưa đấu nối tích hợp, khi đó trạng thái báo `not-implemented`.
   */
  mcpStatus?(): McpStatusReport;
  mcpManagerSnapshot?(): Promise<McpManagerSnapshot>;
  manageMcp?(action: McpManagementAction, signal?: AbortSignal): Promise<McpManagementResult>;
  searchMcpStatus?(): McpServersSnapshot['servers'];
  /** Cấu hình và kiểm tra kết nối tìm kiếm web tích hợp (ADR 0201). */
  webSearch?: WebSearchPort;
  /** Cấu hình, kiểm tra kết nối và phiên âm giọng nói đa ngôn ngữ (ADR 0203). */
  voice?: VoiceTranscriptionPort;
  /** Các prompt đã khám phá từ những máy chủ MCP người dùng đang kết nối (ADR 0121). */
  mcpPrompts?(): McpPromptView[];
  /** Mở rộng một prompt MCP của người dùng qua `prompts/get` (ADR 0121). */
  getMcpPrompt?(
    qualifiedName: string,
    args: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<McpPromptResolution>;
  /** Chế độ shell `!command` (ADR 0034): dùng chung dispatcher exec_command, phê duyệt và sandbox như lời gọi từ mô hình. */
  runShellCommand?(
    command: string,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    context?: {sessionId: string; callId: string},
  ): Promise<ToolResult & {learnedLesson?: LessonLearnedEvent}>;
  getProjectContext?(): ProjectContextReport | null;
  previewContext?(
    selection: Selection | null,
    sessionId: string | undefined,
    draft?: Message,
  ): (RequestContext & {prepared?: true; tokenOptimization?: TokenOptimizationAudit}) | undefined;
  /**
   * Chế độ khi khởi chạy (`--permission-mode`, `--dangerously-skip-permissions`). Nếu bỏ trống,
   * áp dụng `permissions.defaultMode` trong settings, ngược lại dùng `default` (ADR 0061).
   */
  permissionMode?: PermissionMode;
  /**
   * Settings kiểu Claude Code (user, project, local), được gộp và lọc độ tin cậy bởi
   * composition root. Thiếu cổng này thì client chỉ giữ rule trong bộ nhớ (test, nhúng).
   */
  permissionSettings?: PermissionSettingsPort;
  /**
   * Proxy lọc tên miền hỏi người dùng khi gặp tên miền mạng mới; chế độ không giao diện tắt
   * cùng với các prompt. Hộp thoại tin cậy settings repository dùng chung công tắc này.
   */
  interactivePermissions?: boolean;
  /** Kế hoạch bền vững của một session (ADR 0042). */
  getPlan?(sessionId: string): PlanState | null;
  savePlanProposal?(sessionId: string, proposal: PlanProposal): PlanProposal | void;
  getPlanProposal?(sessionId: string): PlanProposal | null;
  /** Các subagent được tạo trong `sessionId` (Wave 2 S5a), gồm cả những subagent khôi phục từ kho lưu. */
  subagents?(sessionId?: string): SubagentSummaryView[];
  /** Kiểm tra chi tiết một subagent cụ thể theo ID hội thoại của nó. */
  inspectSubagent?(agentId: string): SubagentSummaryView | undefined;
  /** Các loại agent (tích hợp sẵn + định nghĩa tuỳ chỉnh) kèm nguồn và danh sách tool (S5b `/agents`). */
  agentTypes?(): AgentTypesReport;
  /** Huỷ một subagent đang chạy theo yêu cầu người dùng; trả về false nếu nó không đang chạy. */
  stopSubagent?(agentId: string): boolean;
  /** Tin nhắn tiếp nối tường minh của người dùng, chuyển qua agent_message dưới agent cha đang hoạt động. */
  sendSubagentMessage?(sessionId: string, agentId: string, message: string, signal?: AbortSignal): Promise<ToolResult>;
  /** Thông báo ngoài turn từ subagent chạy nền (S5b); trả về hàm huỷ đăng ký. */
  observeSubagentNotices?(listener: (notice: SubagentNotice) => void): () => void;
  /** Vòng đời tác vụ con chạy nền độc lập với bộ lặp gửi của agent cha. */
  observeSubagentEvents?(listener: (notice: {parentSessionId: string; event: SubagentEvent}) => void): () => void;
  backgroundTasks?(sessionId: string): BackgroundTask[];
  stopBackgroundTask?(id: string, sessionId: string, options?: BackgroundTaskStopOptions): Promise<boolean>;
  backgroundCurrentTask?(sessionId: string): BackgroundTask | undefined;
  observeBackgroundTasks?(listener: (event: BackgroundTaskEvent) => void): () => void;
  settings: SettingsStore;
  listIntegrations?(): Integration[];
  beginProviderAuth?(providerId: string, methodId?: string, signal?: AbortSignal): Promise<ProviderAuthChallenge>;
  /** Hoàn tất đăng nhập OAuth dùng callback cục bộ; trả về bí mật để lưu trong keyring (ADR 0047). */
  completeOAuthSignIn?(providerId: string, challengeId: string, signal?: AbortSignal): Promise<string>;
  completeProviderAuth?(providerId: string, challengeId: string, code: string, signal?: AbortSignal): Promise<string>;
  cancelProviderAuth?(challengeId: string): void | Promise<void>;
  providerAuthProgress?(challengeId: string): ProviderAuthProgress;
  listProviders(): Provider[];
  listProviderPresets(): Provider[];
  addProvider(provider: Provider): Provider;
  updateProvider?(previousId: string, provider: Provider): Provider;
  removeProvider(id: string): void;
  /** Tra cứu không tính phí `GET {base}/models` khi thiết lập/sửa provider tuỳ chỉnh (ADR 0135). */
  fetchCustomModels?(input: FetchCustomModelsInput, signal?: AbortSignal): Promise<ModelInfo[]>;
  /** Đăng nhập nhanh provider bên thứ ba: tự dò `/models`, giao thức truyền và metadata, lưu cấu hình + keyring (ADR 0113). */
  quickConnectProvider?(input: QuickConnectProviderInput, signal?: AbortSignal): Promise<QuickConnectProviderResult>;
  /** Các lỗi phát hiện trong cấu hình host cấp người dùng (ADR 0046); rỗng khi hợp lệ hoặc không có. */
  hostConfigDiagnostics?(): string[];
  /** Chẩn đoán runtime thụ động (sandbox/quyền hạn, tiện ích mở rộng, MCP) ghép thêm vào `/doctor`. */
  runtimeDiagnostics?(): string[];
  /** Lý do provider tuỳ chỉnh bị quy tắc cấu hình host từ chối, hoặc null nếu hợp lệ. */
  validateHostProvider?(provider: Provider): string | null;
  listAccounts(): Account[];
  getAccount(idOrAlias: string): Account;
  addAccount(providerId: string, alias: string, credential: CredentialRef, secret?: string): Promise<Account>;
  reauthenticateAccount(id: string, credential: CredentialRef, secret?: string): Promise<Account>;
  useAccount(idOrAlias: string): Account;
  renameAccount(idOrAlias: string, newAlias: string): Account;
  logoutAccount(idOrAlias: string, remove?: boolean): Promise<void>;
  hasRecentAccountVerification?(key: AccountVerificationKey): boolean;
  validateAccount(
    account: Account,
    signal?: AbortSignal,
    generate?: boolean,
    nonBillable?: boolean,
  ): Promise<{models: number; validation: string}>;
  /** Tuỳ chọn: danh sách grant tool theo phiên ('Allow for session') dưới dạng đích tương đối theo workspace. */
  toolGrants?: {list(): string[]; clear(capability?: string): void};
  /** Tuỳ chọn: số dư/hạn mức trực tiếp từ các provider có cung cấp (vd: tín dụng khoá OpenRouter). */
  fetchAccountLimits?: FetchAccountLimits;
  /** Các nguồn tính hạn mức từ biên nhận turn và mức sử dụng độc lập của workspace này. */
  listQuotaSources?(): Pick<UsageBreakdown, 'accountId' | 'providerId' | 'modelId' | 'quota'>[];
  discoverModels(
    account: Account,
    signal?: AbortSignal,
  ): Promise<{models: ModelInfo[]; stale: boolean; warning?: string}>;
  /** Làm mới tham khảo; trả về undefined khi dữ liệu còn mới, ngoại tuyến, không khả dụng hoặc đã thử rồi. */
  refreshModelMetadata?(account: Account, modelId: string): Promise<void> | undefined;
  /** Host phân giải tường minh mọi metadata bắt buộc trước khi gửi một turn. */
  skipAdvisoryMetadataOnSend?: boolean;
  cachedModels(account: Account): ModelInfo[];
  addManualModel(account: Account, modelId: string): ModelInfo;
  selectModel(account: Account, model: ModelInfo, project?: string): Selection;
  resolveSelection(project?: string): Selection | null;
  /** Trạng thái mô hình sinh ảnh đa tài khoản theo độ ưu tiên và lựa chọn ghim (ADR 0200). */
  imageModels?: {
    status(): ImageModelStatus;
    select(selection: Selection | null): ImageModelStatus;
  };
}
