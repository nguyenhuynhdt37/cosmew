import {
  executionBackendFor,
  supportsFastMode,
  type Account,
  type AgentTypesReport,
  type AppearanceConfig,
  type Attachment,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type BackgroundTaskStopOptions,
  type BatchRunRequest,
  type BatchRunResult,
  type BatchTaskItemView,
  type CheckpointView,
  type CommandOutputChunk,
  type CompactionOutcome,
  type DesktopNotificationEvent,
  type GoalEvent,
  type GoalStartSpec,
  type GoalView,
  type HookManagementAction,
  type HookManagementResult,
  type HookRanEvent,
  type HooksManagerSnapshot,
  type HooksSnapshot,
  type ImageModelStatus,
  type Integration,
  type Lesson,
  type LessonLearnedEvent,
  type McpManagementAction,
  type McpManagementResult,
  type McpManagerSnapshot,
  type McpPromptResolution,
  type McpPromptView,
  type McpServersSnapshot,
  type MemoryInfo,
  type MemoryWrite,
  type Message,
  type ModelEvent,
  type ModelInfo,
  type PartialAppearanceConfig,
  type PendingQuestion,
  type PermissionMode,
  type PermissionPromptRequest,
  type PermissionPromptResolution,
  type PermissionResolutionScope,
  type PermissionRuleEffect,
  type PermissionRuleSet,
  type PermissionSettingsScope,
  type PermissionSettingsSnapshot,
  type PlanApprovalOutcome,
  type PlanApprovalResolution,
  type PlanProposal,
  type PlanState,
  type PluginManagementAction,
  type PluginManagementResult,
  type PluginSnapshot,
  type ProjectContextReport,
  type PromptHistoryEntry,
  type PromptHistoryScope,
  type Provider,
  type ProviderAuthChallenge,
  type ProviderAuthProgress,
  type QueuedInputEntry,
  type RetractQueuedOptions,
  type RewindOutcome,
  type RewindScope,
  type SandboxDependenciesReport,
  type SandboxSettingsPatch,
  type ScheduledJobEvent,
  type ScheduledJobSpec,
  type ScheduledJobView,
  type Selection,
  type SessionRecord,
  type SessionSummary,
  type SkillsReport,
  type SkillVisibility,
  type SteerOutcome,
  type SubagentNotice,
  type SubagentSummaryView,
  type ThemeManifest,
  type ToolResult,
  type TurnBudget,
  type UndoInput,
  type UndoPreview,
  type UndoRedoOutcome,
  type Usage,
  type UserAnswers,
  type UserInputOutcome,
  type UserQuestion,
  type VoiceConfigPatch,
  type VoiceStatus,
  type VoiceTestResult,
  type VoiceTranscriptionRequest,
  type VoiceTranscriptionResult,
  type WebSearchConfigPatch,
  type WebSearchProviderId,
  type WebSearchStatus,
  type WebSearchTestResult,
  type WorkspaceDiffFile,
  type WorkspaceDiffOptions,
  type WorkspaceDiffReport,
  type InteractionEvent,
} from '@cosmew/contracts';
import type {AccountLimits} from './limits';
import {backgroundTurnStreams} from './remote/background-turn-stream';
import {AccountsAndModelsController} from './domains/accounts/main';
import {AutomationAndExportsController} from './domains/automation/main';
import {PlanAndQuestionsController} from './domains/interactions/main';
import {NotificationHub} from './domains/notifications';
import {
  PermissionGateController,
  type EnqueuePermissionInput,
  type PermissionDenialReason,
  type RequestPermissionInput,
} from './domains/permissions/main';
import {SessionTurnsController} from './domains/sessions/main';
import type {
  AccountVerification,
  AgentMode,
  BackendCapabilitiesReport,
  ClientSessionState,
  ConnectAccountInput,
  EditorMode,
  FetchCustomModelsInput,
  GoalTurnExecutionResult,
  ImageAttachmentInput,
  ImageAttachmentView,
  McpStatusReport,
  QuickConnectProviderInput,
  QuickConnectProviderResult,
  ReactiveAgentEvent,
  ReactiveAgentEventKind,
  UserPreferences,
  VerifyAccountOptions,
} from './domains/types/client-types';
import type {AskSideQuestionOptions, CosmewBackendPorts} from './domains/types/ports';
import {WorkspaceResourcesController} from './domains/workspace/main';

export interface FutrynBackendPorts extends CosmewBackendPorts {}

export class LocalCosmewClient {
  private readonly notifications: NotificationHub;
  private readonly permissionGate: PermissionGateController;
  private readonly planAndQuestions: PlanAndQuestionsController;
  private readonly accountsAndModels: AccountsAndModelsController;
  private readonly automationAndExports: AutomationAndExportsController;
  private readonly sessions: SessionTurnsController;
  private readonly workspaceResources: WorkspaceResourcesController;

  private get currentSession(): ClientSessionState | null {
    return this.sessions.currentSession();
  }

  private set currentSession(session: ClientSessionState | null) {
    this.sessions.setCurrentSession(session);
  }

  private emitInteraction(event: InteractionEvent, sessionId?: string): void {
    this.notifications.emitInteraction(event, sessionId);
  }

