import type {
  AgentTypesReport,
  AppearanceConfig,
  Attachment,
  BackgroundTask,
  BackgroundTaskEvent,
  BackgroundTaskStopOptions,
  HookManagementAction,
  HookManagementResult,
  HooksManagerSnapshot,
  HooksSnapshot,
  Lesson,
  LessonAction,
  McpManagementAction,
  McpManagementResult,
  McpManagerSnapshot,
  McpServersSnapshot,
  MemoryInfo,
  MemoryWrite,
  PartialAppearanceConfig,
  PluginManagementAction,
  PluginManagementResult,
  PluginSnapshot,
  ProjectContextReport,
  SkillVisibility,
  SkillsReport,
  SubagentEvent,
  SubagentNotice,
  SubagentSummaryView,
  ThemeManifest,
  ToolResult,
  VoiceConfigPatch,
  VoiceStatus,
  VoiceTestResult,
  VoiceTranscriptionRequest,
  VoiceTranscriptionResult,
  WebSearchConfigPatch,
  WebSearchProviderId,
  WebSearchStatus,
  WebSearchTestResult,
  WorkspaceDiffFile,
  WorkspaceDiffOptions,
  WorkspaceDiffReport,
} from '@cosmew/contracts';
import type {AccountLimits} from '../../limits';
import type {
  BackendCapabilitiesReport,
  EditorMode,
  ImageAttachmentInput,
  ImageAttachmentView,
  McpStatusReport,
  TerminalRuntimeReport,
  UserPreferences,
} from '../types/client-types';
import {AttachmentsAndDiffManager} from './diff-and-checkpoints';
import {ExtensionsManager} from './extensions-manager';
import {PreferencesAndContextManager} from './preferences-and-context';
import {SubagentsAndTasksManager} from './subagents-and-tasks';
import type {WorkspaceResourcesHost} from './types';

export type {WorkspaceResourcesHost};

/**
 * Quản lý tệp đính kèm ảnh/prompt, tài nguyên workspace (memory, bài học, skill,
 * hook, plugin, quản lý máy chủ MCP, tệp/diff workspace), giám sát & điều khiển
 * subagent/tác vụ nền, hạn mức tài khoản cùng giao diện/tuỳ chọn người dùng.
 */
export class WorkspaceResourcesController {
  private readonly attachmentsAndDiff: AttachmentsAndDiffManager;
  private readonly preferencesAndContext: PreferencesAndContextManager;
  private readonly extensions: ExtensionsManager;
  private readonly subagentsAndTasks: SubagentsAndTasksManager;

  constructor(host: WorkspaceResourcesHost) {
    this.attachmentsAndDiff = new AttachmentsAndDiffManager(host);
    this.preferencesAndContext = new PreferencesAndContextManager(host);
    this.extensions = new ExtensionsManager(host);
    this.subagentsAndTasks = new SubagentsAndTasksManager(host);
  }

  // ---- Tệp đính kèm ----
  stagePromptAttachments(attachments: readonly Attachment[] | undefined): void {
    this.attachmentsAndDiff.stagePromptAttachments(attachments);
  }
  clearPromptAttachments(): void {
    this.attachmentsAndDiff.clearPromptAttachments();
  }
  clearAttachments(): void {
    this.attachmentsAndDiff.clearAttachments();
  }
  pendingImages(): readonly {view: ImageAttachmentView; attachment: Attachment}[] {
    return this.attachmentsAndDiff.pendingImages();
  }
  drainAttachmentsForSend(): Attachment[] {
    return this.attachmentsAndDiff.drainAttachmentsForSend();
  }
  attachImage(input: ImageAttachmentInput): Promise<ImageAttachmentView> {
    return this.attachmentsAndDiff.attachImage(input);
  }
  imageAttachments(): ImageAttachmentView[] {
    return this.attachmentsAndDiff.imageAttachments();
  }
  removeImageAttachment(id: string): boolean {
    return this.attachmentsAndDiff.removeImageAttachment(id);
  }

