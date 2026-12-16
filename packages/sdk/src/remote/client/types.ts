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
  /** Handler reverse-RPC cho prompt xin quyền từ backend; trả về quyết định hoặc `'dismiss'`. */
  onPermissionPrompt?: (
    request: PermissionPromptRequest,
  ) => Promise<PermissionResolutionScope | 'dismiss'> | PermissionResolutionScope | 'dismiss';
  /** Handler reverse-RPC cho prompt `askUser` từ backend; trả về câu trả lời hoặc `null` để bỏ qua. */
  onQuestionPrompt?: (request: PendingQuestion) => Promise<UserAnswers | null> | UserAnswers | null;
  /** Handler reverse-RPC cho prompt `proposePlan` từ backend. */
  onPlanApproval?: (proposal: PlanProposal) => Promise<PlanApprovalResolution> | PlanApprovalResolution;
}

/** Điều khiển đăng ký cục bộ. Chỉ `signal` mới có thể huỷ turn trên backend. */
export interface RemoteStreamOptions {
  signal?: AbortSignal;
  detachSignal?: AbortSignal;
  cancelOnReturn?: boolean;
}

export interface RemoteCosmewClientOptions {
  restartWhenIdle?: boolean;
  handshakeTimeoutMs?: number;
  /** Đọc bất biến UI tái dùng snapshot đã giải mã tới khi đổi; getter mặc định vẫn sao chép phòng vệ. */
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