  constructor(private readonly ports: FutrynBackendPorts) {
    this.notifications = new NotificationHub({
      ports,
      currentSessionId: () => this.sessions.currentSession()?.id,
      userPreferences: () => this.workspaceResources.userPreferences(),
      clearStatusUsage: () => this.sessions.clearStatusUsage(),
      notifyStateChange: () => this.notifyStateChange(),
    });
    this.permissionGate = new PermissionGateController({
      ports,
      currentSessionId: () => this.sessions.currentSession()?.id,
      currentAccountId: () => this.currentAccountId(),
      cancelPlanApproval: () => this.planAndQuestions.cancelPlanApproval(),
      abortSubagentMessages: () => this.workspaceResources.abortSubagentMessages(),
      notifyStateChange: () => this.notifyStateChange(),
      emitReactiveEvent: (kind, detail) => this.emitReactiveEvent(kind, detail),
      emitInteraction: (event, sessionId) => this.emitInteraction(event, sessionId),
    });
    this.planAndQuestions = new PlanAndQuestionsController({
      ports,
      currentSessionId: () => this.currentSession?.id,
      currentMode: () => this.sessions.mode(),
      setCurrentMode: mode => this.sessions.setCurrentModeRaw(mode),
      rememberSessionMode: (sessionId, mode) => this.sessions.rememberSessionMode(sessionId, mode),
      deleteTransientSessionMode: sessionId => this.sessions.deleteTransientSessionMode(sessionId),
      toolsEnabled: () => this.permissionGate.toolsEnabled(),
      permissionMode: () => this.permissionGate.permissionMode(),
      setPermissionMode: mode => this.permissionGate.setPermissionMode(mode),
      notify: (kind, detail) => this.notifications.notify(kind, detail),
      notifyStateChange: () => this.notifyStateChange(),
      notifyDesktop: input => this.notifications.notifyDesktop(input),
      emitInteraction: (event, sessionId) => this.emitInteraction(event, sessionId),
    });
    this.workspaceResources = new WorkspaceResourcesController({
      ports,
      currentSessionId: () => this.sessions.currentSession()?.id,
      isSending: () => this.sessions.isSending(),
      currentMode: () => this.sessions.mode(),
      toolsEnabled: () => this.permissionGate.toolsEnabled(),
      toolsReachModel: () => this.toolsReachModel(),
      invalidateMcpPermissions: () => this.permissionGate.invalidateMcpPermissions(),
      notify: (kind, detail) => this.notifications.notify(kind, detail),
      notifyStateChange: () => this.notifyStateChange(),
    });
    this.automationAndExports = new AutomationAndExportsController({
      ports,
      currentSession: () => this.currentSession,
      createSession: projectScoped => this.sessions.createSession(projectScoped),
      isSending: () => this.sessions.isSending(),
      selection: () => this.status().selection,
      usage: () => this.sessions.usage(),
      permissionMode: () => this.permissionGate.permissionMode(),
      currentMode: () => this.sessions.mode(),
      toolsEnabled: () => this.permissionGate.toolsEnabled(),
      permissionRules: () => this.permissionGate.permissionRules(),
      backgroundTurnEvents: (prompt, signal) =>
        backgroundTurnStreams.get(this)?.(prompt, signal) ?? this.sendMessage(prompt, {signal}),
      notifyStateChange: () => this.notifyStateChange(),
    });
    this.sessions = new SessionTurnsController({
      ports,
      toolsEnabled: () => this.permissionGate.toolsEnabled(),
      permissionMode: () => this.permissionGate.permissionMode(),
      restorePermissionMode: mode => this.permissionGate.restorePermissionMode(mode),
      clearSessionAuthorization: () => this.clearSessionAuthorization(),
      awaitWorkspacePrep: signal => this.permissionGate.awaitWorkspacePrep(signal),
      resetSandboxStats: () => this.permissionGate.resetSandboxStats(),
      recordSandboxDenied: result => this.permissionGate.recordSandboxDenied(result),
      pendingImages: () => this.workspaceResources.pendingImages(),
      drainAttachmentsForSend: () => this.workspaceResources.drainAttachmentsForSend(),
      refreshModelMetadata: () => this.accountsAndModels.refreshModelMetadata(),
      adoptPendingEffort: session => this.accountsAndModels.adoptPendingEffort(session),
      adoptPendingFastMode: session => this.accountsAndModels.adoptPendingFastMode(session),
      clearPendingFastMode: () => this.accountsAndModels.clearPendingFastMode(),
      deleteSessionFastMode: sessionId => this.accountsAndModels.deleteSessionFastMode(sessionId),
      clearAllSessionModelState: () => this.accountsAndModels.clearAllSessionModelState(),
      cancelPlanApproval: () => this.planAndQuestions.cancelPlanApproval(),
      deletePlanTitle: sessionId => this.planAndQuestions.deletePlanTitle(sessionId),
      deleteSessionQuestions: sessionId => this.planAndQuestions.dismissSessionQuestions(sessionId),
      deleteSessionPermissions: sessionId => this.permissionGate.deleteSessionPermissions(sessionId),
      pauseActiveGoal: reason => this.automationAndExports.pauseActiveGoal(reason),
      hasRunningBackgroundTasks: () => this.backgroundTasks().some(task => task.status === 'running'),
      backgroundCurrentTask: () => this.workspaceResources.backgroundCurrentTask(),
      handleSubagentEvent: (parentSessionId, event) =>
        this.workspaceResources.handleSubagentEvent(parentSessionId, event),
      emitHookRan: event => this.notifications.emitHookRan(event),
      projectContext: () => this.workspaceResources.projectContext(),
      userPreferences: () => this.workspaceResources.userPreferences(),
      status: () => this.status(),
      notify: (kind, detail) => this.notifications.notify(kind, detail),
      emitReactiveEvent: (kind, detail) => this.emitReactiveEvent(kind, detail),
      notifyDesktop: input => this.notifications.notifyDesktop(input),
      notifyStateChange: () => this.notifyStateChange(),
    });
    this.accountsAndModels = new AccountsAndModelsController({
      ports,
      isSending: () => this.sessions.isSending(),
      currentSession: () => this.currentSession,
      setCurrentSession: session => this.sessions.setCurrentSession(session),
      sessionSelection: () => this.sessions.sessionSelection(),
      setSessionSelection: selection => this.sessions.setSessionSelection(selection),
      clearLastUsage: () => this.sessions.clearLastUsage(),
      currentMode: () => this.sessions.mode(),
      rememberSessionMode: (sessionId, mode) => this.sessions.rememberSessionMode(sessionId, mode),
      setTransientSessionMode: (sessionId, mode) => this.sessions.setTransientSessionMode(sessionId, mode),
      clearSessionView: () => this.sessions.clearSessionView(),
      clearSessionAuthorization: () => this.clearSessionAuthorization(),
      pauseActiveGoal: reason => this.automationAndExports.pauseActiveGoal(reason),
      status: projectScoped => this.status(projectScoped),
      usage: () => this.sessions.usage(),
      contextTokenOptimization: () => this.context().tokenOptimization,
      notifyAuthSuccess: input => this.notifications.notifyAuthSuccess(input),
      notifyStateChange: () => this.notifyStateChange(),
      emitReactiveEvent: (kind, detail) => this.emitReactiveEvent(kind, detail),
    });

    ports.observeSubagentNotices?.(notice => this.workspaceResources.handleSubagentNotice(notice));
    ports.observeSubagentEvents?.(notice =>
      this.workspaceResources.handleSubagentEvent(notice.parentSessionId, notice.event),
    );
    ports.observeBackgroundTasks?.(event => this.workspaceResources.handleBackgroundTaskEvent(event));
    ports.observeGoal?.(({type, goal}) => {
      this.notifyStateChange();
      if (type === 'goal.completed') {
        this.notifications.notifyDesktop({
          id: `goal:${goal.id}:completed`,
          kind: 'turn_completed',
          sessionId: goal.sessionId,
          body: `Goal completed (${goal.turnsCompleted} turns)`,
        });
      } else if (type === 'goal.stopped' && (goal.status === 'blocked' || goal.status === 'budget_limited')) {
        this.notifications.notifyDesktop({
          id: `goal:${goal.id}:${goal.status}`,
          kind: 'turn_failed',
          sessionId: goal.sessionId,
          body: goal.status === 'budget_limited' ? 'Goal reached budget limit' : 'Goal blocked',
        });
      }
    });
  }

