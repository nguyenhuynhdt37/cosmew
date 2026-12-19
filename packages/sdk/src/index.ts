export {HannesClient, LocalCosmewClient, type CosmewClient, type FutrynBackendPorts} from './client';

export type {AskSideQuestionOptions, CosmewBackendPorts} from './domains/types/ports';
export type {PermissionDenialReason} from './domains/permissions/main';
export type {
  AccountVerification,
  AccountVerificationFailure,
  AgentMode,
  AppearanceStore,
  BackendCapabilitiesReport,
  ClientSessionState,
  ConnectAccountInput,
  DisplayMode,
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
  TerminalRuntimeReport,
  UiLanguage,
  UserPreferences,
  UserPreferencesStore,
  VerifyAccountOptions,
} from './domains/types/client-types';
export {
  DEFAULT_USER_PREFERENCES,
  McpManagementError,
  accountVerificationFailure,
  committedSessionMessages,
  isDisplayMode,
  isUiLanguage,
  pickSync,
  visibleMessage,
} from './domains/types/helpers';

export {
  RemoteBackendError,
  UnsupportedRemoteError,
  deserializeError,
  serializeError,
  type RemoteErrorCode,
  type SerializedError,
} from './remote/errors';
export {
  decodeWireValue,
  encodeWireValue,
  type WireDecodeHooks,
  type WireEncodeHooks,
  type WireTaggedValue,
  type WireValue,
} from './remote/wire-codec';
export {
  REMOTE_IPC_PROTOCOL_VERSION,
  type BackendExitedEvent,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteClientTransport,
  type RemoteEventChannel,
  type RemoteHostTransport,
  type RemoteStateSnapshot,
} from './remote/protocol';
export {
  COSMEW_CLIENT_SURFACE,
  UNSUPPORTED_REMOTE_METHODS,
  summarizeRemoteSurface,
  type CosmewClientMethodName,
  type RemoteSurfaceCategory,
  type RemoteSurfaceEntry,
} from './remote/surface';
export {buildRemoteSnapshot} from './remote/host/snapshot-builder';
export {CosmewIpcHost, type CosmewIpcHostOptions} from './remote/host/main';
export {
  RemoteCosmewClient,
  type RemoteCosmewClientOptions,
  type RemoteStreamOptions,
  type RemoteUiHandlers,
} from './remote/client/main';
export {connectUnixSocketClient, createUnixSocketServer, ensurePrivateRunDirectory} from './remote/unix-socket';

export {SLASH_COMMANDS} from './commands/catalog';
export {
  acceptSlashSelection,
  commandForShortcut,
  isSlashCommandInput,
  normalizeSlashCommandName,
  parseSlashCommand,
} from './commands/parser';
export type {CommandHandler, CommandOverlay, ParsedSlashCommand, SlashCommandDef} from './commands/types';

export {quotaItems, type AccountLimits, type FetchAccountLimits, type LimitItem} from './limits';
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
  ImageModelCandidate,
  ImageModelStatus,
  ImageSelectionSource,
  ImageWireKind,
  VoiceCandidateKind,
  VoiceConfigPatch,
  VoiceKeySource,
  VoiceMode,
  VoiceModelCandidate,
  VoicePinnedTarget,
  VoicePreferences,
  VoiceSelectionSource,
  VoiceStatus,
  VoiceTestResult,
  VoiceTranscriptionPort,
  VoiceTranscriptionRequest,
  VoiceTranscriptionResult,
  VoiceWireKind,
  DedicatedVoiceConfig,
  DedicatedVoicePatch,
  DedicatedVoicePresetId,
  DedicatedVoicePresetMeta,
  DedicatedVoiceStatus,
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
