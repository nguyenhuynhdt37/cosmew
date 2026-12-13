import {
  isSessionInScope,
  CosmewError,
  SKILL_VISIBILITIES,
  agentMessageInputSchema,
  appearanceSchema,
  defaultAppearance,
  lessonIdSchema,
  memoryWriteSchema,
  partialAppearanceSchema,
  type AgentTypesReport,
  type AppearanceConfig,
  type Attachment,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type BackgroundTaskStopOptions,
  type HookManagementAction,
  type HookManagementResult,
  type HooksManagerSnapshot,
  type HooksSnapshot,
  type Lesson,
  type LessonAction,
  type McpManagementAction,
  type McpManagementResult,
  type McpManagerSnapshot,
  type McpServersSnapshot,
  type MemoryInfo,
  type MemoryWrite,
  type PartialAppearanceConfig,
  type PluginManagementAction,
  type PluginManagementResult,
  type PluginSnapshot,
  type ProjectContextReport,
  type SkillsReport,
  type SkillVisibility,
  type SubagentEvent,
  type SubagentNotice,
  type SubagentSummaryView,
  type ThemeManifest,
  type ToolResult,
  type Usage,
  type WorkspaceDiffFile,
  type WorkspaceDiffOptions,
  type WorkspaceDiffReport,
} from '@cosmew/contracts';
import {parseSlashCommand} from '../commands';
import {quotaItems, type AccountLimits} from '../limits';
import {
  DEFAULT_USER_PREFERENCES,
  isDisplayMode,
  isUiLanguage,
  McpManagementError,
  pickSync,
  type AgentMode,
  type BackendCapabilitiesReport,
  type CosmewBackendPorts,
  type EditorMode,
  type ImageAttachmentInput,
  type ImageAttachmentView,
  type McpStatusReport,
  type ReactiveAgentEventKind,
  type TerminalRuntimeReport,
  type UserPreferences,
} from './types';

export interface WorkspaceResourcesHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  isSending(): boolean;
  currentMode(): AgentMode;
  toolsEnabled(): boolean;
  toolsReachModel(): boolean;
  invalidateMcpPermissions(): void;
  notify(kind: ReactiveAgentEventKind, detail?: string): void;
  notifyStateChange(): void;
}

/**
 * Owns image/prompt attachments, workspace resources (memories, lessons, skills,
 * hooks, plugins, MCP server management, workspace diff/files), subagent &
 * background task observation/controls, account limits, and user appearance/preferences.
 */
export class WorkspaceResourcesController {
  private imageSequence = 0;
  private imageGeneration = 0;
  private pendingImagesList: {view: ImageAttachmentView; attachment: Attachment}[] = [];
  private pendingPromptAttachmentsList: Attachment[] = [];
  private readonly backgroundTaskListeners = new Set<(event: BackgroundTaskEvent) => void>();
  private readonly subagentMessages = new Map<AbortController, string>();
  private readonly subagentNoticeListeners = new Set<(notice: SubagentNotice) => void>();
  /** Live limit results by account id, from the last refreshLimits(). */
  private readonly liveLimits = new Map<string, AccountLimits>();
  private limitsRefresh: Promise<void> | null = null;
  private readonly limitsPending = new Set<string>();
  private projectAppearance: PartialAppearanceConfig | undefined;
  private sessionPreferences: UserPreferences = {...DEFAULT_USER_PREFERENCES};
  private sessionEditorMode: EditorMode = 'normal';
  private readonly editorModeListeners = new Set<() => void>();

  constructor(private readonly host: WorkspaceResourcesHost) {}

  // ---- Attachments ----
  stagePromptAttachments(attachments: readonly Attachment[] | undefined): void {
    this.pendingPromptAttachmentsList = attachments?.length ? attachments.slice(0, 4).map(item => ({...item})) : [];
  }

  clearPromptAttachments(): void {
    this.pendingPromptAttachmentsList.length = 0;
  }

  clearAttachments(): void {
    this.pendingImagesList = [];
    this.pendingPromptAttachmentsList = [];
    this.imageGeneration++;
  }

  pendingImages(): readonly {view: ImageAttachmentView; attachment: Attachment}[] {
    return this.pendingImagesList;
  }

  drainAttachmentsForSend(): Attachment[] {
    const images = [
      ...this.pendingImagesList.splice(0).map(i => i.attachment),
      ...this.pendingPromptAttachmentsList.splice(0),
    ];
    this.imageGeneration++;
    return images;
  }

