import type {
  ActiveTaskCheckpoint,
  ContextIntegrityCounts,
  ContextSnapshot,
  ConversationStore,
  ExecutionEventData,
  ForkedPromptPrefix,
  HookPort,
  HookSessionStartSource,
  LessonsPort,
  Message,
  ModelEvent,
  ModelPort,
  ModelRequest,
  ProjectContextPort,
  ProviderReplay,
  RequestContext,
  Selection,
  TokenOptimizationAudit,
  ToolCall,
  ToolDescriptor,
  ToolPort,
  TurnBudget,
  TurnReceipt,
  TurnStopReason,
  SkillsPort,
  Usage,
  readOptimizationFlags,
} from '@cosmew/contracts';
import {GENERATION_LIMITS} from '@cosmew/contracts';
import {estimateContextTokens} from '../context/builder';
import {AUTO_COMPACT_FRACTION, type CompactionModelTarget} from '../context/model-compaction';
import type {CacheProjection, CacheRequestPrefix, CacheTelemetry} from './cache-telemetry';
import type {ContextCompactor} from '../context/compaction';
import type {ProgressQueue} from './progress-queue';
import type {ReadInvocation, ReadVisibility} from '../context/read-visibility';

export type {CompactionModelTarget};

/**
 * Internal safety limits (ADR 0030). They are not work budgets: a normal turn never reaches them, and
 * each one ends the turn with a named stop reason or error instead of a silent stop. There is no
 * default per-turn round or tool-call ceiling; the loop runs until the model stops asking for tools,
 * a user-configured budget runs out, or the context window is full.
 */
export const SAFETY_LIMITS = {
  /** Retries of a model request whose stream failed (Codex DEFAULT_STREAM_MAX_RETRIES). */
  roundRetries: GENERATION_LIMITS.streamMaxRetries,
  /** Context window assumed when the model does not report one (conservative). */
  unknownContextTokens: 128000,
  /** Fraction of the usable window after which tools are withdrawn for a final answer. */
  contextReserve: AUTO_COMPACT_FRACTION,
  /** Parallel-declared calls holding the shared execution slot at once (ADR 0033). Others run exclusively. */
  parallelTools: 4,
} as const;

/** Conservative token estimate when exact tokenization is unavailable (about 3 characters per token). */
export const estimateTokens = estimateContextTokens;

