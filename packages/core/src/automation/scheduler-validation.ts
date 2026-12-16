import {
  AUTOMATION_LIMITS,
  CosmewError,
  type ScheduledJobSpec,
  type ScheduledJobStatus,
  type ScheduledJobView,
} from '@cosmew/contracts';

export interface InternalScheduledJob {
  id: string;
  sessionId: string;
  spec: ScheduledJobSpec;
  status: ScheduledJobStatus;
  completedIterations: number;
  consecutiveErrors: number;
  createdAt: string;
  lastRunAt?: string;
  nextRunAt?: string;
  stopReason?: string;
  baselineCostUSD: number;
  cumulativeCostUSD: number;
  timer?: unknown;
  abortController: AbortController;
  waitingForIdle: boolean;
  anchorAt?: number;
  terminalSeq?: number;
}

export type TerminalJobStatus = Exclude<ScheduledJobStatus, 'active' | 'running'>;

export function isTerminalJobStatus(status: ScheduledJobStatus): boolean {
  return status !== 'active' && status !== 'running';
}

export function validateScheduledJobSpec(
  sessionId: string,
  spec: ScheduledJobSpec,
  minIntervalMs: number,
  activeCountForSession: number,
): void {
  if (!sessionId || !spec.prompt.trim() || spec.prompt.length > AUTOMATION_LIMITS.maxPromptChars) {
    throw new CosmewError('INVALID_INPUT');
  }
  if (
    !Number.isFinite(spec.intervalMs) ||
    spec.intervalMs < minIntervalMs ||
    spec.intervalMs > AUTOMATION_LIMITS.maxIntervalMs
  ) {
    throw new CosmewError('INVALID_INPUT');
  }
  if (
    !Number.isInteger(spec.maxIterations) ||
    spec.maxIterations < 1 ||
    spec.maxIterations > AUTOMATION_LIMITS.maxIterationsCap
  ) {
    throw new CosmewError('INVALID_INPUT');
  }
  if (
    spec.maxEstimatedCostUSD !== undefined &&
    (!Number.isFinite(spec.maxEstimatedCostUSD) || spec.maxEstimatedCostUSD <= 0)
  ) {
    throw new CosmewError('INVALID_INPUT');
  }
  if (activeCountForSession >= AUTOMATION_LIMITS.maxJobsPerSession) {
    throw new CosmewError('POLICY');
  }
}

export function toScheduledJobView(job: InternalScheduledJob): ScheduledJobView {
  return {
    id: job.id,
    sessionId: job.sessionId,
    kind: job.spec.kind,
    prompt: job.spec.prompt,
    intervalMs: job.spec.intervalMs,
    maxIterations: job.spec.maxIterations,
    completedIterations: job.completedIterations,
    consecutiveErrors: job.consecutiveErrors,
    ...(job.spec.maxEstimatedCostUSD !== undefined ? {maxEstimatedCostUSD: job.spec.maxEstimatedCostUSD} : {}),
    ...(job.spec.untilSubstring !== undefined ? {untilSubstring: job.spec.untilSubstring} : {}),
    ...(job.spec.oneShot ? {oneShot: true} : {}),
    status: job.status,
    createdAt: job.createdAt,
    ...(job.lastRunAt ? {lastRunAt: job.lastRunAt} : {}),
    ...(job.nextRunAt ? {nextRunAt: job.nextRunAt} : {}),
    ...(job.stopReason ? {stopReason: job.stopReason} : {}),
  };
}

export function isScheduledJobBudgetExceeded(
  job: InternalScheduledJob,
  getSessionCostUSD?: (sessionId: string) => number,
): boolean {
  if (job.spec.maxEstimatedCostUSD === undefined) return false;
  const sessionDelta =
    getSessionCostUSD !== undefined ? Math.max(0, getSessionCostUSD(job.sessionId) - job.baselineCostUSD) : 0;
  return Math.max(job.cumulativeCostUSD, sessionDelta) >= job.spec.maxEstimatedCostUSD;
}

export function computeNextScheduleDelay(
  job: InternalScheduledJob,
  now: number,
): {delayMs: number; nextAnchor?: number} {
  if (job.spec.kind !== 'schedule') return {delayMs: job.spec.intervalMs};
  const interval = job.spec.intervalMs;
  const anchor = job.anchorAt;
  if (anchor === undefined || now < anchor) return {delayMs: interval, nextAnchor: now + interval};
  const steps = Math.floor((now - anchor) / interval) + 1;
  const nextAnchor = anchor + steps * interval;
  return {delayMs: Math.max(0, nextAnchor - now), nextAnchor};
}