  async attachImage(input: ImageAttachmentInput): Promise<ImageAttachmentView> {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    if (!this.host.ports.prepareImage) throw new CosmewError('UNSUPPORTED');
    const generation = this.imageGeneration;
    const attachment = await this.host.ports.prepareImage(input);
    if (this.host.isSending() || generation !== this.imageGeneration) throw new CosmewError('POLICY');
    if (this.pendingImagesList.length >= 8) throw new CosmewError('INVALID_INPUT');
    const number = ++this.imageSequence;
    const view: ImageAttachmentView = {
      id: crypto.randomUUID(),
      label: `[Image #${number}]`,
      mediaType: attachment.mime as ImageAttachmentInput['mediaType'],
    };
    this.pendingImagesList.push({view, attachment});
    this.host.notifyStateChange();
    return {...view};
  }

  imageAttachments(): ImageAttachmentView[] {
    return this.pendingImagesList.map(i => ({...i.view}));
  }

  removeImageAttachment(id: string): boolean {
    const index = this.pendingImagesList.findIndex(i => i.view.id === id);
    if (index < 0) return false;
    this.pendingImagesList.splice(index, 1);
    this.host.notifyStateChange();
    return true;
  }

  // ---- Memories, Lessons & Skills ----
  memories(): MemoryInfo[] {
    return this.host.toolsEnabled() ? structuredClone(this.host.ports.memories?.() ?? []) : [];
  }

  lessons(): Lesson[] {
    return this.host.toolsEnabled() ? structuredClone(this.host.ports.lessons?.() ?? []) : [];
  }

  lessonAction(id: string, action: LessonAction): void {
    if (!lessonIdSchema.safeParse(id).success) throw new CosmewError('INVALID_INPUT');
    if (!this.host.toolsEnabled() || !this.host.ports.lessonAction) throw new CosmewError('UNSUPPORTED');
    this.host.ports.lessonAction(id, action);
    this.host.notifyStateChange();
  }

  memoryDirectory(): string | null {
    return this.host.toolsEnabled() ? (this.host.ports.memoryDirectory?.() ?? null) : null;
  }

  async openMemoryDirectory(): Promise<void> {
    if (!this.host.toolsEnabled() || !this.host.ports.openMemoryDirectory) throw new CosmewError('UNSUPPORTED');
    await this.host.ports.openMemoryDirectory();
  }

  async writeMemory(entry: MemoryWrite): Promise<ToolResult> {
    if (this.host.currentMode() !== 'chat' || this.host.isSending()) throw new CosmewError('POLICY');
    if (!this.host.toolsEnabled() || !this.host.ports.memoryAction) throw new CosmewError('UNSUPPORTED');
    const validated = memoryWriteSchema.safeParse(entry);
    if (!validated.success) throw new CosmewError('INVALID_INPUT');
    const result = await this.host.ports.memoryAction('write', validated.data.name, validated.data);
    this.host.notifyStateChange();
    return result;
  }

  async memoryAction(action: 'read' | 'delete', name: string): Promise<ToolResult> {
    if (!this.host.toolsEnabled() || !this.host.ports.memoryAction) throw new CosmewError('UNSUPPORTED');
    const result = await this.host.ports.memoryAction(action, name);
    if (action === 'delete') this.host.notifyStateChange();
    return result;
  }

  skills(): SkillsReport {
    return structuredClone(
      this.host.toolsEnabled()
        ? (this.host.ports.skills?.() ?? {skills: [], errors: [], warnings: []})
        : {skills: [], errors: [], warnings: []},
    );
  }

  saveSkillOverrides(changes: Readonly<Record<string, SkillVisibility>>): void {
    if (!this.host.toolsEnabled() || !this.host.ports.saveSkillOverrides) throw new CosmewError('UNSUPPORTED');
    const catalog = new Map(this.skills().skills.map(skill => [skill.name, skill]));
    const updates = Object.entries(changes);
    if (
      updates.some(
        ([name, visibility]) =>
          !catalog.has(name) || catalog.get(name)?.disableModelInvocation || !SKILL_VISIBILITIES.includes(visibility),
      )
    )
      throw new CosmewError('INVALID_INPUT');
    this.host.ports.saveSkillOverrides(changes);
    this.host.notifyStateChange();
  }

  skillForCommand(input: string) {
    const name = /^\/([a-zA-Z0-9][a-zA-Z0-9_:-]{0,63})(?:\s|$)/.exec(input.trim())?.[1];
    return name ? this.skills().skills.find(skill => skill.name === name) : undefined;
  }

  isSkillCommand(input: string): boolean {
    if (parseSlashCommand(input).definition) return false;
    const skill = this.skillForCommand(input);
    return !!skill && skill.visibility !== 'off';
  }

  reloadSkills(): SkillsReport {
    if (!this.host.ports.reloadSkills) throw new CosmewError('UNSUPPORTED');
    const report = structuredClone(this.host.ports.reloadSkills());
    this.host.notifyStateChange();
    return report;
  }

