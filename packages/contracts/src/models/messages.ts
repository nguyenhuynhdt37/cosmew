import {z} from 'zod';
import type {LessonLearnedEvent} from '../agent/lessons';
import type {SubagentEvent} from '../agent/subagent-events';
import {
  attachmentSchema,
  idSchema,
  MAX_ATTACHMENT_BYTES,
  modelIdSchema,
  toolCallSchema,
  type ToolCall,
} from '../core/primitives';
import type {HookRanEvent} from '../hooks/types';
import type {ContextMeasurement} from '../telemetry/context-budget';
import type {Usage} from '../telemetry/usage';
import type {ToolResult} from '../tools/tools';
import {protocolSchema} from './provider';

/** Trạng thái tiếp nối nội bộ của provider (ADR 0082). Không bao giờ hiển thị, ghi log hay coi là chỉ dẫn. */
const replayMetadataSchema = z.strictObject({
  itemId: z.string().max(512).optional(),
  reasoningEncryptedContent: z.string().max(524288).optional(),
  phase: z.enum(['commentary', 'final_answer']).optional(),
  thoughtSignature: z.string().max(524288).optional(),
  signature: z.string().max(524288).optional(),
  redactedData: z.string().max(524288).optional(),
  type: z.literal('compaction').optional(),
});
export const providerReplaySchema = z
  .strictObject({
    version: z.literal(1),
    providerId: idSchema,
    accountId: z.string().uuid(),
    protocol: protocolSchema,
    modelId: modelIdSchema,
    endpointHash: z.string().regex(/^[a-f0-9]{64}$/),
    parts: z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({
            type: z.literal('reasoning'),
            text: z.string().max(524288),
            metadata: replayMetadataSchema.optional(),
          }),
          z.strictObject({
            type: z.literal('text'),
            text: z.string().max(524288),
            metadata: replayMetadataSchema.optional(),
          }),
          z.strictObject({
            type: z.literal('tool-call'),
            callId: z.string().min(1).max(200),
            metadata: replayMetadataSchema.optional(),
          }),
        ]),
      )
      .min(1)
      .max(2048),
  })
  .superRefine((replay, ctx) => {
    const allowed =
      replay.protocol === 'responses' || replay.protocol === 'azure'
        ? ['itemId', 'reasoningEncryptedContent', 'phase']
        : replay.protocol === 'gemini' || replay.protocol === 'vertex'
          ? ['thoughtSignature']
          : replay.protocol === 'anthropic' || replay.protocol === 'vertex-anthropic' || replay.protocol === 'bedrock'
            ? ['signature', 'redactedData', 'type']
            : [];
    if (replay.parts.some(part => part.metadata && Object.keys(part.metadata).some(key => !allowed.includes(key))))
      ctx.addIssue({code: 'custom', message: 'invalid continuation metadata'});
    // Giới hạn dung lượng lưu trữ đã mã hóa theo byte, gồm cả chuỗi multibyte và JSON đã escape.
    if (new TextEncoder().encode(JSON.stringify(replay)).byteLength > 1048576)
      ctx.addIssue({code: 'custom', message: 'continuation state exceeds limit'});
  });
export type ProviderReplay = z.infer<typeof providerReplaySchema>;

/**
 * Tin nhắn hội thoại. `assistant` có thể mang `toolCalls` (khi đó `content` có thể rỗng);
 * `tool` mang một kết quả tool cho `toolCallId`. Tin nhắn văn bản user/assistant thuần được
 * giữ nguyên để các session lưu từ trước khi hỗ trợ tool vẫn parse được.
 */
