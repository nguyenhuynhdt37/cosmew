import type {Usage} from '../telemetry/usage';

export const AUTOMATION_LIMITS = {
  minIntervalMs: 5_000,
  maxIntervalMs: 86_400_000,
  defaultLoopMaxIterations: 10,
  defaultScheduleMaxIterations: 20,
  maxIterationsCap: 100,
  maxJobsPerSession: 8,
  maxConsecutiveErrors: 3,
  maxBatchItems: 12,
  maxPromptChars: 16_384,
} as const;

export type ScheduledJobKind = 'loop' | 'schedule';
export type ScheduledJobStatus = 'active' | 'running' | 'completed' | 'stopped' | 'failed' | 'budget_exceeded';

export interface ScheduledJobSpec {
  kind: ScheduledJobKind;
  prompt: string;
  intervalMs: number;
  runImmediately: boolean;
  maxIterations: number;
  maxEstimatedCostUSD?: number;
  untilSubstring?: string;
  oneShot?: boolean;
}

export interface ScheduledJobView {
  id: string;
  sessionId: string;
  kind: ScheduledJobKind;
  prompt: string;
  intervalMs: number;
  maxIterations: number;
  completedIterations: number;
  consecutiveErrors: number;
  maxEstimatedCostUSD?: number;
  untilSubstring?: string;
  oneShot?: boolean;
  status: ScheduledJobStatus;
  createdAt: string;
  lastRunAt?: string;
  nextRunAt?: string;
  stopReason?: string;
}

export interface ScheduledJobEvent {
  type: 'scheduled.started' | 'scheduled.tick' | 'scheduled.completed' | 'scheduled.stopped' | 'scheduled.failed';
  job: ScheduledJobView;
  message?: string;
}

export interface BatchTaskInput {
  label: string;
  prompt: string;
  agentType?: string;
  isolation?: 'worktree';
}

export interface BatchRunRequest {
  items: BatchTaskInput[];
  agentType?: string;
  isolation?: 'worktree';
  concurrency?: number;
}

export type BatchTaskItemStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface BatchTaskItemView {
  index: number;
  label: string;
  agentType: string;
  isolation?: 'worktree';
  status: BatchTaskItemStatus;
  agentId?: string;
  durationMs?: number;
  toolCount?: number;
  usage?: Usage | null;
  summary?: string;
  errorCode?: string;
}

export interface BatchRunResult {
  status: 'completed' | 'partial' | 'failed' | 'cancelled';
  items: BatchTaskItemView[];
  completedCount: number;
  failedCount: number;
  cancelledCount: number;
  usage: Usage | null;
  durationMs: number;
  summary: string;
}

export type ParsedAutomationCommand =
  | {action: 'list'}
  | {action: 'stop'; target: string}
  | {action: 'start'; spec: ScheduledJobSpec}
  | {action: 'error'; message: string};

export interface AutomationParseOptions {
  minIntervalMs?: number;
  maxIntervalMs?: number;
}

export type ParsedBatchCommand = {ok: true; request: BatchRunRequest} | {ok: false; message: string};