  private clearSessionAuthorization(): void {
    const sessionId = this.sessions.currentSession()?.id;
    this.workspaceResources.clearAttachments();
    this.permissionGate.clearAuthorization();
    this.planAndQuestions.dismissSessionQuestions(sessionId, true);
  }

  private currentAccountId(): string | null {
    try {
      return (
        (
          this.sessions.currentSession()?.selection ??
          this.sessions.sessionSelection() ??
          this.ports.resolveSelection(undefined)
        )?.accountId ?? null
      );
    } catch {
      return null;
    }
  }

  private notifyStateChange(): void {
    this.workspaceResources.abortStaleSubagentMessages();
    this.sessions.clearStatusUsage();
    this.permissionGate.guardElevation();
    this.emitReactiveEvent(
      this.sessions.isSending() ? this.notifications.currentReactiveEvent().kind : 'idle',
      'state-changed',
    );
  }

  private toolsReachModel(): boolean {
    try {
      return this.status().toolsEnabled;
    } catch {
      return false;
    }
  }

  // ---- Tệp đính kèm & chuẩn bị prompt ----
  /** Đưa các tệp media của prompt MCP đã xác thực vào hàng chờ cho lệnh sendMessage kế tiếp. */
  stagePromptAttachments(attachments: readonly Attachment[] | undefined): void {
    this.workspaceResources.stagePromptAttachments(attachments);
  }
  clearPromptAttachments(): void {
    this.workspaceResources.clearPromptAttachments();
  }
  /** Ảnh người dùng chọn tường minh chỉ dùng cho sendMessage tiếp theo, không suy từ đường dẫn prompt. */
  async attachImage(input: ImageAttachmentInput): Promise<ImageAttachmentView> {
    return this.workspaceResources.attachImage(input);
  }
  imageAttachments(): ImageAttachmentView[] {
    return this.workspaceResources.imageAttachments();
  }
  removeImageAttachment(id: string): boolean {
    return this.workspaceResources.removeImageAttachment(id);
  }

  // ---- Quyền hạn, sandbox & tin cậy workspace ----
  /** Chế độ khởi đầu (ADR 0061): lấy cờ khởi chạy, rồi `permissions.defaultMode`, cuối cùng là `default`. */
  initialPermissionMode(): PermissionMode {
    return this.permissionGate.initialPermissionMode();
  }
  permissionMode(): PermissionMode {
    return this.permissionGate.permissionMode();
  }
  setPermissionMode(mode: PermissionMode): PermissionMode {
    return this.permissionGate.setPermissionMode(mode);
  }
  /** Xoay vòng Shift+Tab: default -> acceptEdits -> plan -> default. */
  cyclePermissionMode(): PermissionMode {
    return this.permissionGate.cyclePermissionMode();
  }
  /** Settings đã gộp và lọc độ tin cậy mà mọi quyết định đều đọc từ đó (ADR 0061). */
  permissionSettings(): PermissionSettingsSnapshot {
    return this.permissionGate.permissionSettings();
  }
  permissionRules(): PermissionRuleSet {
    return this.permissionGate.permissionRules();
  }
  addPermissionRule(
    effect: PermissionRuleEffect,
    rule: string,
    scope: PermissionSettingsScope = 'local',
  ): PermissionRuleSet {
    return this.permissionGate.addPermissionRule(effect, rule, scope);
  }
  removePermissionRule(
    effect: PermissionRuleEffect,
    rule: string,
    scope: PermissionSettingsScope = 'local',
  ): PermissionRuleSet {
    return this.permissionGate.removePermissionRule(effect, rule, scope);
  }
  updateSandbox(patch: SandboxSettingsPatch): PermissionSettingsSnapshot {
    return this.permissionGate.updateSandbox(patch);
  }
  async sandboxDependencies(): Promise<SandboxDependenciesReport> {
    return this.permissionGate.sandboxDependencies();
  }
  addAdditionalDirectory(directory: string, options: {persist?: boolean} = {}): string {
    return this.permissionGate.addAdditionalDirectory(directory, options);
  }
  toolsEnabled(): boolean {
    return this.permissionGate.toolsEnabled();
  }
  setToolsEnabled(enabled: boolean): void {
    this.permissionGate.setToolsEnabled(enabled);
  }
  workspaceTrusted(): boolean {
    return this.permissionGate.workspaceTrusted();
  }
  trustWorkspace(): void {
    this.permissionGate.trustWorkspace();
  }
  listToolGrants(): string[] {
    return this.permissionGate.listToolGrants();
  }
  revokeToolGrants(): void {
    this.permissionGate.revokeToolGrants();
  }
  listPermissions(): PermissionPromptRequest[] {
    return this.permissionGate.listPermissions();
  }
  listPendingPermissions(): PermissionPromptRequest[] {
    return this.permissionGate.listPendingPermissions();
  }
  enqueuePermissionRequest(input: EnqueuePermissionInput): PermissionPromptRequest {
    return this.permissionGate.enqueuePermissionRequest(input);
  }
  resolvePermission(
    approvalId: string,
    scopeHash: string,
    decision: PermissionResolutionScope,
  ): PermissionPromptResolution {
    return this.permissionGate.resolvePermission(approvalId, scopeHash, decision);
  }
  requestPermission(
    input: RequestPermissionInput,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
    onDenialReason?: (reason: PermissionDenialReason) => void,
  ): Promise<PermissionResolutionScope> {
    return this.permissionGate.requestPermission(input, signal, onPromptUnavailable, onDenialReason);
  }
  authorizeNetwork(
    host: string,
    port: number,
    signal?: AbortSignal,
    onDenialReason?: (reason: PermissionDenialReason) => void,
  ): Promise<boolean> {
    return this.permissionGate.authorizeNetwork(host, port, signal, onDenialReason);
  }
  approvePendingSettings(path: string, persist: boolean): void {
    this.permissionGate.approvePendingSettings(path, persist);
  }
  setPromptsAvailable(available: boolean): void {
    this.permissionGate.setPromptsAvailable(available);
  }
  setSettingsTrustPrompts(enabled: boolean): void {
    this.permissionGate.setSettingsTrustPrompts(enabled);
  }
  reviewSettingsTrust(): void {
    this.permissionGate.reviewSettingsTrust();
  }
  dismissPermissionDialog(approvalId: string): PermissionPromptResolution {
    return this.permissionGate.dismissPermissionDialog(approvalId);
  }

