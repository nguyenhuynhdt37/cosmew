import type {CosmewClient} from '../client';

export type RemoteSurfaceCategory =
  'rpc' | 'stream' | 'snapshot' | 'subscription' | 'reverse-rpc' | 'unsupported-remote';

export interface RemoteSurfaceEntry {
  readonly category: RemoteSurfaceCategory;
  /** Có cho phép gọi phương thức này qua `RemoteCosmewClient.call()` trên IPC hay không. */
  readonly rpcCallable: boolean;
  /** RPC này có thay đổi trạng thái backend và cần đẩy snapshot mới trước khi hoàn tất không. */
  readonly mutatesState?: boolean;
  /** Tên hàm bất đồng bộ thay thế được báo trong lỗi `UNSUPPORTED_REMOTE`. */
  readonly asyncAlternative?: string;
  /** Lý do ngắn gọn cho người bảo trì và tài liệu. */
  readonly note: string;
}

export type CosmewClientMethodName = keyof CosmewClient;

const mk = (
  category: RemoteSurfaceCategory,
  rpcCallable: boolean,
  note: string,
  mutatesState?: boolean,
  asyncAlternative?: string,
): RemoteSurfaceEntry => ({
  category,
  rpcCallable,
  ...(mutatesState !== undefined ? {mutatesState} : {}),
  ...(asyncAlternative !== undefined ? {asyncAlternative} : {}),
  note,
});

const rpc = (note: string, mutatesState = false) => mk('rpc', true, note, mutatesState);
const stream = (note: string) => mk('stream', false, note, true);
const snap = (note: string) => mk('snapshot', true, note);
const sub = (note: string) => mk('subscription', false, note);
const reverseRpc = (note: string, rpcCallable = true) => mk('reverse-rpc', rpcCallable, note, true);
const unsupported = (method: string, note: string, alt?: string) =>
  mk('unsupported-remote', true, note, true, alt ?? `client.call('${method}', ...args)`);
const unsupportedRead = (method: string, note: string, alt?: string) =>
  mk('unsupported-remote', true, note, false, alt ?? `client.call('${method}', ...args)`);

/**
 * Phân loại đầy đủ mọi thành viên công khai của `CosmewClient` qua ranh giới
 * IPC giữa UI <-> backend (ADR 0129 §2.2).
 *
 * Thêm thành viên công khai mới vào `CosmewClient` mà không khai báo ở đây sẽ
 * làm lỗi cả `bun run typecheck` lẫn bài test đầy đủ bề mặt remote.
 */