export const messageSchema = z
  .strictObject({
    role: z.enum(['user', 'assistant', 'tool']),
    // Không giới hạn trần kích thước (Codex): cửa sổ ngữ cảnh sẽ tự giới hạn lịch sử.
    content: z.string(),
    toolCalls: z.array(toolCallSchema).min(1).optional(),
    toolCallId: z.string().min(1).max(200).optional(),
    toolName: idSchema.optional(),
    /** Tin nhắn assistant kèm tool call: phần suy luận của model, chỉ gửi lại cho provider yêu cầu (ADR 0048). */
    reasoning: z.string().optional(),
    providerReplay: providerReplaySchema.optional(),
    /** Media từ người dùng hoặc tool (ADR 0041/0072/0193). Dữ liệu byte đính kèm của user là tạm thời, không ghi journal. */
    attachments: z.array(attachmentSchema).max(8).optional(),
  })
  .superRefine((m, ctx) => {
    const issue = (message: string) => ctx.addIssue({code: 'custom', message});
    if (m.attachments && m.role === 'assistant') issue('only user or tool messages carry attachments');
    if (m.role === 'user' && m.attachments) {
      for (const attachment of m.attachments) {
        if (attachment.mime !== 'application/pdf') continue;
        const padding = attachment.data.endsWith('==') ? 2 : attachment.data.endsWith('=') ? 1 : 0;
        const decodedBytes = (attachment.data.length * 3) / 4 - padding;
        if (attachment.data.length === 0 || attachment.data.length % 4 !== 0 || decodedBytes > MAX_ATTACHMENT_BYTES) {
          issue('user PDF attachments must carry valid bounded base64 data');
          break;
        }
      }
    }
    if (m.providerReplay && m.role !== 'assistant') issue('only assistant messages carry provider replay');
    if (m.providerReplay) {
      const ids = m.providerReplay.parts.filter(p => p.type === 'tool-call').map(p => p.callId);
      if (ids.length !== (m.toolCalls?.length ?? 0) || ids.some((id, i) => id !== m.toolCalls?.[i]?.id))
        issue('continuation tool order must match assistant calls');
    }
    if (m.reasoning !== undefined && m.role !== 'assistant') issue('only assistant messages carry reasoning');
    if (m.role === 'tool') {
      if (!m.toolCallId || !m.toolName || m.toolCalls) issue('tool message needs toolCallId and toolName only');
    } else {
      if (m.toolCallId || m.toolName) issue('only tool messages carry toolCallId/toolName');
      if (m.role === 'user' && (m.toolCalls || !m.content)) issue('user message needs text and no tool calls');
      if (m.role === 'assistant' && !m.content && !m.toolCalls && !m.providerReplay)
        issue('assistant message needs text or tool calls');
    }
  });
export type Message = z.infer<typeof messageSchema>;

export const requestSchema = z.strictObject({
  requestId: z.string().uuid(),
  modelId: modelIdSchema,
  // Không giới hạn số lượng tin nhắn (ADR 0030): cửa sổ ngữ cảnh do vòng lặp agent kiểm tra sẽ giới hạn lịch sử.
  messages: z.array(messageSchema).min(1).max(100000),
  /** Bỏ trống: không gửi giới hạn trần (Codex); provider tự dùng giới hạn đầu ra của model. */
  maxOutputTokens: z.number().int().min(1).optional(),
  temperature: z.number().min(0).max(2).optional(),
  stopSequences: z.array(z.string().max(256)).max(16).optional(),
  reasoningEffort: z.string().min(1).max(40).optional(),
  fastMode: z.boolean().optional(),
  maxEstimatedCostUSD: z.number().positive().max(1000).optional(),
  /** Chuyển tiếp các lời gọi hợp lệ tới tool đã đăng ký nhưng bị ẩn khỏi `tools` do policy/tải lười sang dispatcher. */
  reportHiddenTools: z.array(idSchema).max(500).optional(),
  // Danh mục MCP có thể cung cấp nhiều tool hơn số lượng model gọi trong một phản hồi.
  tools: z
    .array(
      z.strictObject({
        name: idSchema,
        description: z.string().max(2000),
        inputSchema: z.record(z.string(), z.unknown()),
      }),
    )
    .default([]),
  toolChoice: z.enum(['auto', 'none']).optional(),
  /**
   * Chỉ dẫn từ host (ADR 0020) kèm metadata skill không tin cậy được gắn nhãn rõ (ADR 0056). Adapter đưa vào
   * kênh system/developer của provider; không lưu cùng lịch sử hội thoại.
   */
  instructions: z.string().min(1).max(32768).optional(),
  /**
   * Định danh hội thoại mờ phục vụ prompt caching của provider. Adapter băm giá trị này trước khi
   * rời tiến trình; không phải bí mật và không chứa văn bản người dùng.
   */
  cacheKey: z.string().min(1).max(200).optional(),
});
export type ModelRequest = z.infer<typeof requestSchema>;

