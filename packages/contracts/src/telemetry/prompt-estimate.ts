import type {Selection} from '../core/primitives';
import type {Message, ModelEvent, ProviderReplay} from '../models/messages';

/** Ước lượng thận trọng dùng chung cho văn bản UTF-8 và JSON. Mức dùng từ provider vẫn là chuẩn cuối. */
const UTF8_BYTES_PER_TOKEN = 3;
export const estimateUtf8Tokens = (bytes: number): number => Math.ceil(bytes / UTF8_BYTES_PER_TOKEN);
export const estimateTextTokens = (text: string): number => estimateUtf8Tokens(Buffer.byteLength(text, 'utf8'));

export function estimateMediaTokens(mime: string, base64: string): number {
  const decodedBytes = Math.floor((base64.length * 3) / 4);
  return mime === 'application/pdf' ? Math.max(1600, Math.ceil(decodedBytes / 30)) : 1600;
}

type ReplayBinding = Omit<ProviderReplay, 'version' | 'parts'>;
const MAX_OPAQUE_REPLAY_TOKENS = 512;
export interface PromptReplayProfile extends Selection {
  binding?: ReplayBinding;
  replayReasoning: boolean;
}

export interface PromptCacheEconomics {
  readRate: number;
  writeRate: number;
  /** Chỉ đặt cho cache đã biết thời gian nhàn rỗi tối đa. */
  ttlMs?: number;
}

/** Metadata nội bộ trên sự kiện hoàn tất hiện có. Khóa kiểu Symbol không lọt ra JSONL và IPC. */
export const SAMPLED_PROMPT = Symbol('sampled prompt');
export type SampledPromptEvent = Extract<ModelEvent, {type: 'completed'}> & {
  [SAMPLED_PROMPT]?: {
    replay: PromptReplayProfile;
    cache?: PromptCacheEconomics;
    keyRouting?: true;
    commentaryOnly?: true;
  };
};

/**
 * Kiểm tra replay của Responses API có chỉ chứa văn bản `commentary` (không có `final_answer` hay
 * văn bản trả lời không phân pha) hay không.
 */
export function isCommentaryOnlyReplay(replay?: ProviderReplay): boolean {
  if (!replay || replay.protocol !== 'responses' || !Array.isArray(replay.parts) || replay.parts.length === 0) {
    return false;
  }
  let hasCommentary = false;
  for (const part of replay.parts) {
    if (part.type !== 'text') continue;
    const phase = typeof part.metadata?.phase === 'string' ? part.metadata.phase : undefined;
    if (phase === 'final_answer') return false;
    if (phase === undefined && part.text.trim().length > 0) return false;
    if (phase === 'commentary' && part.text.trim().length > 0) hasCommentary = true;
  }
  return hasCommentary;
}

/** Chỉ trích chiếu các trường của assistant có thể đi vào wire input, không lặp văn bản replay. */
export function estimateAssistantInput(
  message: Message,
  profile: PromptReplayProfile,
  addOpaqueBytes: (bytes: number) => void,
): unknown {
  if (message.role !== 'assistant') return message;
  const {providerReplay, reasoning, ...base} = message;
  const binding = profile.binding;
  if (
    providerReplay &&
    providerReplay.accountId === profile.accountId &&
    providerReplay.modelId === profile.modelId &&
    (!binding ||
      (providerReplay.providerId === binding.providerId &&
        providerReplay.endpointHash === binding.endpointHash &&
        providerReplay.protocol === binding.protocol &&
        (binding.protocol !== 'chat' || profile.replayReasoning)))
  ) {
    const {content: _content, ...envelope} = base;
    // Bản mã và chữ ký là metadata truyền tải. Độ dài đã mã hóa của chúng không phải đầu vào
    // tokenizer. Cấp một khoản dự phòng giới hạn trong khi vẫn giữ đủ phần văn bản rõ và tham số tool.
    let metadataBytes = 0;
    const parts = providerReplay.parts.map(({metadata, ...part}) => {
      if (metadata)
        for (const field of Object.values(metadata))
          if (typeof field === 'string') metadataBytes += Buffer.byteLength(field);
      return part;
    });
    addOpaqueBytes(Math.min(MAX_OPAQUE_REPLAY_TOKENS * UTF8_BYTES_PER_TOKEN, metadataBytes));
    const contentFallback = parts.some(part => part.type === 'text') ? '' : message.content;
    return {...envelope, parts, ...(contentFallback ? {content: contentFallback} : {})};
  }
  return profile.replayReasoning && !providerReplay && reasoning && message.toolCalls ? {...base, reasoning} : base;
}