  // ---- Ngân sách turn, chế độ & chỉ dẫn ----
  currentTurnId(): string | undefined {
    return this.sessions.currentTurnId();
  }
  defaultTurnBudget(): {value: TurnBudget | undefined; source: 'default' | 'user'} {
    return this.sessions.defaultTurnBudget();
  }
  setDefaultTurnBudget(budget: TurnBudget | null): void {
    this.sessions.setDefaultTurnBudget(budget);
  }
  turnBudget(): TurnBudget | undefined {
    return this.sessions.turnBudget();
  }
  setTurnBudget(budget: TurnBudget | null): TurnBudget | undefined {
    return this.sessions.setTurnBudget(budget);
  }
  additionalInstructions(): string | undefined {
    return this.sessions.additionalInstructions();
  }
  setAdditionalInstructions(text: string | undefined): void {
    this.sessions.setAdditionalInstructions(text);
  }
  mode(): AgentMode {
    return this.sessions.mode();
  }
  setMode(mode: AgentMode): AgentMode {
    return this.sessions.setMode(mode);
  }
  cycleMode(): AgentMode {
    return this.sessions.cycleMode();
  }
  isSending(): boolean {
    return this.sessions.isSending();
  }

  // ---- Giao diện, chủ đề & tuỳ chọn ----
  appearanceSource(key: keyof AppearanceConfig): 'default' | 'user' | 'workspace' {
    return this.workspaceResources.appearanceSource(key);
  }
  appearanceNotices(): readonly string[] {
    return this.workspaceResources.appearanceNotices();
  }
  getAppearance(projectScoped = true): AppearanceConfig {
    return this.workspaceResources.getAppearance(projectScoped);
  }
  updateAppearance(patch: PartialAppearanceConfig, scope: 'global' | 'project' = 'global'): AppearanceConfig {
    return this.workspaceResources.updateAppearance(patch, scope);
  }
  loadCustomThemes(): {themes: ThemeManifest[]; errors: {file: string; message: string}[]} {
    return this.workspaceResources.loadCustomThemes();
  }
  saveCustomTheme(manifest: ThemeManifest): ThemeManifest {
    return this.workspaceResources.saveCustomTheme(manifest);
  }
  removeCustomTheme(id: string): boolean {
    return this.workspaceResources.removeCustomTheme(id);
  }
  userPreferences(): UserPreferences {
    return this.workspaceResources.userPreferences();
  }
  updateUserPreferences(patch: Partial<UserPreferences>): UserPreferences {
    return this.workspaceResources.updateUserPreferences(patch);
  }
  onboardingState() {
    return this.workspaceResources.onboardingState();
  }
  completeOnboardingStep(id: string): void {
    this.workspaceResources.completeOnboardingStep(id);
  }
  editorMode(): EditorMode {
    return this.workspaceResources.editorMode();
  }
  setEditorMode(mode: EditorMode): void {
    this.workspaceResources.setEditorMode(mode);
  }
  subscribeEditorMode(listener: () => void): () => void {
    return this.workspaceResources.subscribeEditorMode(listener);
  }

  // ---- Memory, skill, ngữ cảnh dự án & workspace ----
  memories(): MemoryInfo[] {
    return this.workspaceResources.memories();
  }
  lessons(): Lesson[] {
    return this.workspaceResources.lessons();
  }
  async disableLesson(id: string): Promise<void> {
    this.workspaceResources.lessonAction(id, 'disable');
  }
  async deleteLesson(id: string): Promise<void> {
    this.workspaceResources.lessonAction(id, 'delete');
  }
  async resetLesson(id: string): Promise<void> {
    this.workspaceResources.lessonAction(id, 'reset');
  }
  memoryDirectory(): string | null {
    return this.workspaceResources.memoryDirectory();
  }
  async openMemoryDirectory(): Promise<void> {
    await this.workspaceResources.openMemoryDirectory();
  }
  async readMemory(name: string): Promise<ToolResult> {
    return this.workspaceResources.memoryAction('read', name);
  }
  async deleteMemory(name: string): Promise<ToolResult> {
    return this.workspaceResources.memoryAction('delete', name);
  }
  async writeMemory(entry: MemoryWrite): Promise<ToolResult> {
    return this.workspaceResources.writeMemory(entry);
  }
  skills(): SkillsReport {
    return this.workspaceResources.skills();
  }
  reloadSkills(): SkillsReport {
    return this.workspaceResources.reloadSkills();
  }
  saveSkillOverrides(changes: Readonly<Record<string, SkillVisibility>>): void {
    this.workspaceResources.saveSkillOverrides(changes);
  }
  skillForCommand(input: string) {
    return this.workspaceResources.skillForCommand(input);
  }
  isSkillCommand(input: string): boolean {
    return this.workspaceResources.isSkillCommand(input);
  }
  projectContext(): ProjectContextReport | null {
    return this.workspaceResources.projectContext();
  }
  workspace(): string {
    return this.ports.workspace;
  }
  listWorkspaceFiles(query?: string): string[] {
    return this.workspaceResources.listWorkspaceFiles(query);
  }
  getWorkspaceDiff(options: WorkspaceDiffOptions = {}): WorkspaceDiffReport {
    return this.workspaceResources.getWorkspaceDiff(options);
  }
  async refreshWorkspaceDiff(options: WorkspaceDiffOptions = {}): Promise<WorkspaceDiffReport> {
    return this.workspaceResources.refreshWorkspaceDiff(options);
  }
  reviewEvidence(files: readonly WorkspaceDiffFile[]): (WorkspaceDiffFile & {contentWithheld?: true})[] {
    return this.workspaceResources.reviewEvidence(files);
  }