  // ---- Memory, Bài học & Skill ----
  memories(): MemoryInfo[] {
    return this.preferencesAndContext.memories();
  }
  lessons(): Lesson[] {
    return this.preferencesAndContext.lessons();
  }
  lessonAction(id: string, action: LessonAction): void {
    this.preferencesAndContext.lessonAction(id, action);
  }
  memoryDirectory(): string | null {
    return this.preferencesAndContext.memoryDirectory();
  }
  openMemoryDirectory(): Promise<void> {
    return this.preferencesAndContext.openMemoryDirectory();
  }
  writeMemory(entry: MemoryWrite): Promise<ToolResult> {
    return this.preferencesAndContext.writeMemory(entry);
  }
  memoryAction(action: 'read' | 'delete', name: string): Promise<ToolResult> {
    return this.preferencesAndContext.memoryAction(action, name);
  }
  skills(): SkillsReport {
    return this.preferencesAndContext.skills();
  }
  saveSkillOverrides(changes: Readonly<Record<string, SkillVisibility>>): void {
    this.preferencesAndContext.saveSkillOverrides(changes);
  }
  skillForCommand(input: string) {
    return this.preferencesAndContext.skillForCommand(input);
  }
  isSkillCommand(input: string): boolean {
    return this.preferencesAndContext.isSkillCommand(input);
  }
  reloadSkills(): SkillsReport {
    return this.preferencesAndContext.reloadSkills();
  }
  projectContext(): ProjectContextReport | null {
    return this.preferencesAndContext.projectContext();
  }

  // ---- Plugin, Hook, MCP & Năng lực ----
  plugins(): PluginSnapshot {
    return this.extensions.plugins();
  }
  managePlugin(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult> {
    return this.extensions.managePlugin(action, signal);
  }
  reloadPlugins(signal?: AbortSignal): Promise<PluginSnapshot> {
    return this.extensions.reloadPlugins(signal);
  }
  mcpStatus(): McpStatusReport {
    return this.extensions.mcpStatus();
  }
  mcpManager(): Promise<McpManagerSnapshot> {
    return this.extensions.mcpManager();
  }
  manageMcp(action: McpManagementAction, signal?: AbortSignal): Promise<McpManagementResult> {
    return this.extensions.manageMcp(action, signal);
  }
  webSearchStatus(): WebSearchStatus {
    return this.extensions.webSearchStatus();
  }
  updateWebSearch(patch: WebSearchConfigPatch): Promise<WebSearchStatus> {
    return this.extensions.updateWebSearch(patch);
  }
  testWebSearch(provider?: WebSearchProviderId, signal?: AbortSignal): Promise<WebSearchTestResult> {
    return this.extensions.testWebSearch(provider, signal);
  }
  voiceStatus(): VoiceStatus {
    return this.extensions.voiceStatus();
  }
  updateVoice(patch: VoiceConfigPatch): Promise<VoiceStatus> {
    return this.extensions.updateVoice(patch);
  }
  testVoice(target?: string, signal?: AbortSignal): Promise<VoiceTestResult> {
    return this.extensions.testVoice(target, signal);
  }
  transcribeVoice(request: VoiceTranscriptionRequest, signal?: AbortSignal): Promise<VoiceTranscriptionResult> {
    return this.extensions.transcribeVoice(request, signal);
  }
  hooksManager(): Promise<HooksManagerSnapshot> {
    return this.extensions.hooksManager();
  }
  manageHooks(action: HookManagementAction, signal?: AbortSignal): Promise<HookManagementResult> {
    return this.extensions.manageHooks(action, signal);
  }
  hooks(): HooksSnapshot {
    return this.extensions.hooks();
  }
  mcpServers(): McpServersSnapshot {
    return this.extensions.mcpServers();
  }
  availableTools(): string[] {
    return this.extensions.availableTools();
  }
  capabilities(): BackendCapabilitiesReport {
    return this.extensions.capabilities();
  }
  effectiveTerminalRuntime(): TerminalRuntimeReport {
    return this.extensions.effectiveTerminalRuntime();
  }

  // ---- Subagent & Tác vụ nền ----
  subagents(sessionId?: string): SubagentSummaryView[] {
    return this.subagentsAndTasks.subagents(sessionId);
  }
  backgroundTasks(sessionId?: string): BackgroundTask[] {
    return this.subagentsAndTasks.backgroundTasks(sessionId);
  }
  stopBackgroundTask(id: string, options?: BackgroundTaskStopOptions): Promise<boolean> {
    return this.subagentsAndTasks.stopBackgroundTask(id, options);
  }
  backgroundCurrentTask(): BackgroundTask | undefined {
    return this.subagentsAndTasks.backgroundCurrentTask();
  }
  handleSubagentEvent(parentSessionId: string, event: SubagentEvent): void {
    this.subagentsAndTasks.handleSubagentEvent(parentSessionId, event);
  }
  onBackgroundTaskEvent(listener: (event: BackgroundTaskEvent) => void): () => void {
    return this.subagentsAndTasks.onBackgroundTaskEvent(listener);
  }
  handleBackgroundTaskEvent(event: BackgroundTaskEvent): void {
    this.subagentsAndTasks.handleBackgroundTaskEvent(event);
  }
  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    return this.subagentsAndTasks.inspectSubagent(agentId);
  }
  agentTypes(): AgentTypesReport {
    return this.subagentsAndTasks.agentTypes();
  }
  stopSubagent(agentId: string): boolean {
    return this.subagentsAndTasks.stopSubagent(agentId);
  }
  abortSubagentMessages(): void {
    this.subagentsAndTasks.abortSubagentMessages();
  }
  abortStaleSubagentMessages(): void {
    this.subagentsAndTasks.abortStaleSubagentMessages();
  }
  sendSubagentMessage(agentId: string, message: string, signal?: AbortSignal): Promise<ToolResult> {
    return this.subagentsAndTasks.sendSubagentMessage(agentId, message, signal);
  }
  onSubagentNotice(listener: (notice: SubagentNotice) => void): () => void {
    return this.subagentsAndTasks.onSubagentNotice(listener);
  }
  handleSubagentNotice(notice: SubagentNotice): void {
    this.subagentsAndTasks.handleSubagentNotice(notice);
  }

