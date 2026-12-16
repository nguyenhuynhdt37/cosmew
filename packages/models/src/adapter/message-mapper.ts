import type {ModelMessage} from 'ai';
import {FutrynError, providerReplaySchema, type Message, type Provider, type ProviderReplay} from '@cosmew/contracts';
import {isAnthropicWire, replayNamespaceFor} from '../wire/prompt-cache';

export interface MediaOptions {
  /** Trạng thái tiếp nối riêng tư chỉ được phát lại cho đúng endpoint/model nguồn đã tạo ra nó. */
  replayBinding?: Pick<ProviderReplay, 'providerId' | 'accountId' | 'protocol' | 'modelId' | 'endpointHash'>;
  /** Gửi lại phần suy luận của trợ lý dưới trường `reasoning_content` (DeepSeek, ADR 0048). */
  replayReasoning?: boolean;
  /** Giao thức truyền tải của provider; quyết định nơi đặt media của tool (ADR 0041). */
  protocol?: Provider['protocol'];
  /** Ghi đè việc tin nhắn người dùng fallback có được đính kèm PDF hay không (Chat Completions không hỗ trợ). */
  supportsPdf?: boolean;
  /** Khả năng thị giác của model; `unsupported` không bao giờ nhận media. */
  vision?: 'supported' | 'unsupported' | 'unknown';
}

type UserPart = Exclude<Extract<ModelMessage, {role: 'user'}>['content'], string>[number];
type AssistantPart = Exclude<Extract<ModelMessage, {role: 'assistant'}>['content'], string>[number];

const mediaNote = (count: number) =>
  `[${count} attachment(s) from this result were not sent: the current model cannot view images or PDFs.]`;

/**
 * Chuyển tin nhắn Cosmew → tin nhắn AI SDK, gồm cả tool call của trợ lý và kết quả tool. Media từ tool
 * (ADR 0041): Anthropic mang ảnh và PDF ngay trong kết quả tool; các giao thức khác không hỗ trợ nên
 * media được nối sau chuỗi kết quả tool dưới dạng một tin nhắn người dùng (OpenAI chat: chỉ ảnh). Model
 * không hỗ trợ thị giác sẽ nhận ghi chú thay cho media.
 */
export function toModelMessages(messages: Message[], media: MediaOptions = {}): ModelMessage[] {
  const out: ModelMessage[] = [];
  let pending: UserPart[] = [];
  const flush = () => {
    if (!pending.length) return;
    out.push({
      role: 'user',
      content: [{type: 'text', text: 'Attachments returned by the tool results above:'}, ...pending],
    });
    pending = [];
  };
  for (const m of messages) {
    if (m.role !== 'tool') flush();
    if (m.role === 'tool') {
      const attachments = m.attachments ?? [];
      const blocked = attachments.length > 0 && media.vision === 'unsupported';
      if (attachments.length && !blocked && isAnthropicWire(media.protocol)) {
        out.push({
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: m.toolCallId!,
              toolName: m.toolName!,
              output: {
                type: 'content',
                value: [
                  {type: 'text', text: m.content},
                  ...attachments.map(a => ({
                    type: 'file' as const,
                    data: {type: 'data' as const, data: a.data},
                    mediaType: a.mime,
                    filename: a.name,
                  })),
                ],
              },
            },
          ],
        });
        continue;
      }
      let text = m.content;
      if (blocked) text += '\n' + mediaNote(attachments.length);
      else if (attachments.length) {
        const allowPdf = media.supportsPdf ?? media.protocol !== 'chat';
        const sendable = attachments.filter(a => a.mime !== 'application/pdf' || allowPdf);
        if (sendable.length < attachments.length)
          text += `\n[${attachments.length - sendable.length} PDF attachment(s) not sent: this provider protocol cannot carry PDFs.]`;
        for (const a of sendable) pending.push({type: 'file', data: a.data, mediaType: a.mime, filename: a.name});
      }
      out.push({
        role: 'tool',
        content: [
          {type: 'tool-result', toolCallId: m.toolCallId!, toolName: m.toolName!, output: {type: 'text', value: text}},
        ],
      });
      continue;
    }
    if (m.role === 'user' && m.attachments?.length) {
      out.push({
        role: 'user',
        content:
          media.vision === 'unsupported'
            ? m.content + '\n' + mediaNote(m.attachments.length)
            : [
                {type: 'text', text: m.content},
                ...m.attachments.map(a => ({type: 'file' as const, data: a.data, mediaType: a.mime, filename: a.name})),
              ],
      });
      continue;
    }
    if (m.role === 'assistant' && m.providerReplay && media.replayBinding) {
      const replay = providerReplaySchema.parse(m.providerReplay);
      const bound = media.replayBinding;
      if (
        (replay.protocol !== 'chat' || media.replayReasoning) &&
        replay.providerId === bound.providerId &&
        replay.accountId === bound.accountId &&
        replay.protocol === bound.protocol &&
        replay.modelId === bound.modelId &&
        replay.endpointHash === bound.endpointHash
      ) {
        const namespace = replayNamespaceFor(replay.protocol);
        const parts: AssistantPart[] = [];
        for (const part of replay.parts) {
          if (part.type === 'text' && part.text === '' && part.metadata?.type !== 'compaction') continue;
          const providerOptions = part.metadata ? {[namespace]: part.metadata} : undefined;
          if (part.type === 'tool-call') {
            const call = m.toolCalls?.find(c => c.id === part.callId);
            if (!call) throw new FutrynError('INVALID_INPUT');
            parts.push({
              type: 'tool-call',
              toolCallId: call.id,
              toolName: call.name,
              input: call.input,
              providerOptions,
            });
            continue;
          }
          parts.push({type: part.type, text: part.text, providerOptions});
        }
        if (parts.length > 0) {
          out.push({role: 'assistant', content: parts});
          continue;
        }
      }
    }
    if (m.role === 'assistant' && m.toolCalls) {
      out.push({
        role: 'assistant',
        content: [
          // Phong bì Chat ràng buộc cùng Chat provider không thể vượt qua ranh giới đổi model/tài khoản (ADR 0082),
          // trong khi lịch sử từ provider/giao thức khác vẫn giữ `reasoning` cho DeepSeek Reasoner.
          ...(media.replayReasoning &&
          m.reasoning &&
          (!m.providerReplay ||
            m.providerReplay.protocol !== 'chat' ||
            (media.replayBinding !== undefined && m.providerReplay.providerId !== media.replayBinding.providerId))
            ? [{type: 'reasoning' as const, text: m.reasoning}]
            : []),
          ...(m.content ? [{type: 'text' as const, text: m.content}] : []),
          ...m.toolCalls.map(c => ({type: 'tool-call' as const, toolCallId: c.id, toolName: c.name, input: c.input})),
        ],
      });
      continue;
    }
    out.push({role: m.role, content: m.content} as ModelMessage);
  }
  flush();
  return out;
}

/** Khóa cache ổn định, không thể đảo ngược cho từng hội thoại (`prompt_cache_key`). */
export function promptCacheKey(conversationId: string): string {
  return (
    'futryn-' +
    new Bun.CryptoHasher('sha256')
      .update('futryn-prompt-cache:' + conversationId)
      .digest('hex')
      .slice(0, 32)
  );
}
