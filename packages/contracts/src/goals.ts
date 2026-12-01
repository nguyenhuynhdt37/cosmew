import {z} from 'zod';
import {parseDurationMs} from './automation';
import type {ErrorCode} from './events';

export const GOAL_LIMITS = {
  maxObjectiveChars: 4_000,
  defaultMaxTurns: 12,
  maxTurnsCap: 50,
  defaultMaxDurationMs: 30 * 60_000,
  minDurationMs: 60_000,
  maxDurationMs: 8 * 60 * 60_000,
  defaultStagnationThreshold: 2,
  maxSummaryChars: 1_000,
} as const;

export const goalStatusSchema = z.enum(['active', 'paused', 'completed', 'blocked', 'budget_limited', 'cancelled']);
export type GoalStatus = z.infer<typeof goalStatusSchema>;

export const goalVerdictDecisionSchema = z.enum(['done', 'continue', 'blocked']);
export type GoalVerdictDecision = z.infer<typeof goalVerdictDecisionSchema>;

export const goalVerdictSourceSchema = z.enum(['host-oracle', 'evaluator', 'stagnation', 'budget', 'user']);
export type GoalVerdictSource = z.infer<typeof goalVerdictSourceSchema>;

export const goalVerdictSchema = z.strictObject({
  decision: goalVerdictDecisionSchema,
  summary: z.string().max(GOAL_LIMITS.maxSummaryChars),
  nextFocus: z.string().max(GOAL_LIMITS.maxSummaryChars).optional(),
  source: goalVerdictSourceSchema,
  evaluatedAt: z.string().min(1),
});
export type GoalVerdict = z.infer<typeof goalVerdictSchema>;

const objectiveSchema = z.string().trim().min(1).max(GOAL_LIMITS.maxObjectiveChars);
const maxTurnsSchema = z.number().int().min(1).max(GOAL_LIMITS.maxTurnsCap);
const maxCostSchema = z.number().positive().finite();
const maxDurationSchema = z.number().int().min(GOAL_LIMITS.minDurationMs).max(GOAL_LIMITS.maxDurationMs);

export const goalStateSchema = z.strictObject({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  objective: objectiveSchema,
  status: goalStatusSchema,
  turnsCompleted: z.number().int().nonnegative(),
  maxTurns: maxTurnsSchema,
  maxEstimatedCostUSD: maxCostSchema.optional(),
  maxDurationMs: maxDurationSchema,
  startedAt: z.string().min(1),
  updatedAt: z.string().min(1),
  elapsedMs: z.number().nonnegative().finite(),
  spentCostUSD: z.number().nonnegative().finite(),
  stagnationCount: z.number().int().nonnegative(),
  lastFingerprint: z.string().optional(),
  lastVerdict: goalVerdictSchema.optional(),
  stopReason: z.string().optional(),
  ownerPid: z.number().finite().optional(),
});
export type GoalState = z.infer<typeof goalStateSchema>;

export type GoalView = Omit<GoalState, 'lastFingerprint' | 'ownerPid'>;

export const goalStartSpecSchema = z.strictObject({
  objective: objectiveSchema,
  maxTurns: maxTurnsSchema.optional(),
  maxEstimatedCostUSD: maxCostSchema.optional(),
  maxDurationMs: maxDurationSchema.optional(),
});
export type GoalStartSpec = z.infer<typeof goalStartSpecSchema>;

export interface GoalEvent {
  type:
    | 'goal.started'
    | 'goal.turn.started'
    | 'goal.evaluated'
    | 'goal.paused'
    | 'goal.resumed'
    | 'goal.completed'
    | 'goal.stopped';
  goal: GoalView;
  turn?: number;
  message?: string;
}

export interface GoalHostCheck {
  command: string;
  exitCode: number | null;
  summary?: string;
}

