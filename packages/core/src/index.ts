export {
  Conversation,
  SAFETY_LIMITS,
  estimateTokens,
  type CompactionModelTarget,
  type ConversationOptions,
  type PromptPrefixSnapshot,
  type SideQuestionContext,
  type TurnLimitsSnapshot,
} from './agent/engine';
export type {CacheInvalidationReason, CacheRequestPrefix, CacheRequestTelemetry} from './agent/cache-telemetry';
export {explorationGuidance, budgetExhaustedNotice} from './agent/guidance';
export {resolvePromptFamily, type PromptModelFamily} from './agent/prompt-profiles';
export {ExecutionGate} from './agent/tool-runtime';
export {estimateInitialContext, requestInstructions} from './agent/request-context';

export {DEFAULT_OPTIMIZATION_FLAGS, readOptimizationFlags, type OptimizationFlags} from '@cosmew/contracts';
export {
  auditTokenOptimization,
  compactCommandResultForModel,
  estimateContextTokens,
  normalizeHistory,
} from './context/builder';
export {compactHistory, useContextSnapshot, DeterministicCompactor, type ContextCompactor} from './context/compaction';
export {
  AUTO_COMPACT_FRACTION,
  AUTO_COMPACT_MAX_FRACTION,
  AUTO_COMPACT_MIN_FRACTION,
  COMPACT_RECENT_ROUND_MAX_TOKENS,
  COMPACT_USER_MESSAGE_MAX_TOKENS,
  COMPACTION_PROMPT,
  SUMMARY_PREFIX,
  autoCompactThreshold,
} from './context/model-compaction';

export {summarizeCheckpointSpan} from './context/rewind-summary';
export {learnFromUndo, learnFromUserShell} from './context/lesson-mistakes';
export {
  AUTO_MEMORY_PROMPT,
  extractAutoMemories,
  looksLikeSensitiveMemory,
  parseExtractedMemories,
  type AutoMemoryExtractionOptions,
  type AutoMemoryExtractionResult,
} from './context/memory-extraction';
export {
  SessionScheduler,
  formatDurationMs,
  parseDurationMs,
  parseLoopCommand,
  parseScheduleCommand,
  type AutomationParseOptions,
  type ParsedAutomationCommand,
  type SessionSchedulerOptions,
} from './automation/scheduler';
export {GoalRunner, type GoalRunnerOptions, type GoalTurnResult} from './automation/goal/main';