  // ---- Plugin, hook, tác vụ định kỳ, batch & câu hỏi phụ ----
  plugins(): PluginSnapshot {
    return this.workspaceResources.plugins();
  }
  async managePlugin(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult> {
    return this.workspaceResources.managePlugin(action, signal);
  }
  async reloadPlugins(signal?: AbortSignal): Promise<PluginSnapshot> {
    return this.workspaceResources.reloadPlugins(signal);
  }
  hooks(): HooksSnapshot {
    return this.workspaceResources.hooks();
  }
  async hooksManager(): Promise<HooksManagerSnapshot> {
    return this.workspaceResources.hooksManager();
  }
  async manageHooks(action: HookManagementAction, signal?: AbortSignal): Promise<HookManagementResult> {
    return this.workspaceResources.manageHooks(action, signal);
  }
  onHookRan(listener: (event: HookRanEvent) => void): () => void {
    return this.notifications.onHookRan(listener);
  }
  scheduledJobs(sessionId = this.sessions.currentSession()?.id): ScheduledJobView[] {
    return this.automationAndExports.scheduledJobs(sessionId);
  }
  startScheduledJob(spec: ScheduledJobSpec): ScheduledJobView {
    return this.automationAndExports.startScheduledJob(spec);
  }
  stopScheduledJob(
    idOrAll = 'all',
    sessionId = this.sessions.currentSession()?.id,
    reason?: string,
  ): ScheduledJobView[] {
    return this.automationAndExports.stopScheduledJob(idOrAll, sessionId, reason);
  }
  observeScheduledJobs(listener: (event: ScheduledJobEvent) => void): () => void {
    return this.automationAndExports.observeScheduledJobs(listener);
  }
  setScheduledTurnExecutor(
    executor?: (
      job: ScheduledJobView,
      iteration: number,
      signal: AbortSignal,
    ) => Promise<{text?: string; costUSD?: number}>,
  ): void {
    this.automationAndExports.setScheduledTurnExecutor(executor);
  }
  async executeScheduledTurn(
    job: ScheduledJobView,
    iteration: number,
    signal: AbortSignal,
  ): Promise<{text?: string; costUSD?: number}> {
    return this.automationAndExports.executeScheduledTurn(job, iteration, signal);
  }
  goal(sessionId = this.sessions.currentSession()?.id): GoalView | null {
    return this.automationAndExports.goal(sessionId);
  }
  startGoal(spec: GoalStartSpec): GoalView {
    return this.automationAndExports.startGoal(spec);
  }
  pauseGoal(reason?: string, sessionId = this.sessions.currentSession()?.id): GoalView | null {
    return this.automationAndExports.pauseGoal(reason, sessionId);
  }
  resumeGoal(sessionId = this.sessions.currentSession()?.id): GoalView {
    return this.automationAndExports.resumeGoal(sessionId);
  }
  clearGoal(sessionId = this.sessions.currentSession()?.id): boolean {
    return this.automationAndExports.clearGoal(sessionId);
  }
  async waitForGoal(signal?: AbortSignal, sessionId = this.sessions.currentSession()?.id): Promise<GoalView | null> {
    return this.automationAndExports.waitForGoal(signal, sessionId);
  }
  observeGoal(listener: (event: GoalEvent) => void): () => void {
    return this.automationAndExports.observeGoal(listener);
  }
  setGoalTurnExecutor(
    executor?: (
      prompt: string,
      context: {goal: GoalView; turn: number},
      signal: AbortSignal,
    ) => Promise<GoalTurnExecutionResult>,
  ): void {
    this.automationAndExports.setGoalTurnExecutor(executor);
  }
  async executeGoalTurn(
    prompt: string,
    context: {goal: GoalView; turn: number},
    signal: AbortSignal,
  ): Promise<GoalTurnExecutionResult> {
    return this.automationAndExports.executeGoalTurn(prompt, context, signal);
  }
  async runBatch(
    request: BatchRunRequest,
    options?: {signal?: AbortSignal; onProgress?: (items: readonly BatchTaskItemView[]) => void},
  ): Promise<BatchRunResult> {
    return this.automationAndExports.runBatch(request, options);
  }
  async askSideQuestion(
    question: string,
    options?: AbortSignal | AskSideQuestionOptions,
  ): Promise<{text: string; usage?: Usage}> {
    return this.automationAndExports.askSideQuestion(question, options);
  }
  async runShellCommand(
    command: string,
    options: {signal?: AbortSignal; onOutput?: (chunk: CommandOutputChunk) => void; callId?: string} = {},
  ): Promise<ToolResult & {learnedLesson?: LessonLearnedEvent}> {
    return this.sessions.runShellCommand(command, options);
  }

  // ---- MCP ----
  mcpStatus(): McpStatusReport {
    return this.workspaceResources.mcpStatus();
  }
  mcpServers(): McpServersSnapshot {
    return this.workspaceResources.mcpServers();
  }
  mcpPrompts(): McpPromptView[] {
    return this.automationAndExports.mcpPrompts();
  }
  isMcpPromptCommand(raw: string): boolean {
    return this.automationAndExports.isMcpPromptCommand(raw);
  }
  async resolveMcpPrompt(raw: string, signal?: AbortSignal): Promise<McpPromptResolution> {
    return this.automationAndExports.resolveMcpPrompt(raw, signal);
  }
  async mcpManager(): Promise<McpManagerSnapshot> {
    return this.workspaceResources.mcpManager();
  }
  async manageMcp(action: McpManagementAction, signal?: AbortSignal): Promise<McpManagementResult> {
    return this.workspaceResources.manageMcp(action, signal);
  }
  invalidateMcpPermissions(): void {
    this.permissionGate.invalidateMcpPermissions();
  }
  notifyMcpStatusChanged(): void {
    this.notifyStateChange();
  }
  webSearchStatus(): WebSearchStatus {
    return this.workspaceResources.webSearchStatus();
  }
  async updateWebSearch(patch: WebSearchConfigPatch): Promise<WebSearchStatus> {
    return this.workspaceResources.updateWebSearch(patch);
  }
  async testWebSearch(provider?: WebSearchProviderId, signal?: AbortSignal): Promise<WebSearchTestResult> {
    return this.workspaceResources.testWebSearch(provider, signal);
  }
  notifyWebSearchStatusChanged(): void {
    this.notifyStateChange();
  }
  voiceStatus(): VoiceStatus {
    return this.workspaceResources.voiceStatus();
  }
  async updateVoice(patch: VoiceConfigPatch): Promise<VoiceStatus> {
    return this.workspaceResources.updateVoice(patch);
  }
  async testVoice(target?: string, signal?: AbortSignal): Promise<VoiceTestResult> {
    return this.workspaceResources.testVoice(target, signal);
  }
  async transcribeVoice(request: VoiceTranscriptionRequest, signal?: AbortSignal): Promise<VoiceTranscriptionResult> {
    return this.workspaceResources.transcribeVoice(request, signal);
  }
  notifyVoiceStatusChanged(): void {
    this.notifyStateChange();
  }

  // ---- Khả năng hỗ trợ, sự kiện phản ứng & tương tác ----
  availableTools(): string[] {
    return this.workspaceResources.availableTools();
  }
  capabilities(): BackendCapabilitiesReport {
    return this.workspaceResources.capabilities();
  }
  currentReactiveEvent(): ReactiveAgentEvent {
    return this.notifications.currentReactiveEvent();
  }
  emitReactiveEvent(kind: ReactiveAgentEventKind, detail?: string): ReactiveAgentEvent {
    return this.notifications.emitReactiveEvent(kind, detail);
  }
  onReactiveEvent(listener: (event: ReactiveAgentEvent) => void): () => void {
    return this.notifications.onReactiveEvent(listener);
  }
  onInteractionEvent(listener: (event: InteractionEvent) => void): () => void {
    return this.notifications.onInteractionEvent(listener);
  }

  // ---- Kế hoạch, câu hỏi người dùng, subagent & tác vụ nền ----
  plan(): PlanState | null {
    return this.planAndQuestions.plan();
  }
  planUpdated(): void {
    this.planAndQuestions.planUpdated();
  }
  pendingPlanApproval(): PlanProposal | null {
    return this.planAndQuestions.pendingPlanApproval();
  }
  planProposal(): PlanProposal | null {
    return this.planAndQuestions.planProposal();
  }
  onPlanProposed(listener: (proposal: PlanProposal) => void): () => void {
    return this.planAndQuestions.onPlanProposed(listener);
  }
  canEnterPlanMode(): boolean {
    return this.planAndQuestions.canEnterPlanMode();
  }
  enterPlanMode(options?: {reason?: string; title?: string}): {mode: 'plan'; path?: string} {
    return this.planAndQuestions.enterPlanMode(options);
  }
  savePlanDraft(text: string, options?: {title?: string; source?: 'agent' | 'user'}): PlanProposal {
    return this.planAndQuestions.savePlanDraft(text, options);
  }
  canProposePlan(): boolean {
    return this.planAndQuestions.canProposePlan();
  }
  proposePlan(plan: string, signal?: AbortSignal, title?: string): Promise<PlanApprovalOutcome> {
    return this.planAndQuestions.proposePlan(plan, signal, title);
  }
  editPlanProposal(text: string, expected?: {id: string; expectedRevision: number}): PlanProposal {
    return this.planAndQuestions.editPlanProposal(text, expected);
  }
  resolvePlanApproval(resolution: PlanApprovalResolution): void {
    this.planAndQuestions.resolvePlanApproval(resolution);
  }
  setUserInputAvailable(available: boolean): void {
    this.planAndQuestions.setUserInputAvailable(available);
  }
  userInputReady(): boolean {
    return this.planAndQuestions.userInputReady();
  }
  listPendingQuestions(): PendingQuestion[] {
    return this.planAndQuestions.listPendingQuestions();
  }
  askUser(questions: UserQuestion[], signal?: AbortSignal): Promise<UserInputOutcome> {
    return this.planAndQuestions.askUser(questions, signal);
  }
  answerQuestion(questionId: string, answers: UserAnswers): void {
    this.planAndQuestions.answerQuestion(questionId, answers);
  }
  dismissQuestion(questionId: string): void {
    this.planAndQuestions.dismissQuestion(questionId);
  }
  subagents(sessionId = this.sessions.currentSession()?.id): SubagentSummaryView[] {
    return this.workspaceResources.subagents(sessionId);
  }
  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    return this.workspaceResources.inspectSubagent(agentId);
  }
  agentTypes(): AgentTypesReport {
    return this.workspaceResources.agentTypes();
  }
  stopSubagent(agentId: string): boolean {
    return this.workspaceResources.stopSubagent(agentId);
  }
  async sendSubagentMessage(agentId: string, message: string, signal?: AbortSignal): Promise<ToolResult> {
    return this.workspaceResources.sendSubagentMessage(agentId, message, signal);
  }
  onSubagentNotice(listener: (notice: SubagentNotice) => void): () => void {
    return this.workspaceResources.onSubagentNotice(listener);
  }
  backgroundTasks(sessionId = this.sessions.currentSession()?.id): BackgroundTask[] {
    return this.workspaceResources.backgroundTasks(sessionId);
  }
  async stopBackgroundTask(id: string, options?: BackgroundTaskStopOptions): Promise<boolean> {
    return this.workspaceResources.stopBackgroundTask(id, options);
  }
  backgroundCurrentTask(): BackgroundTask | undefined {
    return this.workspaceResources.backgroundCurrentTask();
  }
  onDesktopNotification(listener: (event: DesktopNotificationEvent) => void): () => void {
    return this.notifications.onDesktopNotification(listener);
  }
  onBackgroundTaskEvent(listener: (event: BackgroundTaskEvent) => void): () => void {
    return this.workspaceResources.onBackgroundTaskEvent(listener);
  }