export interface ConversationOptions {
  providerId?: string;
  cacheKey?: () => string | undefined;
  forkedPromptPrefix?: () => ForkedPromptPrefix | undefined;
  workspaceRoot?: string;
  skills?: SkillsPort;
  /** Main sessions only; S5 subagents must omit this injected context port. */
  memories?: {context(): string};
  lessons?: () => LessonsPort | undefined;
  /**
   * Extra lower-trust context messages (custom agent catalog, a child's custom agent definition). They share the
   * repository-context trust boundary: user-role data, never `ModelRequest.instructions`.
   */
  contextNotes?: () => string[];
  /** Extra host instructions appended to model requests and included in turn context estimates. */
  additionalInstructions?: () => string | undefined;
  /** Optional user work budget, read at the start of every turn. */
  budget?: () => TurnBudget | undefined;
  /** Optional override for concurrent shared-slot tool executions. */
  parallelSlots?: () => number | undefined;
  /** Model context window in tokens, when known. */
  contextLimit?: () => number | null | undefined;
  outputLimit?: () => number | null | undefined;
  /** The provider's `stream_max_retries` (host config); absent means the Codex default. */
  streamMaxRetries?: () => number | undefined;
  compactor?: ContextCompactor;
  /** User preference for automatic checkpoints. Manual compaction is independent. */
  autoCompact?: () => boolean;
  /** Model-written compaction (ADR 0054). Default on; `false` keeps only the extractive checkpoint. */
  modelCompaction?: boolean;
  /**
   * Optional routed model for compaction summaries (`[model_routing]` compact / small_model; ADR 0188).
   * Absent or returning `undefined` preserves primary-model compaction and KV-cache prefix replay.
   */
  resolveCompactionModel?: () => CompactionModelTarget | undefined;
  /** Explicit analysis modes cannot be converted into mutating artifact recovery. */
  analysisOnly?: () => boolean;
  /** Trusted lifecycle hooks (ADR 0120, ADR 0164). */
  hooks?: HookPort;
  /** Initial session-start source when claiming `SessionStart` hooks for this conversation. */
  sessionStartSource?: HookSessionStartSource;
  /** Present when this conversation belongs to a spawned subagent. */
  subagent?: {agentId: string; agentType: string};
  /** Injected wait used for retry backoff (tests). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Accepted user input that has not reached the model yet. */
export interface PendingInput {
  steerId: string;
  message: Message;
}

/** The single owner of a running turn. Steering is accepted only while `accepting` is true. */
export interface ActiveTurn {
  id: string;
  accepting: boolean;
  pending: PendingInput[];
  /** Set while a model response streams; arriving steering calls it to preempt the response. */
  wake?: () => void;
  requestContext?: RequestContext;
  tokenOptimization?: TokenOptimizationAudit;
  promptPrefix?: () => ForkedPromptPrefix;
  /** Fold subagent token/cost usage into this running turn's receipt (Wave 2 S5). */
  addUsage?: (usage: Usage) => void;
  /** Snapshot of committed + in-turn messages up to the current round for `fork_context` (Wave 2 S5). */
  inTurnMessages?: () => Message[];
  /** Caps of this turn and what it (and its subagents) used so far, for subagent budget inheritance (S5c). */
  limits?: () => TurnLimitsSnapshot;
}

export interface TurnLimitsSnapshot {
  maxOutputTokens?: number;
  maxEstimatedCostUSD?: number;
  budget: TurnBudget;
  /** Parent model usage plus subagent usage already folded into the receipt. */
  usage: Usage | null;
  elapsedMs: number;
}

/** Conversation state shared with the running turn, which updates it as the journal advances. */
export interface ConversationState {
  messages: Message[];
  /**
   * Session-owned input queue (Codex keeps pending input when a task finishes): steering a finished
   * turn accepted but never delivered. It is durable in the journal and opens the next turn.
   */
  pendingInput: PendingInput[];
  task?: ActiveTaskCheckpoint;
  snapshot?: ContextSnapshot;
}

/** What a turn needs from its conversation. */
export interface TurnHost {
  id: string;
  selection: Selection;
  model: ModelPort;
  store: ConversationStore;
  tools?: ToolPort;
  requestToolDescriptors(): ToolDescriptor[];
  projectContext?: ProjectContextPort;
  options: ConversationOptions;
  /** Called when the provider rejects the tool definitions themselves (ADR 0017). */
  onToolsRejected?: () => void;
  state: ConversationState;
  cacheTracker: CacheTelemetry;
  readVisibility: ReadVisibility;
  /** The turn became durable and may receive steering. */
  activate(turn: ActiveTurn): void;
  /** The turn is over; it no longer owns the conversation. */
  release(turn: ActiveTurn): void;
  /** Re-sync cached token optimization metadata after durable turn history refresh. */
  refreshTokenAudit?(turn: ActiveTurn): void;
  /** Returns the SessionStart source once per conversation so SessionStart hooks run only on the first turn. */
  claimSessionStartHooks?(): HookSessionStartSource | undefined;
}

/** Per-request settings of one `send` call. */
export interface TurnRequest {
  /** Durable finishing-turn inbox entry acknowledged with user acceptance. */
  queuedInputId?: string;
  signal?: AbortSignal;
  /** Absent: no output cap is sent (Codex); the model's own limit applies. */
  maxOutputTokens?: number;
  maxEstimatedCostUSD?: number;
  reasoningEffort?: string;
  fastMode?: boolean;
}

/** Shared payload fields passed to every turn-scoped lifecycle hook. */
export interface HookBasePayload {
  sessionId: string;
  turnId?: string;
  providerId?: string;
  cwd?: string;
  model: string;
  agentId?: string;
  agentType?: string;
}

/** Everything one model request needs, built fresh before every request. */
export interface PreparedRequest {
  presentedReads?: readonly string[];
  readInvocation?: (callId: string) => ReadInvocation;
  archiveOutputIds: readonly string[];
  cacheKey: string;
  history: Message[];
  /** Tools offered in this request (none once a budget or the context window stopped tool use). */
  available: ToolDescriptor[];
  tools: ModelRequest['tools'];
  toolChoice?: ModelRequest['toolChoice'];
  offerTools: boolean;
  instructions: string;
  additionalInstructions?: string;
  context: RequestContext;
  tokenOptimization?: TokenOptimizationAudit;
  cacheProjection: CacheProjection;
  integrity?: ContextIntegrityCounts;
  lessonNotice?: {message: Message; ids: string[]; correction: boolean};
  projectMessageCount: number;
  usesReasoningEffort: boolean;
}

/** What one model response produced. */
export interface SampleResult {
  text: string;
  reasoned: boolean;
  /** The streamed reasoning, kept so a provider that requires it can be sent it back (ADR 0048). */
  reasoningText: string;
  providerReplay?: ProviderReplay;
  /** True when a stop-completed response contained only interim commentary without tool calls or a final answer. */
  commentaryOnly?: boolean;
  usage?: Usage;
  terminal?: Extract<ModelEvent, {type: 'completed'}>;
  cachePrefix?: CacheRequestPrefix;
  requestedAt?: number;
  previousSampleAt?: number;
  calls: ToolCall[];
  /** Codex InstantInterrupt: accepted steering stopped this response; its unfinished items are void. */
  preempted: boolean;
  streamError?: unknown;
  /** The caller stopped iterating while this response was being read. */
  closedByConsumer?: boolean;
}

export type TurnToolHeader = Pick<PreparedRequest, 'tools' | 'instructions' | 'additionalInstructions'>;

export interface RuntimeNoticeEntry {
  afterStep: number;
  message: Message;
  artifact: boolean;
}

export type StagnationAction = 'none' | 'notice' | 'stalled';

/** Shared turn runtime collaborators passed to internal turn sub-modules. */
export interface TurnSharedContext {
  readonly host: TurnHost;
  readonly turnId: string;
  readonly user: Message;
  readonly request: TurnRequest;
  readonly signal: AbortSignal;
  readonly turnAbort: AbortController;
  readonly budget: TurnBudget;
  readonly flags: ReturnType<typeof readOptimizationFlags>;
  readonly turn: ActiveTurn;
  readonly receipt: TurnReceipt;
  readonly progress: ProgressQueue;
  readonly startedAt: number;
  hookBaseInput(): HookBasePayload;
  getStop(): TurnStopReason | undefined;
  setStop(reason: TurnStopReason): void;
  record(event: ExecutionEventData): number;
  observeTurn(): void;
  pushRuntimeNotice(text: string, artifact?: boolean): void;
  pushSteps(...messages: Message[]): void;
  workExhausted(): TurnStopReason | undefined;
}
