import type {
  ErrorCode,
  GoalEvaluatorPort,
  GoalEvent,
  GoalHostEvidence,
  GoalState,
  GoalStorePort,
  GoalView,
} from '@cosmew/contracts';

export interface GoalTurnResult {
  text: string;
  costUSD?: number;
  evidence?: GoalHostEvidence;
  errorCode?: ErrorCode;
}

export interface GoalRunnerOptions {
  store?: GoalStorePort;
  isBusy(sessionId: string): boolean;
  executeTurn(
    sessionId: string,
    prompt: string,
    context: {goal: GoalView; turn: number},
    signal: AbortSignal,
  ): Promise<GoalTurnResult>;
  evaluator?: GoalEvaluatorPort;
  getSessionCostUSD?(sessionId: string): number;
  onEvent?(event: GoalEvent): void;
  now?(): number;
  stagnationThreshold?: number;
  ownerPid?: number;
}

export interface ActiveRun {
  state: GoalState;
  controller: AbortController;
  activeSince: number;
  elapsedBeforeRun: number;
  turnCostBefore?: number;
  seenFingerprints: Set<string>;
  lastOpenFailureKey?: string;
  interruptError?: {error: unknown};
}

export type StopStatus = 'paused' | 'completed' | 'blocked' | 'budget_limited';

export const TERMINAL_TURN_ERRORS = new Set<ErrorCode>([
  'POLICY',
  'AUTH',
  'FORBIDDEN',
  'PROVIDER_BILLING',
  'CONTEXT_LIMIT',
  'STALLED',
  'STORAGE',
  'UNSUPPORTED',
  'BUDGET',
]);

export const EMPTY_EVIDENCE: GoalHostEvidence = {openFailedChecks: [], modifiedFiles: []};
export const INTERRUPT_REASON = 'Paused on interrupt; run /goal resume to continue.';