  // ---- Hạn mức ----
  limits(): AccountLimits[] {
    return this.attachmentsAndDiff.limits();
  }
  refreshLimits(signal?: AbortSignal): Promise<void> {
    return this.attachmentsAndDiff.refreshLimits(signal);
  }

  // ---- Giao diện, Tuỳ chọn & Diff Workspace ----
  appearanceSource(key: keyof AppearanceConfig): 'default' | 'user' | 'workspace' {
    return this.preferencesAndContext.appearanceSource(key);
  }
  userPreferences(): UserPreferences {
    return this.preferencesAndContext.userPreferences();
  }
  updateUserPreferences(patch: Partial<UserPreferences>): UserPreferences {
    return this.preferencesAndContext.updateUserPreferences(patch);
  }
  onboardingState() {
    return this.preferencesAndContext.onboardingState();
  }
  completeOnboardingStep(id: string): void {
    this.preferencesAndContext.completeOnboardingStep(id);
  }
  editorMode(): EditorMode {
    return this.preferencesAndContext.editorMode();
  }
  setEditorMode(mode: EditorMode): void {
    this.preferencesAndContext.setEditorMode(mode);
  }
  subscribeEditorMode(listener: () => void): () => void {
    return this.preferencesAndContext.subscribeEditorMode(listener);
  }
  appearanceNotices(): readonly string[] {
    return this.preferencesAndContext.appearanceNotices();
  }
  getAppearance(projectScoped = true): AppearanceConfig {
    return this.preferencesAndContext.getAppearance(projectScoped);
  }
  updateAppearance(patch: PartialAppearanceConfig, scope: 'global' | 'project' = 'global'): AppearanceConfig {
    return this.preferencesAndContext.updateAppearance(patch, scope);
  }
  loadCustomThemes(): {themes: ThemeManifest[]; errors: {file: string; message: string}[]} {
    return this.preferencesAndContext.loadCustomThemes();
  }
  saveCustomTheme(manifest: ThemeManifest): ThemeManifest {
    return this.preferencesAndContext.saveCustomTheme(manifest);
  }
  removeCustomTheme(id: string): boolean {
    return this.preferencesAndContext.removeCustomTheme(id);
  }
  listWorkspaceFiles(query?: string): string[] {
    return this.attachmentsAndDiff.listWorkspaceFiles(query);
  }
  getWorkspaceDiff(options: WorkspaceDiffOptions = {}): WorkspaceDiffReport {
    return this.attachmentsAndDiff.getWorkspaceDiff(options);
  }
  refreshWorkspaceDiff(options: WorkspaceDiffOptions = {}): Promise<WorkspaceDiffReport> {
    return this.attachmentsAndDiff.refreshWorkspaceDiff(options);
  }
  reviewEvidence(files: readonly WorkspaceDiffFile[]): (WorkspaceDiffFile & {contentWithheld?: true})[] {
    return this.attachmentsAndDiff.reviewEvidence(files);
  }
}
