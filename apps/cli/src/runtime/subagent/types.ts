import type {
  Account,
  CosmewError,
  ForkedPromptPrefix,
  GoalView,
  HookPort,
  HookSessionStartSource,
  LessonsPort,
  Message,
  ModelInfo,
  ModelPort,
  PermissionMode,
  PermissionResolutionScope,
  PermissionRuleSet,
  ProjectContextPort,
  ScheduledJobView,
  Selection,
  SkillsPort,
  SubagentEvent,
  SubagentNotice,
  SubagentPromptAttribution,
  ToolPort,
  ToolResult,
  TurnBudget,
} from '@cosmew/contracts';
import type {LspManager, buildServerSpecs} from '@cosmew/code-intel';
import type {CompactionModelTarget, Conversation, GoalRunner} from '@cosmew/core';
import type {ModelRouter} from '@cosmew/models';
import type {SqliteConversations, SqliteGoalStore, SqliteToolOutputArchive, ToolAuditStore} from '@cosmew/persistence';
import type {AccountVerificationFailure, GoalTurnExecutionResult} from '@cosmew/sdk';
import type {Redactor, SessionGrants} from '@cosmew/security';
import type {
  ApprovalDenialReason,
  ApprovalRequest,
  CommandRuntime,
  SandboxConfig,
  SandboxProxy,
  ToolDispatcherOptions,
} from '@cosmew/tools';
import type {AgentDefinitionCatalog, SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';
import type {HostConfigStore} from '../../config/host-config-store';
import type {FilePermissionSettings} from '../../permissions/main';
import type {PluginManager} from '../../plugins/manager/main';
import type {BackgroundTasks} from '../background-tasks';

export interface ConversationWiring {
  historyWorkspace?: string;
  tools?: ToolPort;
  workspaceRoot?: string;
  cacheKey?: () => string | undefined;
  forkedPromptPrefix?: () => ForkedPromptPrefix | undefined;
  projectContext?: ProjectContextPort;
  skills?: SkillsPort;
  memories?: {context: () => string};
  lessons?: () => LessonsPort | undefined;
  contextNotes?: () => string[];
  budget?: () => TurnBudget | undefined;
  analysisOnly?: () => boolean;
  hooks?: HookPort;
  sessionStartSource?: HookSessionStartSource;
  subagent?: {agentId: string; agentType: string};
  modeInstructions?: () => string | undefined;
  observeModelStream?: () => ((failure: AccountVerificationFailure) => void) | undefined;
  resolveCompactionModel?: () => CompactionModelTarget | undefined;
}

export interface HooksAndAutomationDeps {
  directory: string;
  workspaceRoot: string;
  canonicalWorkspace: string;
  stateDirectory: string;
  permissionSettings: FilePermissionSettings;
  redactor: Redactor;
  conversations: SqliteConversations;
  goalStore: SqliteGoalStore;
  router: ModelRouter;
  outputArchive: SqliteToolOutputArchive;
  toolAudit: ToolAuditStore;
  grants: SessionGrants;
  sandboxProxy: SandboxProxy;
  webSearch: {
    search(query: string, numResults?: number, signal?: AbortSignal): Promise<string>;
    readonly endpoint: string;
  };
  userMcp: NonNullable<ToolDispatcherOptions['mcp']>;
  activeHooksRef: {current: HookPort | undefined};
  activeConversations: Map<string, Conversation>;
  subagentConversationIds: Set<string>;
  subagentNoticeListeners: Set<(notice: SubagentNotice) => void>;
  subagentEventListeners: Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>;
  languageServerManagers: Set<LspManager>;
  backgroundTasks: BackgroundTasks;
  activeGoalRuns: Map<string, Promise<GoalView>>;
  activeGoalRunners: Map<string, GoalRunner>;
  runningScheduledSessions: Set<string>;
  subagentShutdowns: Set<() => Promise<void>>;
  sessionHookShutdowns: Set<() => Promise<void>>;
  workspaceTree: () => WorkspaceRoot;
  skills: () => SkillCatalog;
  agentDefinitions: () => AgentDefinitionCatalog;
  discoveryReady: () => boolean;
  hasAgentCatalog: () => boolean;
  commands: () => CommandRuntime;
  commandRuntimesClosed: () => boolean;
  customCommandFactory?: (workspaceRoot: string, stateDirectory: string) => CommandRuntime;
  languageServers: () => LspManager;
  lspServers: () => Parameters<typeof buildServerSpecs>[0];
  currentAgentsConfig: () => ReturnType<HostConfigStore['load']>['agents'];
  currentModelRouting?: () => ReturnType<HostConfigStore['load']>['modelRouting'];
  extraHooks: () => ReturnType<PluginManager['activeHooks']>;
  extraUntrustedHooksCount: () => number;
  extraInstalledHooksByEvent: () => ReturnType<PluginManager['installedHooksByEvent']>;
  extraHookDiagnostics: () => string[];
  sandboxConfigNow: () => SandboxConfig;
  formatterConfig: () => Omit<NonNullable<ToolDispatcherOptions['formatter']>, 'autoFormat'>;
  autoFormatPreference: () => boolean;
  untrackedEffect: () => void;
  toolsEnabled: () => boolean;
  getMode: () => 'chat' | 'plan' | 'review';
  getPermissionMode: () => PermissionMode;
  getPermissionRules: () => PermissionRuleSet | undefined;
  activeSession: () => {id: string; selection: Selection; messages: Message[]} | null;
  currentTurnId: () => string | undefined;
  isClientSending: () => boolean;
  pendingPermissionsCount: () => number;
  pendingQuestionsCount: () => number;
  sessionCostUSD: () => number;
  statusReasoningEffort: () => string | undefined;
  executeScheduledTurn: (
    job: ScheduledJobView,
    iteration: number,
    signal: AbortSignal,
  ) => Promise<{text?: string; costUSD?: number}>;
  executeGoalTurn: (
    prompt: string,
    context: {goal: GoalView; turn: number},
    signal: AbortSignal,
  ) => Promise<GoalTurnExecutionResult>;
  getFirstExecModelError: () => CosmewError | undefined;
  requestClientPermission: (
    request: ApprovalRequest,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
    attribution?: SubagentPromptAttribution,
    onDenialReason?: (reason: ApprovalDenialReason) => void,
  ) => Promise<PermissionResolutionScope>;
  resolveRootConversation: () => Conversation | undefined;
  resolveSubagentModel: (
    modelRef: string,
    defaultAccountId: string,
  ) => {selection: Selection; model: ModelInfo} | undefined;
  availableSubagentModels: (accountId: string) => string[];
  requireSessionSelection: (selection: Selection) => {account: Account; info: ModelInfo};
  modelPort: (account: Account, selection: Selection, info: ModelInfo) => ModelPort;
  projectContext: ProjectContextPort;
  skillPort: SkillsPort;
  withNestedInstructions: (result: ToolResult, signal?: AbortSignal) => Promise<ToolResult>;
  createConversationForSelection: (
    selection: Selection,
    existingSession?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
}

export interface SubagentManagerFactoryOptions {
  depth: number;
  getParentConversation: () => Conversation | undefined;
  getParentSessionId: () => string;
  getParentSelection: () => Selection;
  getParentReasoningEffort: () => string | undefined;
  getParentAnalysisOnly: () => boolean;
  hooks?: HookPort;
}