/** Kết quả một lần compaction lên ngữ cảnh model thấy được. Lịch sử bền vững không bao giờ bị sửa. */
export interface ContextCompaction {
  trigger: 'auto' | 'manual';
  /** `model`: bản tóm tắt bàn giao do model hiện tại viết; `excerpt`: fallback tất định. */
  strategy: 'model' | 'excerpt';
  /** Số token ước lượng model thấy trước và sau (ước tính thận trọng, không phải số đo từ provider). */
  tokensBefore: number;
  tokensAfter: number;
  /** True khi tóm tắt bằng model thất bại và phải dùng excerpt checkpoint thay thế. */
  fallback?: boolean;
}

export type ModelEvent =
  | {type: 'started'; requestId: string}
  | {type: 'textDelta'; text: string; source?: 'lesson-verification'}
  | {type: 'reasoningDelta'; text: string}
  /** Trạng thái nội bộ từ adapter gửi core; xử lý nội bộ, không chuyển tiếp thành sự kiện agent/UI. */
  | {type: 'providerReplay'; replay: ProviderReplay}
  | {type: 'usage'; usage: Usage}
  | {type: 'context'; context: ContextMeasurement}
  | {type: 'toolCallComplete'; call: ToolCall}
  | {type: 'toolOutputDelta'; callId: string; name: string; stream: 'stdout' | 'stderr'; text: string}
  | {type: 'toolResult'; result: ToolResult}
  /** Đầu vào điều hướng được chấp nhận trong turn đã được đưa vào lịch sử model thấy trước request kế tiếp. */
  | {type: 'steered'; steerId: string; content: string}
  /**
   * `endTurn: false` là tín hiệu từ provider báo turn chưa kết thúc (Codex `Completed { end_turn }`;
   * Anthropic `pause_turn`). Vắng mặt nghĩa là provider không phát tín hiệu này.
   */
  | {type: 'completed'; finishReason: string; usage: Usage; endTurn?: boolean}
  /** Văn bản/suy luận đang streaming của phản hồi hiện tại bị hủy bỏ: đang thử lại hoặc bị điều hướng chen ngang. */
  | {type: 'responseDiscarded'; reason: 'retry' | 'preempted' | 'lesson'; attempt?: number; maxRetries?: number}
  /** Điều hướng đã nhận nhưng turn chưa kịp gửi (hết ngân sách, ngữ cảnh hoặc bị ngắt); sẽ mở turn kế tiếp. */
  | {type: 'inputDeferred'; steerIds: string[]; reason: string}
  /** Lịch sử cũ đã được thay bằng bản tóm tắt bàn giao (hoặc fallback bằng excerpt checkpoint). ADR 0054. */
  | ({type: 'context.compacted'} & ContextCompaction)
  /** Các sự kiện vòng đời và tiến độ của subagent (Wave 2 S5). */
  | SubagentEvent
  | HookRanEvent
  | LessonLearnedEvent;

/** Adapter API của provider: Cosmew gửi request và đọc phản hồi; Cosmew nắm vòng lặp và mọi tool. */
export interface ModelPort {
  stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent>;
  generate(
    request: ModelRequest,
    signal?: AbortSignal,
  ): Promise<{text: string; calls: ToolCall[]; usage: Usage; finishReason: string; providerReplay?: ProviderReplay}>;
}
