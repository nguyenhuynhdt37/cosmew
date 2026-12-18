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
import type {PersistentNoticeKind, PersistentNoticeMeta, SessionProjections} from './projector/session-projections';

export type {CompactionModelTarget, PersistentNoticeKind, PersistentNoticeMeta};

/**
 * Giới hạn an toàn nội bộ (ADR 0030). Không phải ngân sách làm việc: turn bình thường sẽ không chạm tới,
 * và mỗi giới hạn kết thúc turn kèm lý do dừng hoặc lỗi rõ ràng thay vì dừng im lặng. Không có trần
 * vòng hay tool call mặc định mỗi turn; vòng lặp chạy tới khi model ngừng gọi tool,
 * ngân sách người dùng cấu hình cạn hoặc cửa sổ ngữ cảnh đầy.
 */
export const SAFETY_LIMITS = {
  /** Số lần thử lại request model khi stream lỗi (Codex DEFAULT_STREAM_MAX_RETRIES). */
  roundRetries: GENERATION_LIMITS.streamMaxRetries,
  /** Cửa sổ ngữ cảnh giả định an toàn khi model không khai báo. */
  unknownContextTokens: 128000,
  /** Tỷ lệ cửa sổ khả dụng vượt quá sẽ rút tool để model trả lời cuối. */
  contextReserve: AUTO_COMPACT_FRACTION,
  /** Số lời gọi khai báo song song giữ cùng slot thực thi chia sẻ (ADR 0033); các lệnh khác chạy độc quyền. */
  parallelTools: 4,
} as const;

/** Ước lượng token an toàn khi không có bộ tách token chính xác (khoảng 3 ký tự mỗi token). */
export const estimateTokens = estimateContextTokens;