export interface GoalHostEvidence {
  openFailedChecks: readonly GoalHostCheck[];
  staleChecksCount?: number;
  modifiedFiles: readonly string[];
  verificationStatus?: 'verified' | 'failed' | 'unverified_modified_oracle' | 'unknown';
  lastErrorCode?: ErrorCode;
}

export interface GoalEvaluationInput {
  objective: string;
  turn: number;
  maxTurns: number;
  lastAssistantText: string;
  evidence: GoalHostEvidence;
}

export interface GoalEvaluationResult {
  decision: GoalVerdictDecision;
  summary: string;
  nextFocus?: string;
}

export interface GoalStorePort {
  getGoal(sessionId: string): GoalState | null;
  saveGoal(state: GoalState): void;
  deleteGoal(sessionId: string): void;
}

export interface GoalEvaluatorPort {
  evaluate(input: GoalEvaluationInput, signal: AbortSignal): Promise<GoalEvaluationResult>;
}

export type ParsedGoalCommand =
  | {action: 'status'}
  | {action: 'pause'}
  | {action: 'resume'}
  | {action: 'clear'}
  | {action: 'start'; spec: GoalStartSpec}
  | {action: 'error'; message: string};

export function parseGoalCommand(rawArgs: string): ParsedGoalCommand {
  let objective = rawArgs.trim();
  switch (objective.toLowerCase()) {
    case '':
    case 'status':
      return {action: 'status'};
    case 'pause':
      return {action: 'pause'};
    case 'resume':
      return {action: 'resume'};
    case 'clear':
    case 'stop':
    case 'off':
    case 'cancel':
    case 'reset':
    case 'none':
      return {action: 'clear'};
  }

  let maxTurns: number | undefined;
  let maxEstimatedCostUSD: number | undefined;
  let maxDurationMs: number | undefined;
  while (objective.startsWith('--')) {
    const token = /^\S+/.exec(objective)![0];
    objective = objective.slice(token.length).trimStart();
    if (token === '--') break;
    const equals = token.indexOf('=');
    const flag = equals === -1 ? token : token.slice(0, equals);
    let value = token.slice(equals + 1);
    if (equals === -1) {
      value = /^\S*/.exec(objective)![0];
      objective = objective.slice(value.length).trimStart();
    }

    switch (flag) {
      case '--max-turns': {
        const parsed = maxTurnsSchema.safeParse(/^\d+$/.test(value) ? Number(value) : NaN);
        if (!parsed.success) {
          return {action: 'error', message: `--max-turns must be an integer from 1 to ${GOAL_LIMITS.maxTurnsCap}.`};
        }
        maxTurns = parsed.data;
        break;
      }
      case '--max-cost': {
        const parsed = maxCostSchema.safeParse(Number(value.replace(/^\$/, '')));
        if (!parsed.success) {
          return {action: 'error', message: '--max-cost must be a positive finite USD amount.'};
        }
        maxEstimatedCostUSD = parsed.data;
        break;
      }
      case '--max-time':
        maxDurationMs = parseDurationMs(value, {
          minIntervalMs: GOAL_LIMITS.minDurationMs,
          maxIntervalMs: GOAL_LIMITS.maxDurationMs,
        });
        if (maxDurationMs === undefined) {
          return {action: 'error', message: '--max-time must be a duration between 1m and 8h.'};
        }
        break;
      default:
        return {action: 'error', message: `Unknown /goal option "${flag.slice(0, 80)}".`};
    }
  }

  if (!objective) return {action: 'error', message: 'A goal objective is required.'};
  if (objective.length > GOAL_LIMITS.maxObjectiveChars) {
    return {action: 'error', message: `The goal objective exceeds ${GOAL_LIMITS.maxObjectiveChars} characters.`};
  }
  return {
    action: 'start',
    spec: {
      objective,
      ...(maxTurns !== undefined ? {maxTurns} : {}),
      ...(maxEstimatedCostUSD !== undefined ? {maxEstimatedCostUSD} : {}),
      ...(maxDurationMs !== undefined ? {maxDurationMs} : {}),
    },
  };
}