  // ---- Provider, tài khoản & mô hình ----
  status(projectScoped = false) {
    const project = projectScoped ? this.ports.workspace : undefined;
    const state = this.ports.settings.read();
    const currentSession = this.sessions.currentSession();
    const selection =
      currentSession?.selection ?? this.sessions.sessionSelection() ?? this.ports.resolveSelection(project);
    const activeAccount = selection
      ? (state.accounts.find(a => a.id === selection.accountId) ?? null)
      : state.activeAccountId
        ? (state.accounts.find(a => a.id === state.activeAccountId) ?? null)
        : null;
    const activeProvider = activeAccount
      ? (state.providers.find(p => p.id === activeAccount.providerId) ?? null)
      : null;
    let activeModel: ModelInfo | null = null;
    if (activeAccount && selection) {
      try {
        activeModel = this.ports.cachedModels(activeAccount).find(m => m.id === selection.modelId) ?? null;
      } catch {
        activeModel = null;
      }
    }
    const usage = this.sessions.getOrComputeStatusUsage();
    const toolsAllowed = this.permissionGate.toolsEnabled();
    const executionBackend = activeProvider ? executionBackendFor({toolsEnabled: toolsAllowed}) : null;
    const activeModelId = activeModel?.id ?? selection?.modelId ?? null;
    const workspaceReadStatus = !toolsAllowed
      ? 'disabled'
      : !activeModel || executionBackend?.kind !== 'hannes' || activeModel.capabilities.tools === 'unsupported'
        ? 'unavailable'
        : 'read-only';
    return {
      workspace: this.ports.workspace,
      sandboxBlockedOperations: this.permissionGate.getSandboxBlockedOperations(),
      mode: this.sessions.mode(),
      permissionMode: this.permissionGate.permissionMode(),
      sandbox: this.permissionGate.sandboxSummary(),
      bypassAvailable: this.permissionGate.initialPermissionMode() === 'bypassPermissions',
      executionBackend,
      toolsEnabled: workspaceReadStatus === 'read-only',
      providers: state.providers,
      accounts: state.accounts,
      activeAccount,
      activeProvider,
      selection,
      activeModel,
      workspaceReadStatus,
      activeSessionId: currentSession?.id ?? null,
      sessionTitle: currentSession?.title ?? null,
      messageCount: currentSession?.messages.length ?? 0,
      lastUsage: usage.last?.usage ?? this.sessions.lastUsage(),
      usage,
      reasoningEffort:
        activeAccount && activeModel ? this.accountsAndModels.effort(activeAccount.id, activeModel) : null,
      fastMode: this.accountsAndModels.fastModeFor(currentSession?.id, activeProvider, activeModelId),
      fastModeSupported: supportsFastMode(activeProvider, activeModelId),
      phase: this.notifications.currentReactiveEvent().kind,
      pendingPermissions: this.listPendingPermissions().length,
      terminalRuntime: this.workspaceResources.effectiveTerminalRuntime(),
      capabilities: this.capabilities(),
    };
  }
  async beginProviderAuth(providerId: string, methodId?: string, signal?: AbortSignal): Promise<ProviderAuthChallenge> {
    return this.accountsAndModels.beginProviderAuth(providerId, methodId, signal);
  }
  async cancelProviderAuth(challengeId: string): Promise<void> {
    return this.accountsAndModels.cancelProviderAuth(challengeId);
  }
  providerAuthProgress(challengeId: string): ProviderAuthProgress {
    return this.accountsAndModels.providerAuthProgress(challengeId);
  }
  listIntegrations(): Integration[] {
    return this.accountsAndModels.listIntegrations();
  }
  listProviders(): Provider[] {
    return this.accountsAndModels.listProviders();
  }
  listProviderPresets(): Provider[] {
    return this.accountsAndModels.listProviderPresets();
  }
  addProvider(provider: Provider): Provider {
    return this.accountsAndModels.addProvider(provider);
  }
  updateProvider(previousId: string, provider: Provider): Provider {
    return this.accountsAndModels.updateProvider(previousId, provider);
  }
  validateCustomProvider(provider: Provider): string | null {
    return this.accountsAndModels.validateCustomProvider(provider);
  }
  removeProvider(id: string): void {
    this.accountsAndModels.removeProvider(id);
  }
  async removeCustomProvider(id: string): Promise<void> {
    return this.accountsAndModels.removeCustomProvider(id);
  }
  async fetchCustomModels(input: FetchCustomModelsInput, signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.accountsAndModels.fetchCustomModels(input, signal);
  }
  recentModels(): Selection[] {
    return this.accountsAndModels.recentModels();
  }
  async quickConnectProvider(
    input: QuickConnectProviderInput,
    signal?: AbortSignal,
  ): Promise<QuickConnectProviderResult> {
    return this.accountsAndModels.quickConnectProvider(input, signal);
  }
  listAccounts(): Account[] {
    return this.accountsAndModels.listAccounts();
  }
  async connectAccount(input: ConnectAccountInput, signal?: AbortSignal): Promise<Account> {
    return this.accountsAndModels.connectAccount(input, signal);
  }
  async verifyAccount(signal?: AbortSignal, options?: VerifyAccountOptions): Promise<AccountVerification> {
    return this.accountsAndModels.verifyAccount(signal, options);
  }
  async diagnose(signal?: AbortSignal, generate = false): Promise<string> {
    return this.accountsAndModels.diagnose(signal, generate);
  }
  useAccount(idOrAlias: string): Account {
    return this.accountsAndModels.useAccount(idOrAlias);
  }
  renameAccount(idOrAlias: string, newAlias: string): Account {
    return this.accountsAndModels.renameAccount(idOrAlias, newAlias);
  }
  async logoutAccount(idOrAlias: string, remove = true): Promise<void> {
    return this.accountsAndModels.logoutAccount(idOrAlias, remove);
  }
  async discoverModels(options?: {
    accountId?: string;
    offline?: boolean;
    all?: boolean;
    query?: string;
    capability?: keyof ModelInfo['capabilities'];
    signal?: AbortSignal;
  }) {
    return this.accountsAndModels.discoverModels(options);
  }
  refreshModelMetadata(
    options: {accountId?: string; modelId?: string; effortOnly?: boolean; offline?: boolean} = {},
  ): Promise<void> | undefined {
    return this.accountsAndModels.refreshModelMetadata(options);
  }
  cachedModels(accountId?: string): ModelInfo[] {
    return this.accountsAndModels.cachedModels(accountId);
  }
  addManualModel(modelId: string, accountId?: string): ModelInfo {
    return this.accountsAndModels.addManualModel(modelId, accountId);
  }
  selectModel(
    modelId: string,
    options?: {accountId?: string; projectScoped?: boolean; scope?: 'session'; freshContext?: boolean},
  ): Selection {
    return this.accountsAndModels.selectModel(modelId, options);
  }
  imageModelStatus(): ImageModelStatus {
    return this.accountsAndModels.imageModelStatus();
  }
  selectImageModel(selection: Selection | null): ImageModelStatus {
    return this.accountsAndModels.selectImageModel(selection);
  }
  setReasoningEffort(value: string, options?: {scope: 'session'}): void {
    this.accountsAndModels.setReasoningEffort(value, options);
  }
  setFastMode(enabled: boolean): void {
    this.accountsAndModels.setFastMode(enabled);
  }
  async switchAccount(
    reference: string,
    continueHistory = false,
    modelId?: string,
    signal?: AbortSignal,
  ): Promise<Account> {
    return this.accountsAndModels.switchAccount(reference, continueHistory, modelId, signal);
  }

