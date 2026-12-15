import type {ModelMessage} from 'ai';
import {FutrynError, providerReplaySchema, type Message, type Provider, type ProviderReplay} from '@cosmew/contracts';
import {isAnthropicWire, replayNamespaceFor} from '../wire/prompt-cache';

export interface MediaOptions {
  /** Private continuation state is replayed only to its exact originating endpoint/model. */
  replayBinding?: Pick<ProviderReplay, 'providerId' | 'accountId' | 'protocol' | 'modelId' | 'endpointHash'>;
  /** Send assistant reasoning back as `reasoning_content` (DeepSeek, ADR 0048). */
  replayReasoning?: boolean;
  /** Wire protocol of the provider; decides where tool media goes (ADR 0041). */
  protocol?: Provider['protocol'];
  /** Override whether fallback user messages may carry PDF attachments (Chat Completions cannot). */
  supportsPdf?: boolean;
  /** The model's vision capability; `unsupported` never receives media. */
  vision?: 'supported' | 'unsupported' | 'unknown';
}

type UserPart = Exclude<Extract<ModelMessage, {role: 'user'}>['content'], string>[number];
type AssistantPart = Exclude<Extract<ModelMessage, {role: 'assistant'}>['content'], string>[number];

const mediaNote = (count: number) =>
  `[${count} attachment(s) from this result were not sent: the current model cannot view images or PDFs.]`;

/**
 * Cosmew messages → AI SDK messages, including assistant tool calls and tool results. Tool media
 * (ADR 0041): Anthropic carries images and PDFs inside the tool result; other protocols cannot, so
 * the media follows the run of tool results as one user message (OpenAI chat: images only). A model
 * known to lack vision gets a note instead of the media.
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
          // Bound Chat envelopes from the same Chat provider cannot cross model/account switches (ADR 0082),
          // while histories from other providers/protocols preserve `reasoning` for DeepSeek Reasoner.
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

/** Stable, non-reversible per-conversation cache key (`prompt_cache_key`). */
export function promptCacheKey(conversationId: string): string {
  return (
    'futryn-' +
    new Bun.CryptoHasher('sha256')
      .update('futryn-prompt-cache:' + conversationId)
      .digest('hex')
      .slice(0, 32)
  );
}
