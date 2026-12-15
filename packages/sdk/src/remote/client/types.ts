import type {
  ModelEvent,
  PendingQuestion,
  PermissionPromptRequest,
  PermissionResolutionScope,
  PlanApprovalResolution,
  PlanProposal,
  UserAnswers,
} from '@cosmew/contracts';
import type {RemoteEventChannel, RemoteStateSnapshot} from '../protocol';
import type {CosmewClientMethodName} from '../surface';

export interface RemoteUiHandlers {
  /** Reverse-RPC handler for backend permission prompts; return a decision or `'dismiss'`. */
  onPermissionPrompt?: (
    request: PermissionPromptRequest,
  ) => Promise<PermissionResolutionScope | 'dismiss'> | PermissionResolutionScope | 'dismiss';
  /** Reverse-RPC handler for backend `askUser` prompts; return answers or `null` to dismiss. */
  onQuestionPrompt?: (request: PendingQuestion) => Promise<UserAnswers | null> | UserAnswers | null;
  /** Reverse-RPC handler for backend `proposePlan` prompts. */
  onPlanApproval?: (proposal: PlanProposal) => Promise<PlanApprovalResolution> | PlanApprovalResolution;
}

/** Local subscription controls. Only `signal` can cancel the backend turn. */
export interface RemoteStreamOptions {
  signal?: AbortSignal;
  detachSignal?: AbortSignal;
  cancelOnReturn?: boolean;
}

export interface RemoteCosmewClientOptions {
  restartWhenIdle?: boolean;
  handshakeTimeoutMs?: number;
  /** UI-only immutable reads reuse a decoded snapshot until the backend replaces it.
   * Default getters retain defensive-copy semantics for other SDK consumers. */
  immutableSnapshotReads?: boolean;
}

export interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

export interface StreamQueue {
  items: ModelEvent[];
  waiters: ((result: IteratorResult<ModelEvent>) => void)[];
  rejectWaiters: ((error: Error) => void)[];
  ended: boolean;
  error: Error | null;
  cleanup: () => void;
}

export type SubscriptionChannel = RemoteEventChannel | 'desktop.notification';

export const SUBSCRIPTION_CHANNELS: Partial<Record<CosmewClientMethodName, SubscriptionChannel>> = {
  onReactiveEvent: 'reactive',
  onInteractionEvent: 'interaction',
  onPlanProposed: 'plan.proposed',
  onSubagentNotice: 'subagent.notice',
  onBackgroundTaskEvent: 'background.task',
  onHookRan: 'hook.ran',
  observeScheduledJobs: 'scheduled.job',
  observeGoal: 'goal',
  subscribeEditorMode: 'editor.mode',
  onDesktopNotification: 'desktop.notification',
};

export const SNAPSHOT_KEY_ALIASES: Partial<Record<CosmewClientMethodName, keyof RemoteStateSnapshot>> = {
  listToolGrants: 'toolGrants',
  listPermissions: 'permissions',
  listPendingPermissions: 'pendingPermissions',
  loadCustomThemes: 'customThemes',
  listPendingQuestions: 'pendingQuestions',
  listIntegrations: 'integrations',
  listProviders: 'providers',
  listProviderPresets: 'providerPresets',
  listAccounts: 'accounts',
  listSessions: 'sessions',
  listAllSessions: 'allSessions',
};
