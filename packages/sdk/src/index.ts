export * from './client';
export * from './remote';
export {connectUnixSocketClient, createUnixSocketServer, ensurePrivateRunDirectory} from './remote/unix-socket';

export * from './commands';
export * from './limits';

export {parseMemoryCitations} from './memory-citations';

export type {PlanProposal, PlanApprovalResolution, PlanApprovalOutcome} from '@cosmew/contracts';

export type {
  BackgroundTask,
  BackgroundTaskEvent,
  BackgroundTaskStopOptions,
  HookImportCandidate,
  HookImportSource,
  HookImportSourceId,
  HookManagementAction,
  HookManagementResult,
  HookRanEvent,
  HookSettingsScope,
  HooksManagerSnapshot,
  HooksSnapshot,
  HookTemplate,
  HookTemplateCategory,
  HookTestResult,
  HookValidationIssue,
  ManagedHookLocator,
  ManagedHookStatus,
  ManagedHookView,
  McpServersSnapshot,
  PluginCatalogItem,
  PluginCatalogSourceKind,
  PluginDoctorCheck,
  PluginDoctorReport,
  PluginImportCandidate,
  PluginImportMarketplaceCandidate,
  PluginImportSource,
  PluginImportSourceId,
} from '@cosmew/contracts';

export type {
  CheckpointView,
  RewindScope,
  RewindOutcome,
  UndoInput,
  UndoPreview,
  UndoRedoOutcome,
} from '@cosmew/contracts';

export type {WorkspaceDiffBase, WorkspaceDiffOptions, WorkspaceDiffReport} from '@cosmew/contracts';

export type {PromptHistoryScope, PromptHistoryEntry, RetractQueuedOptions, QueuedInputEntry} from '@cosmew/contracts';

export type {WorkspaceDiffFile, ToolResult} from '@cosmew/contracts';

export type {
  McpConnectionState,
  McpServerConfiguration,
  McpCatalogRecipe,
  McpCatalogItem,
  McpImportCandidate,
  McpImportSource,
  McpImportSourceId,
  McpManagedValue,
  McpManagedServer,
  McpManagerSnapshot,
  McpManagementAction,
  McpManagementResult,
  McpPromptArgumentView,
  McpPromptView,
  McpPromptResolution,
} from '@cosmew/contracts';

export {suggestedServerName} from '@cosmew/contracts';