  // ---- Session, turn, steering, hàng đợi, compaction & đo lường ----
  listSessions(): SessionSummary[] {
    return this.sessions.listSessions();
  }
  listAllSessions(): SessionSummary[] {
    return this.sessions.listAllSessions();
  }
  getSession(id: string): SessionRecord | undefined {
    return this.sessions.getSession(id);
  }
  createSession(projectScoped = false): {id: string; selection: Selection; messages: Message[]} {
    return this.sessions.createSession(projectScoped);
  }
  resumeSession(id: string): {id: string; selection: Selection; messages: Message[]} {
    return this.sessions.resumeSession(id);
  }
  forkSession(id = this.sessions.currentSession()?.id): {id: string; selection: Selection; messages: Message[]} {
    return this.sessions.forkSession(id);
  }
  deleteSession(id: string): boolean {
    return this.sessions.deleteSession(id);
  }
  clearSessionView(): void {
    this.sessions.clearSessionView();
  }
  activeSession(): {id: string; selection: Selection; messages: Message[]} | null {
    return this.sessions.activeSession();
  }
  checkpoints(): CheckpointView[] {
    return this.sessions.checkpoints();
  }
  async createCommandFile(filename: string, content: string, signal?: AbortSignal): Promise<ToolResult> {
    return this.sessions.createCommandFile(filename, content, signal);
  }
  async renameCurrentSession(name?: string, signal?: AbortSignal): Promise<string> {
    return this.sessions.renameCurrentSession(name, signal);
  }
  async previewUndo(): Promise<UndoPreview | null> {
    return this.sessions.previewUndo();
  }
  async undoLast(input: UndoInput = {}, signal?: AbortSignal): Promise<UndoRedoOutcome> {
    return this.sessions.undoLast(input, signal);
  }
  async redo(signal?: AbortSignal): Promise<UndoRedoOutcome> {
    return this.sessions.redo(signal);
  }
  async rewind(
    input: {checkpointId: string; scope: RewindScope; instructions?: string},
    signal?: AbortSignal,
  ): Promise<RewindOutcome> {
    return this.sessions.rewind(input, signal);
  }
  exportSession(format: 'markdown' | 'json'): string {
    return this.automationAndExports.exportSession(format);
  }
  async *sendMessage(
    content: string,
    options?: {signal?: AbortSignal; maxOutputTokens?: number; maxEstimatedCostUSD?: number; projectScoped?: boolean},
  ): AsyncIterable<ModelEvent> {
    yield* this.sessions.sendMessage(content, options);
  }
  submitWhileBusy(content: string) {
    return this.sessions.submitWhileBusy(content);
  }
  takeQueuedMessage(): string | undefined {
    return this.sessions.takeQueuedMessage();
  }
  releaseQueuedMessage(sessionId?: string): void {
    this.sessions.releaseQueuedMessage(sessionId);
  }
  queuedMessages(): readonly string[] {
    return this.sessions.queuedMessages();
  }
  queuedInput(): readonly {steerId: string; content: string}[] {
    return this.sessions.queuedInput();
  }
  sendQueuedNow(): 'backgrounded' | 'interrupted' | 'idle' {
    return this.sessions.sendQueuedNow();
  }
  retractQueuedInput(): string {
    return this.sessions.retractQueuedInput();
  }
  retractQueuedEntries(options: RetractQueuedOptions = {}): QueuedInputEntry[] {
    return this.sessions.retractQueuedEntries(options);
  }
  promptHistory(input: {scope: PromptHistoryScope; limit?: number} = {scope: 'everywhere'}): PromptHistoryEntry[] {
    return this.sessions.promptHistory(input);
  }
  steerMessage(content: string): SteerOutcome {
    return this.sessions.steerMessage(content);
  }
  async compact(instructions?: string, options?: {signal?: AbortSignal}): Promise<CompactionOutcome> {
    return this.sessions.compact(instructions, options);
  }
  async supersedeRequirement(id: string, byId: string): Promise<void> {
    return this.sessions.supersedeRequirement(id, byId);
  }
  usage() {
    return this.sessions.usage();
  }
  sessionInterventions() {
    return this.sessions.sessionInterventions();
  }
  limits(): AccountLimits[] {
    return this.workspaceResources.limits();
  }
  refreshLimits(signal?: AbortSignal): Promise<void> {
    return this.workspaceResources.refreshLimits(signal);
  }
  context(draft = '') {
    return this.sessions.context(draft);
  }
}

/** Giao diện client dùng chung cho `LocalCosmewClient` trong tiến trình và `RemoteCosmewClient` từ xa. */
export type CosmewClient = Pick<LocalCosmewClient, keyof LocalCosmewClient>;

export {LocalCosmewClient as HannesClient};