  projectContext(): ProjectContextReport | null {
    return this.host.ports.getProjectContext?.() ?? null;
  }

  // ---- Plugins, Hooks, MCP & Capabilities ----
  plugins(): PluginSnapshot {
    if (!this.host.ports.plugins) {
      return {supported: false, directory: '', plugins: [], untrustedCount: 0, diagnostics: []};
    }
    return structuredClone(this.host.ports.plugins());
  }

  async managePlugin(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult> {
    if (!this.host.ports.managePlugin) throw new CosmewError('UNSUPPORTED');
    const result = structuredClone(await this.host.ports.managePlugin(action, signal));
    this.host.notifyStateChange();
    return result;
  }

  async reloadPlugins(signal?: AbortSignal): Promise<PluginSnapshot> {
    if (!this.host.ports.reloadPlugins) throw new CosmewError('UNSUPPORTED');
    const snapshot = structuredClone(await this.host.ports.reloadPlugins(signal));
    this.host.notifyStateChange();
    return snapshot;
  }

  mcpStatus(): McpStatusReport {
    try {
      return this.host.ports.mcpStatus?.() ?? {configPath: '', servers: [], problems: []};
    } catch {
      return {configPath: '', servers: [], problems: ['MCP status is unavailable.']};
    }
  }

  async mcpManager(): Promise<McpManagerSnapshot> {
    return structuredClone(
      (await this.host.ports.mcpManagerSnapshot?.()) ?? {supported: false, configPath: '', servers: [], problems: []},
    );
  }

  async manageMcp(action: McpManagementAction, signal?: AbortSignal): Promise<McpManagementResult> {
    if (!this.host.ports.manageMcp) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    const mutating = !['search', 'recommended', 'doctor', 'parse', 'import-scan'].includes(action.type);
    if (mutating) this.host.invalidateMcpPermissions();
    try {
      return structuredClone(await this.host.ports.manageMcp(action, signal));
    } catch (error) {
      if (error instanceof CosmewError)
        throw new McpManagementError(error.code, this.host.ports.sanitizeText(error.message).slice(0, 300));
      throw error;
    } finally {
      this.host.notifyStateChange();
    }
  }

  async hooksManager(): Promise<HooksManagerSnapshot> {
    if (!this.host.ports.hooksManagerSnapshot) {
      return {
        supported: false,
        enabled: false,
        userConfigPath: '',
        hooks: [],
        installedCounts: {},
        activeCount: 0,
        disabledCount: 0,
        untrustedRepoCount: 0,
        untrustedPluginCount: 0,
        diagnostics: [],
      };
    }
    return structuredClone(await this.host.ports.hooksManagerSnapshot());
  }

  async manageHooks(action: HookManagementAction, signal?: AbortSignal): Promise<HookManagementResult> {
    if (!this.host.ports.manageHooks) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    try {
      return structuredClone(await this.host.ports.manageHooks(action, signal));
    } finally {
      this.host.notifyStateChange();
    }
  }

  hooks(): HooksSnapshot {
    const raw = this.host.ports.hooks?.();
    if (!raw) return {supported: false, hooks: []};
    return {
      supported: raw.supported,
      ...(raw.enabled !== undefined ? {enabled: raw.enabled} : {}),
      ...(raw.disabledReason ? {disabledReason: this.host.ports.sanitizeText(raw.disabledReason)} : {}),
      ...(raw.untrustedPendingCount !== undefined ? {untrustedPendingCount: raw.untrustedPendingCount} : {}),
      ...(raw.installedCounts ? {installedCounts: {...raw.installedCounts}} : {}),
      ...(raw.untrustedRepoCount !== undefined ? {untrustedRepoCount: raw.untrustedRepoCount} : {}),
      ...(raw.untrustedPluginCount !== undefined ? {untrustedPluginCount: raw.untrustedPluginCount} : {}),
      ...(raw.diagnostics?.length ? {diagnostics: raw.diagnostics.map(d => this.host.ports.sanitizeText(d))} : {}),
      hooks: raw.hooks.map(hook => ({
        ...hook,
        command: this.host.ports.sanitizeText(hook.command),
        ...(hook.matcher ? {matcher: this.host.ports.sanitizeText(hook.matcher)} : {}),
        ...(hook.statusMessage ? {statusMessage: this.host.ports.sanitizeText(hook.statusMessage)} : {}),
      })),
    };
  }

  mcpServers(): McpServersSnapshot {
    const report = this.mcpStatus();
    return {
      servers: [
        ...report.servers.map(server => ({
          name: this.host.ports.sanitizeText(server.name),
          status: server.state,
          toolCount: server.tools,
          source: this.host.ports.sanitizeText(report.configPath),
        })),
        ...(this.host.ports.searchMcpStatus?.() ?? []).map(server => ({
          ...server,
          name: this.host.ports.sanitizeText(server.name),
          source: this.host.ports.sanitizeText(server.source),
        })),
      ],
      supported: {
        stdioManagement: Boolean(this.host.ports.manageMcp),
        oauthManagement: Boolean(this.host.ports.manageMcp),
      },
    };
  }

  availableTools(): string[] {
    if (!this.host.toolsReachModel()) return [];
    try {
      return this.host.ports.availableTools?.() ?? [];
    } catch {
      return [];
    }
  }

  capabilities(): BackendCapabilitiesReport {
    return {
      providerAuth: 'implemented',
      streamingChat: 'implemented',
      sessionPersistence: 'implemented',
      themesAndWallpapers: 'implemented',
      workspaceDiff: 'implemented',
      permissionDialog: 'implemented',
      generalToolsExecution: this.host.ports.availableTools ? 'implemented' : 'not-implemented',
      mcpIntegration: this.host.ports.mcpStatus ? 'partial' : 'not-implemented',
      hooks: this.host.ports.hooks ? 'implemented' : 'not-implemented',
      pluginHost: this.host.ports.plugins ? 'implemented' : 'not-implemented',
      delegatedSubagents: this.host.ports.subagents ? 'implemented' : 'not-implemented',
    };
  }

  effectiveTerminalRuntime(): TerminalRuntimeReport {
    const unavailable: TerminalRuntimeReport = {
      label: 'Unavailable',
      available: false,
      sandbox: 'unavailable',
      unsandboxedAllowed: false,
      limitations: [],
    };
    if (!this.host.toolsEnabled()) return {...unavailable, label: 'Disabled', reason: 'Folder consent required.'};
    try {
      return this.host.ports.terminalRuntime?.() ?? {...unavailable, reason: 'Runtime details unavailable.'};
    } catch {
      return {...unavailable, reason: 'Runtime inspection failed; execution remains unavailable.'};
    }
  }

  // ---- Subagents & Background Tasks ----
  subagents(sessionId = this.host.currentSessionId()): SubagentSummaryView[] {
    if (!sessionId) return [];
    return structuredClone(this.host.ports.subagents?.(sessionId) ?? []);
  }

  backgroundTasks(sessionId = this.host.currentSessionId()): BackgroundTask[] {
    if (!sessionId || !this.host.toolsEnabled()) return [];
    const shell = this.host.ports.backgroundTasks?.(sessionId) ?? [];
    const agents: BackgroundTask[] = this.subagents(sessionId)
      .filter(agent => agent.background)
      .map(agent => ({
        id: agent.id,
        kind: 'agent',
        description: agent.description,
        status:
          agent.status === 'completed'
            ? 'done'
            : agent.status === 'failed'
              ? 'failed'
              : ['cancelled', 'closed', 'interrupted'].includes(agent.status)
                ? 'stopped'
                : 'running',
        startedAt: agent.createdAt,
        outputTail: (agent.summary || agent.steps.map(step => step.text ?? step.output ?? '').join('\n')).slice(-8192),
      }));
    return structuredClone(
      [...shell, ...agents].map(task => ({
        ...task,
        description: this.host.ports.sanitizeText(task.description),
        outputTail: this.host.ports.sanitizeText(task.outputTail),
      })),
    );
  }

  async stopBackgroundTask(id: string, options?: BackgroundTaskStopOptions): Promise<boolean> {
    const sessionId = this.host.currentSessionId();
    const task = this.backgroundTasks(sessionId).find(task => task.id === id);
    if (!sessionId || !task || task.status !== 'running') return false;
    return task.kind === 'agent'
      ? this.stopSubagent(id)
      : (this.host.ports.stopBackgroundTask?.(id, sessionId, options) ?? false);
  }

  backgroundCurrentTask(): BackgroundTask | undefined {
    const sessionId = this.host.currentSessionId();
    if (!sessionId || !this.host.toolsEnabled()) return undefined;
    const task = this.host.ports.backgroundCurrentTask?.(sessionId);
    return task
      ? structuredClone({
          ...task,
          description: this.host.ports.sanitizeText(task.description),
          outputTail: this.host.ports.sanitizeText(task.outputTail),
        })
      : undefined;
  }

  handleSubagentEvent(parentSessionId: string, event: SubagentEvent): void {
    // The immutable parent attribution comes from stored child metadata, never the current UI session.
    this.host.notify(event.type, `${event.agentType}: ${event.description}`);
    if (!event.background) return;
    const task = this.backgroundTasks(parentSessionId).find(task => task.id === event.agentId);
    if (!task) return;
    this.handleBackgroundTaskEvent({
      type:
        event.type === 'subagent.started'
          ? 'task.started'
          : event.type === 'subagent.finished'
            ? 'task.finished'
            : 'task.updated',
      task,
      parentSessionId,
    });
  }

  onBackgroundTaskEvent(listener: (event: BackgroundTaskEvent) => void): () => void {
    this.backgroundTaskListeners.add(listener);
    return () => this.backgroundTaskListeners.delete(listener);
  }

  handleBackgroundTaskEvent(event: BackgroundTaskEvent): void {
    const clean = {
      ...event,
      task: {
        ...event.task,
        description: this.host.ports.sanitizeText(event.task.description),
        outputTail: this.host.ports.sanitizeText(event.task.outputTail),
      },
    };
    const detail =
      clean.type === 'task.finished' && clean.task.kind === 'shell'
        ? `Background command "${clean.task.description}" ${clean.task.status === 'done' ? 'completed' : clean.task.status}${clean.task.exitCode === undefined ? '' : ` (exit code ${clean.task.exitCode})`}`
        : clean.task.description;
    this.host.notify(clean.type, detail);
    for (const listener of [...this.backgroundTaskListeners]) {
      try {
        listener(structuredClone(clean));
      } catch {
        /* observers cannot break execution */
      }
    }
  }

  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    const found = this.host.ports.inspectSubagent?.(agentId);
    return found ? structuredClone(found) : undefined;
  }