export interface ConversationOptions {
  providerId?: string;
  cacheKey?: () => string | undefined;
  forkedPromptPrefix?: () => ForkedPromptPrefix | undefined;
  workspaceRoot?: string;
  skills?: SkillsPort;
  /** Chỉ dùng cho session chính; subagent S5 phải bỏ qua context port tiêm vào này. */
  memories?: {context(): string};
  lessons?: () => LessonsPort | undefined;
  /**
   * Các message ngữ cảnh độ tin cậy thấp bổ sung (danh mục custom agent, định nghĩa custom agent của con).
   * Chúng dùng chung ranh giới tin cậy ngữ cảnh repo: dữ liệu vai trò user, không đưa vào `ModelRequest.instructions`.
   */
  contextNotes?: () => string[];
  /** Hướng dẫn host bổ sung gắn vào request model và tính trong ước lượng ngữ cảnh turn. */
  additionalInstructions?: () => string | undefined;
  /** Ngân sách làm việc tuỳ chọn của người dùng, đọc ở đầu mỗi turn. */
  budget?: () => TurnBudget | undefined;
  /** Ghi đè tuỳ chọn cho số lượng thực thi tool đồng thời trên slot chia sẻ. */
  parallelSlots?: () => number | undefined;
  /** Cửa sổ ngữ cảnh của model tính theo token, khi đã biết. */
  contextLimit?: () => number | null | undefined;
  outputLimit?: () => number | null | undefined;
  /** Tham số `stream_max_retries` của provider (cấu hình host); bỏ trống sẽ dùng mặc định Codex. */
  streamMaxRetries?: () => number | undefined;
  compactor?: ContextCompactor;
  /** Tuỳ chọn người dùng cho checkpoint tự động; compaction thủ công hoạt động độc lập. */
  autoCompact?: () => boolean;
  /** Compaction do model viết (ADR 0054). Mặc định bật; `false` chỉ giữ checkpoint trích xuất. */
  modelCompaction?: boolean;
  /**
   * Model định tuyến tuỳ chọn cho tóm tắt compaction (`[model_routing]` compact / small_model; ADR 0188).
   * Bỏ trống hoặc trả về `undefined` sẽ giữ compaction bằng model chính và replay tiền tố KV-cache.
   */
  resolveCompactionModel?: () => CompactionModelTarget | undefined;
  /** Các chế độ phân tích tường minh không thể chuyển thành khôi phục có chỉnh sửa tạo tác. */
  analysisOnly?: () => boolean;
  /** Các hook vòng đời đáng tin cậy (ADR 0120, ADR 0164). */
  hooks?: HookPort;
  /** Nguồn khởi tạo session ban đầu khi kích hoạt các hook `SessionStart` cho hội thoại này. */
  sessionStartSource?: HookSessionStartSource;
  /** Có mặt khi hội thoại này thuộc về một subagent được khởi chạy. */
  subagent?: {agentId: string; agentType: string};
  /** Hàm chờ tiêm vào phục vụ retry backoff (dùng trong test). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Input người dùng đã tiếp nhận nhưng chưa gửi tới model. */
export interface PendingInput {
  steerId: string;
  message: Message;
}

export interface PromptPrefixSnapshot {
  prefix: ForkedPromptPrefix;
  selection: Selection;
  reasoningEffort?: string;
  fastMode?: boolean;
}

export interface SideQuestionContext {
  messages: Message[];
  prefix?: PromptPrefixSnapshot & {cacheWarm: boolean};
}

/** Chủ sở hữu duy nhất của turn đang chạy. Steering chỉ được nhận khi `accepting` bằng true. */
export interface ActiveTurn {
  id: string;
  accepting: boolean;
  pending: PendingInput[];
  /** Đặt khi phản hồi model đang stream; steering mới đến sẽ gọi nó để ngắt ngang phản hồi. */
  wake?: () => void;
  requestContext?: RequestContext;
  tokenOptimization?: TokenOptimizationAudit;
  promptPrefix?: () => ForkedPromptPrefix;
  promptPrefixSnapshot?: () => PromptPrefixSnapshot;
  /** Gộp mức dùng token/chi phí của subagent vào biên nhận của turn đang chạy (Wave 2 S5). */
  addUsage?: (usage: Usage) => void;
  /** Snapshot các message đã commit + trong turn đến vòng hiện tại cho `fork_context` (Wave 2 S5). */
  inTurnMessages?: () => Message[];
  /** Hạn mức của turn này và phần nó (cùng subagent) đã dùng, phục vụ kế thừa ngân sách subagent (S5c). */
  limits?: () => TurnLimitsSnapshot;
}

export interface TurnLimitsSnapshot {
  maxOutputTokens?: number;
  maxEstimatedCostUSD?: number;
  budget: TurnBudget;
  /** Mức dùng model cha cộng mức dùng subagent đã gộp vào biên nhận. */
  usage: Usage | null;
  elapsedMs: number;
}

/** Trạng thái hội thoại chia sẻ với turn đang chạy, được cập nhật khi journal tiến triển. */
export interface ConversationState {
  messages: Message[];
  /**
   * Hàng đợi input thuộc session (Codex giữ lại input chờ khi tác vụ xong): steering mà turn đã kết thúc
   * từng nhận nhưng chưa gửi. Nó được lưu bền vững trong journal và mở đầu turn kế.
   */
  pendingInput: PendingInput[];
  task?: ActiveTaskCheckpoint;
  snapshot?: ContextSnapshot;
}

/** Những gì một turn cần từ hội thoại của nó. */
export interface TurnHost {
  id: string;
  selection: Selection;
  model: ModelPort;
  store: ConversationStore;
  tools?: ToolPort;
  requestToolDescriptors(): ToolDescriptor[];
  projectContext?: ProjectContextPort;
  options: ConversationOptions;
  /** Được gọi khi provider từ chối chính phần định nghĩa tool (ADR 0017). */
  onToolsRejected?: () => void;
  state: ConversationState;
  cacheTracker: CacheTelemetry;
  readVisibility: ReadVisibility;
  sessionProjections?: SessionProjections;
  /** Turn đã lưu bền vững và có thể tiếp nhận steering. */
  activate(turn: ActiveTurn): void;
  /** Turn đã kết thúc và không còn giữ quyền sở hữu hội thoại. */
  release(turn: ActiveTurn): void;
  /** Đồng bộ lại metadata tối ưu token đã cache sau khi nạp lại lịch sử turn bền vững. */
  refreshTokenAudit?(turn: ActiveTurn): void;
  /** Lưu snapshot prefix của request model hợp lệ gần nhất phục vụ `/btw` dùng lại KV-cache. */
  recordPromptPrefix?(snapshot: PromptPrefixSnapshot): void;
  /** Trả về nguồn SessionStart một lần mỗi hội thoại để các hook SessionStart chỉ chạy ở turn đầu. */
  claimSessionStartHooks?(): HookSessionStartSource | undefined;
}

/** Cấu hình theo từng request của một lời gọi `send`. */
export interface TurnRequest {
  /** Mục hộp thư đến bền vững cuối turn đã được xác nhận tiếp nhận từ người dùng. */
  queuedInputId?: string;
  signal?: AbortSignal;
  /** Bỏ trống: không gửi trần output (Codex); áp dụng giới hạn mặc định của model. */
  maxOutputTokens?: number;
  maxEstimatedCostUSD?: number;
  reasoningEffort?: string;
  fastMode?: boolean;
}

/** Các trường payload chung truyền vào mọi hook vòng đời phạm vi turn. */
export interface HookBasePayload {
  sessionId: string;
  turnId?: string;
  providerId?: string;
  cwd?: string;
  model: string;
  agentId?: string;
  agentType?: string;
}

/** Mọi thứ một request model cần, được dựng mới trước mỗi lần gọi. */
export interface PreparedRequest {
  presentedReads?: readonly string[];
  readInvocation?: (callId: string) => ReadInvocation;
  archiveOutputIds: readonly string[];
  cacheKey: string;
  history: Message[];
  /** Các tool cung cấp trong request này (rỗng khi ngân sách hoặc cửa sổ ngữ cảnh dừng dùng tool). */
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

/** Kết quả đầu ra từ một phản hồi model. */
export interface SampleResult {
  text: string;
  reasoned: boolean;
  /** Phần reasoning đã stream, giữ lại để gửi trả cho provider yêu cầu trường này (ADR 0048). */
  reasoningText: string;
  providerReplay?: ProviderReplay;
  /** Bằng true khi phản hồi dừng bình thường chỉ chứa bình luận tạm, không có tool call hay câu trả lời cuối. */
  commentaryOnly?: boolean;
  usage?: Usage;
  terminal?: Extract<ModelEvent, {type: 'completed'}>;
  cachePrefix?: CacheRequestPrefix;
  requestedAt?: number;
  previousSampleAt?: number;
  calls: ToolCall[];
  /** Codex InstantInterrupt: steering đã duyệt ngắt phản hồi này; các mục chưa hoàn tất bị vô hiệu. */
  preempted: boolean;
  streamError?: unknown;
  /** Caller ngừng lặp trong khi phản hồi này đang được đọc. */
  closedByConsumer?: boolean;
}

export type TurnToolHeader = Pick<PreparedRequest, 'tools' | 'instructions' | 'additionalInstructions'>;

export interface RuntimeNoticeEntry {
  afterStep: number;
  message: Message;
  artifact: boolean;
  /** Chỉ gắn cho khung ngữ cảnh neo lịch sử (`integrity`, `prune_recall`, `lesson`) cần giữ xuyên turn. */
  persist?: PersistentNoticeMeta;
}

export type StagnationAction = 'none' | 'notice' | 'stalled';

/** Các thành phần cộng tác runtime dùng chung truyền cho các sub-module nội bộ của turn. */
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