export const COSMEW_CLIENT_SURFACE: Record<CosmewClientMethodName, RemoteSurfaceEntry> = {
  // --- Đính kèm & chuẩn bị prompt ---
  stagePromptAttachments: unsupported('stagePromptAttachments', 'Mutates pending prompt attachments on backend'),
  clearPromptAttachments: unsupported('clearPromptAttachments', 'Clears pending prompt attachments on backend'),
  attachImage: rpc('Prepares and stages an image attachment on backend', true),
  imageAttachments: snap('Reads staged image attachments from snapshot'),
  removeImageAttachment: unsupported('removeImageAttachment', 'Removes a staged image attachment on backend'),

  // --- Quyền, sandbox & tin cậy workspace ---
  initialPermissionMode: snap('Reads launch/configured initial permission mode from snapshot'),
  permissionMode: snap('Reads active session permission mode from snapshot'),
  setPermissionMode: unsupported('setPermissionMode', 'Mutates permission mode and revokes grants on backend'),
  cyclePermissionMode: unsupported('cyclePermissionMode', 'Cycles permission mode on backend'),
  permissionSettings: snap('Reads merged permission/sandbox settings snapshot'),
  permissionRules: snap('Reads effective allow/ask/deny permission rules from snapshot'),
  addPermissionRule: unsupported('addPermissionRule', 'Validates and persists a permission rule on backend'),
  removePermissionRule: unsupported('removePermissionRule', 'Removes a permission rule on backend'),
  updateSandbox: unsupported('updateSandbox', 'Updates sandbox settings on backend'),
  sandboxDependencies: rpc('Checks native OS sandbox dependencies on backend'),
  addAdditionalDirectory: unsupported('addAdditionalDirectory', 'Validates and adds a working directory on backend'),
  toolsEnabled: snap('Reads whether workspace tools are enabled from snapshot'),
  setToolsEnabled: unsupported('setToolsEnabled', 'Enables or disables workspace tools on backend'),
  workspaceTrusted: snap('Reads workspace folder consent from snapshot'),
  trustWorkspace: unsupported('trustWorkspace', 'Records workspace folder consent on backend'),
  listToolGrants: snap('Reads session tool grants from snapshot'),
  revokeToolGrants: unsupported('revokeToolGrants', 'Revokes session tool grants on backend'),
  listPermissions: snap('Reads recorded permission requests from snapshot'),
  listPendingPermissions: snap('Reads pending permission prompts from snapshot'),
  enqueuePermissionRequest: unsupported('enqueuePermissionRequest', 'Enqueues a permission prompt on backend'),
  resolvePermission: unsupported(
    'resolvePermission',
    'Verifies scopeHash and resolves a pending permission on backend',
  ),
  requestPermission: reverseRpc(
    'Evaluates policy on backend; prompts UI via interaction event / reverse-RPC when decision is ask',
  ),
  authorizeNetwork: rpc('Evaluates network domain policy on backend and prompts UI if needed', true),
  approvePendingSettings: unsupported(
    'approvePendingSettings',
    'Approves untrusted repository settings hash on backend',
  ),
  setPromptsAvailable: unsupported(
    'setPromptsAvailable',
    'Toggles interactive permission prompt availability on backend',
  ),
  setSettingsTrustPrompts: unsupported(
    'setSettingsTrustPrompts',
    'Toggles repository settings trust prompts on backend',
  ),
  reviewSettingsTrust: unsupported('reviewSettingsTrust', 'Triggers untrusted repository settings review on backend'),
  dismissPermissionDialog: unsupported(
    'dismissPermissionDialog',
    'Safely denies/dismisses a pending permission on backend',
  ),

  // --- Hạn mức turn, chế độ & chỉ dẫn ---
  currentTurnId: snap('Reads current running turn ID from snapshot'),
  defaultTurnBudget: snap('Reads default turn budget from snapshot'),
  setDefaultTurnBudget: unsupported('setDefaultTurnBudget', 'Persists user default turn budget on backend'),
  turnBudget: snap('Reads active session turn budget from snapshot'),
  setTurnBudget: unsupported('setTurnBudget', 'Sets active session turn budget on backend'),
  additionalInstructions: snap('Reads session extra instructions from snapshot'),
  setAdditionalInstructions: unsupported('setAdditionalInstructions', 'Updates session extra instructions on backend'),
  mode: snap('Reads active agent mode (chat/plan/review) from snapshot'),
  setMode: unsupported('setMode', 'Changes active agent mode on backend'),
  cycleMode: unsupported('cycleMode', 'Cycles active agent mode on backend'),
  isSending: snap('Reads whether a turn is currently running from snapshot'),

  // --- Giao diện, chủ đề & tuỳ chọn ---
  appearanceSource: snap('Reads appearance key provenance from snapshot'),
  appearanceNotices: snap('Reads appearance notices from snapshot'),
  getAppearance: snap('Reads resolved global or project appearance from snapshot'),
  updateAppearance: unsupported('updateAppearance', 'Persists appearance patch on backend'),
  loadCustomThemes: snap('Reads loaded custom themes from snapshot'),
  saveCustomTheme: unsupported('saveCustomTheme', 'Validates and saves a custom theme file on backend'),
  removeCustomTheme: unsupported('removeCustomTheme', 'Deletes a custom theme file on backend'),
  userPreferences: snap('Reads user preferences from snapshot'),
  updateUserPreferences: unsupported('updateUserPreferences', 'Persists user preferences on backend'),
  onboardingState: snap('Reads onboarding completion state from snapshot'),
  completeOnboardingStep: unsupported('completeOnboardingStep', 'Persists an onboarding step on backend'),
  editorMode: snap('Reads prompt editor mode (normal/vim) from snapshot'),
  setEditorMode: unsupported('setEditorMode', 'Persists prompt editor mode on backend'),
  subscribeEditorMode: sub('Subscribes to editor mode change notifications in order'),

  // --- Bộ nhớ, kỹ năng, ngữ cảnh dự án & workspace ---
  memories: snap('Reads workspace memory index from snapshot'),
  lessons: snap('Reads learned lessons for the canonical workspace'),
  disableLesson: rpc('Marks a learned lesson dormant', true),
  deleteLesson: rpc('Removes a learned lesson', true),
  resetLesson: rpc('Resets a learned lesson to candidate', true),
  memoryDirectory: snap('Reads workspace memory directory path from snapshot'),
  openMemoryDirectory: rpc('Opens memory directory in host OS file manager'),
  readMemory: rpc('Reads a memory file through ToolDispatcher on backend', true),
  deleteMemory: rpc('Deletes a memory file through ToolDispatcher on backend', true),
  writeMemory: rpc('Writes a memory file through ToolDispatcher on backend', true),
  skills: snap('Reads discovered skills report from snapshot'),
  reloadSkills: unsupported('reloadSkills', 'Reloads skill catalog from disk on backend'),
  saveSkillOverrides: unsupported('saveSkillOverrides', 'Saves skill visibility overrides on backend'),
  skillForCommand: snap('Resolves a slash command against skills in snapshot'),
  isSkillCommand: snap('Checks whether input matches a skill command in snapshot'),
  projectContext: snap('Reads project context report from snapshot'),
  workspace: snap('Reads canonical workspace path from snapshot'),
  listWorkspaceFiles: unsupportedRead('listWorkspaceFiles', 'Scans workspace files on backend filesystem'),
  getWorkspaceDiff: unsupportedRead(
    'getWorkspaceDiff',
    'Computes workspace git diff on backend',
    "client.refreshWorkspaceDiff(options) or client.call('getWorkspaceDiff', options)",
  ),
  refreshWorkspaceDiff: rpc('Computes fresh workspace git diff asynchronously on backend'),
  reviewEvidence: unsupportedRead('reviewEvidence', 'Applies backend read policy redaction to diff files'),

  // --- Plugin, hook, tác vụ theo lịch, chạy lô & câu hỏi phụ ---
  plugins: snap('Reads plugin host snapshot'),
  managePlugin: rpc('Executes a plugin lifecycle action on backend', true),
  reloadPlugins: rpc('Reloads configured plugins on backend', true),
  hooks: snap('Reads configured lifecycle hooks snapshot'),
  hooksManager: rpc('Reads full managed lifecycle hooks snapshot asynchronously from backend'),
  manageHooks: rpc('Executes lifecycle hook CRUD, template, import, and test actions on backend', true),
  onHookRan: sub('Subscribes to lifecycle hook execution events in order'),
  scheduledJobs: snap('Reads scheduled jobs for the active session from snapshot'),
  startScheduledJob: unsupported('startScheduledJob', 'Starts a scheduled job on backend'),
  stopScheduledJob: unsupported('stopScheduledJob', 'Stops one or all scheduled jobs on backend'),
  observeScheduledJobs: sub('Subscribes to scheduled job lifecycle events in order'),
  setScheduledTurnExecutor: reverseRpc(
    'Registers UI async executor invoked from backend via reverse-RPC when a scheduled job fires',
    false,
  ),
  executeScheduledTurn: rpc('Executes a scheduled job iteration on backend', true),
  goal: snap('Reads the active session goal from snapshot'),
  startGoal: unsupported('startGoal', 'Starts an autonomous goal on backend'),
  pauseGoal: unsupported('pauseGoal', 'Pauses an autonomous goal on backend'),
  resumeGoal: unsupported('resumeGoal', 'Resumes an autonomous goal on backend'),
  clearGoal: unsupported('clearGoal', 'Clears an autonomous goal on backend'),
  waitForGoal: rpc('Waits for an autonomous goal to settle on backend', true),
  observeGoal: sub('Subscribes to autonomous goal lifecycle events in order'),
  setGoalTurnExecutor: reverseRpc('Registers a UI executor for goal turns via reverse-RPC', false),
  executeGoalTurn: rpc('Executes an autonomous goal turn on backend', true),
  runBatch: rpc('Runs parallel subagent batch on backend (supports onProgress reverse-RPC callback)', true),
  askSideQuestion: rpc(
    'Runs ephemeral side question on backend without mutating session history (supports onDelta/onReset reverse-RPC callbacks while a turn is busy)',
  ),
  runShellCommand: rpc('Runs !command through backend ToolDispatcher (supports onOutput reverse-RPC callback)', true),

  // --- MCP ---
  mcpStatus: snap('Reads MCP server status summary from snapshot'),
  mcpServers: snap('Reads MCP servers snapshot'),
  mcpPrompts: snap('Reads discovered MCP prompts from snapshot'),
  isMcpPromptCommand: snap('Checks whether raw input matches an MCP prompt slash command in snapshot'),
  resolveMcpPrompt: rpc('Expands an MCP prompt via prompts/get on backend'),
  mcpManager: rpc('Reads full MCP manager snapshot asynchronously from backend'),
  manageMcp: rpc('Executes MCP management, snippet parsing, and user import discovery on backend', true),
  invalidateMcpPermissions: unsupported('invalidateMcpPermissions', 'Revokes MCP permission grants on backend'),
  notifyMcpStatusChanged: unsupported('notifyMcpStatusChanged', 'Triggers MCP status refresh notification on backend'),
  webSearchStatus: snap('Reads built-in Web Search provider preference and credential sources from snapshot'),
  updateWebSearch: rpc('Updates Web Search provider preference or vault API key on backend', true),
  testWebSearch: rpc('Tests Web Search connectivity for the active or requested provider on backend', true),
  notifyWebSearchStatusChanged: unsupported('notifyWebSearchStatusChanged', 'Refreshes Web Search status on backend'),
  voiceStatus: snap('Reads Voice preferences, dedicated API status, and ranked STT models'),
  updateVoice: rpc('Updates Voice preferences, pinned model, or dedicated vault API key on backend', true),
  testVoice: rpc('Tests Voice STT connectivity with a 200ms silent WAV probe on backend', true),
  transcribeVoice: rpc('Transcribes recorded 16kHz mono WAV audio on backend'),
  notifyVoiceStatusChanged: unsupported('notifyVoiceStatusChanged', 'Refreshes Voice status on backend'),

  // --- Năng lực, sự kiện phản ứng & tương tác ---
  availableTools: snap('Reads currently offered Cosmew tool names from snapshot'),
  capabilities: snap('Reads backend capabilities report from snapshot'),
  currentReactiveEvent: snap('Reads latest reactive agent event from snapshot'),
  emitReactiveEvent: unsupported('emitReactiveEvent', 'Emits a reactive agent event on backend'),
  onReactiveEvent: sub('Subscribes to reactive agent events in order'),
  onInteractionEvent: sub('Subscribes to permission/question interaction events in order'),

  // --- Kế hoạch, hỏi người dùng, subagent & tác vụ nền ---
  plan: snap('Reads active session plan state from snapshot'),
  planUpdated: unsupported('planUpdated', 'Notifies backend that plan state changed'),
  pendingPlanApproval: snap('Reads pending plan proposal from snapshot'),
  planProposal: snap('Reads latest plan proposal from snapshot'),
  onPlanProposed: sub('Subscribes to plan proposal events in order'),
  canEnterPlanMode: unsupportedRead(
    'canEnterPlanMode',
    'Checks whether interactive session can enter plan mode on backend',
  ),
  enterPlanMode: unsupported('enterPlanMode', 'Switches active session into read-only plan mode on backend'),
  savePlanDraft: unsupported('savePlanDraft', 'Saves or updates the session Markdown plan draft on backend'),
  canProposePlan: snap('Reads whether interactive plan approval is available from snapshot'),
  proposePlan: reverseRpc('Proposes a plan on backend and awaits UI approval via event / reverse-RPC'),
  editPlanProposal: unsupported('editPlanProposal', 'Edits pending plan proposal revision on backend'),
  resolvePlanApproval: unsupported('resolvePlanApproval', 'Resolves pending plan proposal on backend'),
  setUserInputAvailable: unsupported('setUserInputAvailable', 'Toggles interactive question availability on backend'),
  userInputReady: snap('Reads whether interactive user questions are ready from snapshot'),
  listPendingQuestions: snap('Reads pending user questions from snapshot'),
  askUser: reverseRpc('Asks structured user questions on backend and awaits UI answer via event / reverse-RPC'),
  answerQuestion: unsupported('answerQuestion', 'Submits answers to a pending question on backend'),
  dismissQuestion: unsupported('dismissQuestion', 'Dismisses a pending question on backend'),
  subagents: snap('Reads subagent summaries for active session from snapshot'),
  inspectSubagent: snap('Looks up a subagent summary by ID from snapshot'),
  agentTypes: snap('Reads built-in and custom agent type catalog from snapshot'),
  stopSubagent: unsupported('stopSubagent', 'Aborts a running subagent on backend'),
  sendSubagentMessage: rpc('Sends a mediated follow-up message to a subagent on backend', true),
  onSubagentNotice: sub('Subscribes to background subagent notices in order'),
  backgroundTasks: snap('Reads background tasks for active session from snapshot'),
  stopBackgroundTask: rpc('Stops a background task on backend', true),
  backgroundCurrentTask: rpc('Moves the active foreground task to the background on backend', true),
  onDesktopNotification: sub('Subscribes to deduplicated desktop notifications'),
  onBackgroundTaskEvent: sub('Subscribes to background task lifecycle events in order'),

  // --- Provider, tài khoản & model ---
  status: snap('Reads current status summary (default or project-scoped) from snapshot'),
  beginProviderAuth: rpc('Starts provider OAuth/auth challenge on backend', true),
  cancelProviderAuth: rpc('Cancels an active provider auth challenge on backend', true),
  providerAuthProgress: unsupportedRead('providerAuthProgress', 'Reads live auth challenge progress on backend'),
  listIntegrations: snap('Reads provider integrations catalog from snapshot'),
  listProviders: snap('Reads configured providers from snapshot'),
  listProviderPresets: snap('Reads built-in provider presets from snapshot'),
  addProvider: unsupported('addProvider', 'Adds a provider configuration on backend'),
  updateProvider: unsupported('updateProvider', 'Updates a provider configuration on backend'),
  validateCustomProvider: unsupportedRead('validateCustomProvider', 'Validates custom provider config on backend'),
  removeProvider: unsupported('removeProvider', 'Removes a provider configuration on backend'),
  removeCustomProvider: rpc('Removes a custom provider and its connected accounts on backend', true),
  fetchCustomModels: rpc('Fetches non-billable GET {base}/models for a custom provider on backend', true),
  recentModels: snap('Reads recently selected account+model pairs from snapshot'),
  quickConnectProvider: rpc(
    'Probes and connects a gateway provider on backend (supports chooseModel reverse-RPC)',
    true,
  ),
  listAccounts: snap('Reads configured accounts from snapshot'),
  connectAccount: rpc('Connects and validates a provider account on backend', true),
  verifyAccount: rpc('Verifies active account connectivity on backend', true),
  diagnose: rpc('Runs backend diagnostics report asynchronously'),
  useAccount: unsupported('useAccount', 'Switches active account on backend'),
  renameAccount: unsupported('renameAccount', 'Renames an account on backend'),
  logoutAccount: rpc('Logs out and removes account credentials on backend', true),
  discoverModels: rpc('Discovers provider models asynchronously on backend', true),
  refreshModelMetadata: rpc('Refreshes advisory model metadata asynchronously on backend', false),
  cachedModels: snap('Reads cached models for an account from snapshot'),
  addManualModel: unsupported('addManualModel', 'Adds a manual model ID on backend'),
  selectModel: unsupported('selectModel', 'Persists model selection on backend'),
  imageModelStatus: snap('Reads prioritized image model candidates and selection from snapshot'),
  selectImageModel: unsupported('selectImageModel', 'Pins or clears prioritized image model selection on backend'),
  setReasoningEffort: unsupported('setReasoningEffort', 'Updates session or persisted reasoning effort on backend'),
  setFastMode: unsupported('setFastMode', 'Updates session Fast Mode on backend'),
  switchAccount: rpc('Switches account/model cleanly on backend', true),

  // --- Session, turn, điều hướng, hàng đợi, compaction & đo lường ---
  listSessions: snap('Reads session summaries from snapshot'),
  listAllSessions: snap('Reads session summaries of every project from snapshot'),
  getSession: unsupportedRead('getSession', 'Reads full durable session record from SQLite on backend'),
  createSession: unsupported('createSession', 'Creates and activates a new session in SQLite on backend'),
  resumeSession: unsupported('resumeSession', 'Loads and resumes a durable session on backend'),
  forkSession: unsupported('forkSession', 'Forks a session in SQLite on backend'),
  deleteSession: unsupported('deleteSession', 'Deletes a session from SQLite on backend'),
  clearSessionView: unsupported('clearSessionView', 'Clears active session pointer on backend'),
  activeSession: snap('Reads active session summary and visible messages from snapshot'),
  checkpoints: snap('Reads checkpoints for active session from snapshot'),
  createCommandFile: rpc('Creates a custom slash command file through ToolDispatcher on backend', true),
  renameCurrentSession: rpc('Renames or auto-titles active session on backend', true),
  previewUndo: rpc('Checks the last completed turn and whether its files can be restored'),
  undoLast: rpc('Restores the last completed turn and saves its redo snapshot', true),
  redo: rpc('Reapplies the most recent undo', true),
  rewind: rpc('Rewinds conversation/code to a checkpoint on backend', true),
  exportSession: unsupportedRead('exportSession', 'Exports full session markdown/json from SQLite on backend'),
  sendMessage: stream(
    'Streams ModelEvents from the backend, with attachment and cancellation owned by the remote transport',
  ),
  submitWhileBusy: unsupported('submitWhileBusy', 'Queues or steers input during an active turn on backend'),
  takeQueuedMessage: unsupported('takeQueuedMessage', 'Dequeues the next queued prompt on backend'),
  releaseQueuedMessage: unsupported('releaseQueuedMessage', 'Releases a claimed queued prompt on backend'),
  queuedMessages: snap('Reads queued messages for active session from snapshot'),
  queuedInput: snap('Reads pending steering/queued entries from snapshot'),
  sendQueuedNow: unsupported('sendQueuedNow', 'Interrupts or backgrounds current turn to run queued input on backend'),
  retractQueuedInput: unsupported('retractQueuedInput', 'Retracts queued input text on backend'),
  retractQueuedEntries: unsupported('retractQueuedEntries', 'Selectively retracts queued entries on backend'),
  promptHistory: unsupportedRead('promptHistory', 'Queries durable prompt history from SQLite on backend'),
  steerMessage: unsupported('steerMessage', 'Steers active turn with durable input on backend'),
  supersedeRequirement: rpc('Records explicit requirement supersession on backend', true),
  compact: rpc('Runs model/extractive compaction on backend', true),
  usage: snap('Reads session/account usage summary from snapshot'),
  sessionInterventions: snap('Reads session intervention counts (rejected, cancelled, reverted) from snapshot'),
  limits: snap('Reads cached account limits from snapshot'),
  refreshLimits: rpc('Fetches live account limits/quota asynchronously on backend', true),
  context: snap('Reads context token estimate from snapshot (adjusts locally when draft text is provided)'),
};

export const UNSUPPORTED_REMOTE_METHODS: readonly CosmewClientMethodName[] = Object.freeze(
  (Object.entries(COSMEW_CLIENT_SURFACE) as [CosmewClientMethodName, RemoteSurfaceEntry][])
    .filter(([, entry]) => entry.category === 'unsupported-remote')
    .map(([name]) => name),
);

export function summarizeRemoteSurface(): Record<RemoteSurfaceCategory, number> {
  const counts: Record<RemoteSurfaceCategory, number> = {
    rpc: 0,
    stream: 0,
    snapshot: 0,
    subscription: 0,
    'reverse-rpc': 0,
    'unsupported-remote': 0,
  };
  for (const entry of Object.values(COSMEW_CLIENT_SURFACE)) counts[entry.category] += 1;
  return counts;
}