  agentTypes(): AgentTypesReport {
    if (!this.host.toolsEnabled() || !this.host.ports.agentTypes) return {types: [], errors: [], warnings: []};
    return structuredClone(this.host.ports.agentTypes());
  }

  stopSubagent(agentId: string): boolean {
    if (!this.host.toolsEnabled() || !this.host.ports.stopSubagent) throw new CosmewError('UNSUPPORTED');
    return this.host.ports.stopSubagent(agentId);
  }

  abortSubagentMessages(): void {
    for (const controller of this.subagentMessages.keys()) controller.abort();
  }

  abortStaleSubagentMessages(): void {
    const currentId = this.host.currentSessionId();
    const enabled = this.host.toolsEnabled();
    for (const [controller, sessionId] of this.subagentMessages) {
      if (currentId !== sessionId || !enabled) controller.abort();
    }
  }

  async sendSubagentMessage(agentId: string, message: string, signal?: AbortSignal): Promise<ToolResult> {
    const sessionId = this.host.currentSessionId();
    if (!this.host.toolsEnabled() || !this.host.ports.sendSubagentMessage) throw new CosmewError('UNSUPPORTED');
    const input = agentMessageInputSchema.safeParse({id: agentId, message});
    if (!input.success || !message.trim()) throw new CosmewError('INVALID_INPUT');
    if (
      !sessionId ||
      !this.subagents(sessionId).some(child => child.id === agentId && child.parentConversationId === sessionId)
    )
      throw new CosmewError('NOT_FOUND');
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, {once: true});
    this.subagentMessages.set(controller, sessionId);
    try {
      return await this.host.ports.sendSubagentMessage(sessionId, agentId, message, controller.signal);
    } finally {
      signal?.removeEventListener('abort', abort);
      this.subagentMessages.delete(controller);
      this.host.notifyStateChange();
    }
  }

  onSubagentNotice(listener: (notice: SubagentNotice) => void): () => void {
    this.subagentNoticeListeners.add(listener);
    return () => this.subagentNoticeListeners.delete(listener);
  }

  handleSubagentNotice(notice: SubagentNotice): void {
    const clean: SubagentNotice = {
      ...notice,
      agentType: this.host.ports.sanitizeText(notice.agentType),
      description: this.host.ports.sanitizeText(notice.description),
    };
    this.host.notify('subagent.finished', `${clean.agentType}: ${clean.description}`);
    const agentTask = this.backgroundTasks(clean.parentSessionId).find(task => task.id === clean.agentId);
    if (agentTask)
      this.handleBackgroundTaskEvent({
        type: 'task.finished',
        task: agentTask,
        parentSessionId: clean.parentSessionId,
        ...(clean.delivery === 'steered' || clean.delivery === 'queued' ? {delivery: clean.delivery} : {}),
      });
    for (const listener of [...this.subagentNoticeListeners]) {
      try {
        listener(clean);
      } catch {
        /* observers cannot break the agent */
      }
    }
  }

  // ---- Limits ----
  limits(): AccountLimits[] {
    const providers = new Map(this.host.ports.listProviders().map(p => [p.id, p]));
    const accounts = this.host.ports.listAccounts().filter(account => account.status !== 'logged-out');
    const knownAccounts = new Map(accounts.map(account => [account.id, account]));
    type QuotaItem = NonNullable<Usage['quota']>[number] & {modelId?: string};
    const snapshots = new Map<string, Map<string, QuotaItem>>();
    const collect = (
      accountId: string | undefined,
      providerId: string | undefined,
      quota?: Usage['quota'],
      modelId?: string,
    ) => {
      if (!accountId || !knownAccounts.has(accountId)) return;
      if (providerId && knownAccounts.get(accountId)!.providerId !== providerId) return;
      const items = snapshots.get(accountId) ?? new Map<string, QuotaItem>();
      for (const item of quota ?? []) {
        const key = JSON.stringify([
          item.kind ?? 'unknown',
          item.name,
          item.kind === 'rate-limit' ? modelId : undefined,
        ]);
        const previous = items.get(key);
        if (
          Number.isFinite(Date.parse(item.observedAt)) &&
          (!previous || Date.parse(item.observedAt) > Date.parse(previous.observedAt))
        )
          items.set(key, {...item, modelId});
      }
      snapshots.set(accountId, items);
    };
    if (this.host.ports.listQuotaSources) {
      for (const source of this.host.ports.listQuotaSources())
        collect(source.accountId, source.providerId, source.quota, source.modelId);
    } else {
      for (const summary of this.host.ports.listSessions()) {
        if (!isSessionInScope(summary, this.host.ports.workspace)) continue;
        const record = this.host.ports.getSession(summary.id);
        const usages = [...(record?.turns ?? []).map(turn => turn.usage), record?.additionalUsage];
        for (const usage of usages) {
          for (const source of usage?.breakdown ?? [])
            collect(source.accountId, source.providerId, source.quota, source.modelId);
        }
      }
    }
    return accounts.map(account => {
      const providerName = providers.get(account.providerId)?.name ?? account.providerId;
      const base = {accountId: account.id, alias: account.alias, providerId: account.providerId, providerName};
      const live = this.liveLimits.get(account.id);
      const checking = this.limitsPending.has(account.id) || undefined;
      const quota = [...(snapshots.get(account.id)?.values() ?? [])];
      const reported = quotaItems(quota).map((item, index) => ({
        ...item,
        ...(quota[index]?.modelId ? {modelId: quota[index]!.modelId} : {}),
        label:
          item.kind === 'rate-limit' && quota[index]?.modelId ? `${item.label} (${quota[index]!.modelId})` : item.label,
      }));
      const items = [...(live?.items ?? []), ...reported];
      if (items.length) {
        const observed = [live?.items.length ? live.observedAt : null, ...quota.map(q => q.observedAt)]
          .filter((at): at is string => Boolean(at))
          .sort((a, b) => Date.parse(b) - Date.parse(a));
        return {
          ...base,
          source: live?.items.length
            ? reported.length
              ? ('mixed' as const)
              : ('live' as const)
            : ('last-turn' as const),
          status: live?.error ? ('error' as const) : ('available' as const),
          observedAt: observed[0] ?? null,
          items,
          stale: Boolean(
            live?.stale || live?.error || items.some(item => item.resetAt && Date.parse(item.resetAt) <= Date.now()),
          ),
          note: live?.note,
          error: live?.error,
          checking,
        };
      }
      const supportsHeaders = ['openai', 'anthropic', 'chatgpt-api'].includes(account.providerId);
      return {
        ...base,
        source: 'unavailable' as const,
        status: live?.error
          ? ('error' as const)
          : (live?.status ?? (supportsHeaders ? ('unavailable' as const) : ('unsupported' as const))),
        observedAt: live?.observedAt ?? null,
        items: [],
        note:
          live?.note ??
          (supportsHeaders
            ? 'No provider-reported snapshot yet. Limits appear only when returned in response headers; no supported account quota refresh endpoint.'
            : 'Account quota refresh is unsupported for this provider. No provider-reported limits are available.'),
        error: live?.error,
        checking,
      };
    });
  }

  refreshLimits(signal?: AbortSignal): Promise<void> {
    const fetchLimits = this.host.ports.fetchAccountLimits;
    if (!fetchLimits || signal?.aborted) return Promise.resolve();
    this.limitsRefresh ??= (async () => {
      const providers = new Map(this.host.ports.listProviders().map(p => [p.id, p]));
      await Promise.allSettled(
        this.host.ports
          .listAccounts()
          .filter(account => account.status !== 'logged-out')
          .map(async account => {
            if (signal?.aborted) return;
            const base = {
              accountId: account.id,
              alias: account.alias,
              providerId: account.providerId,
              providerName: providers.get(account.providerId)?.name ?? account.providerId,
            };
            try {
              const request = fetchLimits(account, signal);
              if (!request) return;
              this.limitsPending.add(account.id);
              this.host.notifyStateChange();
              const result = await request;
              if (signal?.aborted) return;
              this.liveLimits.set(account.id, {
                ...base,
                source: 'live',
                status: result.items.length ? 'available' : 'unavailable',
                observedAt: new Date().toISOString(),
                items: result.items.map(item => ({
                  ...item,
                  source: 'live' as const,
                  observedAt: new Date().toISOString(),
                })),
                note: result.note,
                stale: false,
              });
            } catch (error) {
              if (
                signal?.aborted ||
                (error instanceof CosmewError && error.code === 'CANCELLED') ||
                (error instanceof Error && error.name === 'AbortError')
              )
                return;
              const previous = this.liveLimits.get(account.id);
              this.liveLimits.set(account.id, {
                ...base,
                source: 'live',
                status: 'error',
                observedAt: previous?.observedAt ?? null,
                items: previous?.items ?? [],
                note: previous?.note,
                stale: true,
                error: error instanceof CosmewError ? error.code : 'PROTOCOL',
              });
            } finally {
              this.limitsPending.delete(account.id);
            }
          }),
      );
      this.host.notifyStateChange();
    })().finally(() => {
      this.limitsRefresh = null;
    });
    return this.limitsRefresh;
  }

  // ---- Appearance, Preferences & Workspace Diff ----
  appearanceSource(key: keyof AppearanceConfig): 'default' | 'user' | 'workspace' {
    const state = this.host.ports.settings.read();
    if (this.host.ports.appearanceStore) return this.projectAppearance?.[key] !== undefined ? 'workspace' : 'user';
    if (state.projectAppearances?.[this.host.ports.workspace]?.[key] !== undefined) return 'workspace';
    return state.appearance ? 'user' : 'default';
  }

  userPreferences(): UserPreferences {
    const stored = this.host.ports.userPreferencesStore?.readPreferences() ?? this.sessionPreferences;
    const preferences = {
      ...DEFAULT_USER_PREFERENCES,
      ...stored,
      displayMode: isDisplayMode(stored.displayMode) ? stored.displayMode : DEFAULT_USER_PREFERENCES.displayMode,
    };
    if (!isUiLanguage(preferences.uiLanguage)) delete preferences.uiLanguage;
    return preferences;
  }

  updateUserPreferences(patch: Partial<UserPreferences>): UserPreferences {
    const sanitized: Partial<UserPreferences> = {...patch};
    if ('displayMode' in sanitized && !isDisplayMode(sanitized.displayMode)) {
      delete sanitized.displayMode;
    }
    if ('uiLanguage' in sanitized && !isUiLanguage(sanitized.uiLanguage)) {
      delete sanitized.uiLanguage;
    }
    if (this.host.ports.userPreferencesStore) this.host.ports.userPreferencesStore.writePreferences(sanitized);
    else this.sessionPreferences = {...this.sessionPreferences, ...sanitized};
    this.host.notifyStateChange();
    return this.userPreferences();
  }

  onboardingState() {
    return this.host.ports.appearanceStore?.onboardingState?.();
  }

  completeOnboardingStep(id: string): void {
    this.host.ports.appearanceStore?.completeOnboardingStep?.(id);
  }

  editorMode(): EditorMode {
    return this.host.ports.appearanceStore?.readEditorMode?.() ?? this.sessionEditorMode;
  }

  setEditorMode(mode: EditorMode): void {
    if (mode !== 'normal' && mode !== 'vim') throw new TypeError('Invalid editor mode.');
    if (this.editorMode() === mode) return;
    this.host.ports.appearanceStore?.writeEditorMode?.(mode);
    this.sessionEditorMode = mode;
    for (const listener of this.editorModeListeners) listener();
  }

  subscribeEditorMode(listener: () => void): () => void {
    this.editorModeListeners.add(listener);
    return () => this.editorModeListeners.delete(listener);
  }

  appearanceNotices(): readonly string[] {
    return this.host.ports.appearanceStore?.notices?.() ?? [];
  }

  getAppearance(projectScoped = true): AppearanceConfig {
    const state = this.host.ports.settings.read();
    const base = this.host.ports.appearanceStore?.read() ?? state.appearance ?? defaultAppearance();
    if (!projectScoped) return appearanceSchema.parse(base);
    const projectOverride = this.host.ports.appearanceStore
      ? this.projectAppearance
      : state.projectAppearances?.[this.host.ports.workspace];
    if (!projectOverride) return appearanceSchema.parse(base);
    return appearanceSchema.parse({
      ...base,
      ...(projectOverride.theme !== undefined ? {theme: projectOverride.theme} : {}),
      ...(projectOverride.mode !== undefined ? {mode: projectOverride.mode} : {}),
      ...(projectOverride.wallpaper !== undefined ? {wallpaper: projectOverride.wallpaper} : {}),
      ...(projectOverride.syntaxHighlighting !== undefined
        ? {syntaxHighlighting: projectOverride.syntaxHighlighting}
        : {}),
      ...(projectOverride.sidebar !== undefined ? {sidebar: projectOverride.sidebar} : {}),
      ...pickSync(projectOverride),
      animations: {
        ...base.animations,
        ...(projectOverride.animations ?? {}),
      },
    });
  }

  updateAppearance(patch: PartialAppearanceConfig, scope: 'global' | 'project' = 'global'): AppearanceConfig {
    const validatedPatch = partialAppearanceSchema.parse(patch);
    if (this.host.ports.appearanceStore) {
      if (scope === 'global') this.host.ports.appearanceStore.write(validatedPatch);
      else
        this.projectAppearance = partialAppearanceSchema.parse({
          ...this.projectAppearance,
          ...validatedPatch,
          animations: {...this.projectAppearance?.animations, ...validatedPatch.animations},
        });
      this.host.notifyStateChange();
      return this.getAppearance(true);
    }
    this.host.ports.settings.update(s => {
      const currentGlobal = s.appearance ?? defaultAppearance();
      if (scope === 'global') {
        s.appearance = appearanceSchema.parse({
          ...currentGlobal,
          ...(validatedPatch.theme !== undefined ? {theme: validatedPatch.theme} : {}),
          ...(validatedPatch.mode !== undefined ? {mode: validatedPatch.mode} : {}),
          ...(validatedPatch.wallpaper !== undefined ? {wallpaper: validatedPatch.wallpaper} : {}),
          ...(validatedPatch.syntaxHighlighting !== undefined
            ? {syntaxHighlighting: validatedPatch.syntaxHighlighting}
            : {}),
          ...(validatedPatch.sidebar !== undefined ? {sidebar: validatedPatch.sidebar} : {}),
          ...pickSync(validatedPatch),
          animations: {
            ...currentGlobal.animations,
            ...(validatedPatch.animations ?? {}),
          },
        });
      } else {
        s.projectAppearances = s.projectAppearances ?? {};
        const prevProj = s.projectAppearances[this.host.ports.workspace] ?? {};
        s.projectAppearances[this.host.ports.workspace] = partialAppearanceSchema.parse({
          ...prevProj,
          ...validatedPatch,
          animations: validatedPatch.animations
            ? {...(prevProj.animations ?? {}), ...validatedPatch.animations}
            : prevProj.animations,
        });
      }
    });
    this.host.notifyStateChange();
    return this.getAppearance(true);
  }

  loadCustomThemes(): {themes: ThemeManifest[]; errors: {file: string; message: string}[]} {
    return this.host.ports.loadCustomThemes();
  }

  saveCustomTheme(manifest: ThemeManifest): ThemeManifest {
    return this.host.ports.saveCustomTheme(manifest);
  }

  removeCustomTheme(id: string): boolean {
    return this.host.ports.removeCustomTheme(id);
  }

  listWorkspaceFiles(query?: string): string[] {
    return this.host.ports.listWorkspaceFiles(query);
  }

  getWorkspaceDiff(options: WorkspaceDiffOptions = {}): WorkspaceDiffReport {
    options = {base: options.base ?? 'session'};
    if (!this.host.toolsEnabled())
      return {
        workspace: this.host.ports.workspace,
        gitAvailable: false,
        state: 'denied',
        message: 'Folder consent required.',
        base: options.base,
        capabilities: {
          session: {available: false, reason: 'Folder consent required.'},
          uncommitted: {available: false, reason: 'Folder consent required.'},
          branch: {available: false, reason: 'Folder consent required.'},
        },
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    return structuredClone(this.host.ports.getWorkspaceDiff(options));
  }

  async refreshWorkspaceDiff(options: WorkspaceDiffOptions = {}): Promise<WorkspaceDiffReport> {
    options = {base: options.base ?? 'session'};
    if (!this.host.toolsEnabled()) return this.getWorkspaceDiff(options);
    const report = await (this.host.ports.refreshWorkspaceDiff
      ? this.host.ports.refreshWorkspaceDiff(options)
      : this.host.ports.getWorkspaceDiff(options));
    if (!this.host.toolsEnabled()) return this.getWorkspaceDiff(options);
    return structuredClone(report);
  }

  reviewEvidence(files: readonly WorkspaceDiffFile[]): (WorkspaceDiffFile & {contentWithheld?: true})[] {
    const allowed = (path: string) => this.host.ports.readAllowedWithoutApproval?.(path) ?? false;
    return files.map(file =>
      allowed(file.path) && (!file.oldPath || allowed(file.oldPath))
        ? file
        : {...file, lines: [], contentWithheld: true as const},
    );
  }
}
