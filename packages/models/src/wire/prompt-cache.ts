import type {ModelMessage, SystemModelMessage, ToolSet} from 'ai';
import {
  estimateAssistantInput,
  estimateMediaTokens,
  estimateUtf8Tokens,
  type ModelInfo,
  type ModelRequest,
  type PromptReplayProfile,
  type Provider,
} from '@cosmew/contracts';

export const isAnthropicWire = (protocol: Provider['protocol'] | undefined) =>
  protocol === 'anthropic' || protocol === 'vertex-anthropic';

export const isGeminiWire = (protocol: Provider['protocol'] | undefined) =>
  protocol === 'gemini' || protocol === 'vertex';

export const isAzureResponses = (provider: Provider) =>
  provider.protocol === 'azure' && provider.azure?.apiMode === 'responses';

export const isResponsesWire = (provider: Provider) => provider.protocol === 'responses' || isAzureResponses(provider);

export const isChatWire = (provider: Provider) =>
  provider.protocol === 'chat' || (provider.protocol === 'azure' && !isAzureResponses(provider));

export function replayNamespaceFor(protocol: Provider['protocol']): 'openai' | 'google' | 'anthropic' | 'bedrock' {
  if (protocol === 'responses' || protocol === 'azure') return 'openai';
  if (isGeminiWire(protocol)) return 'google';
  if (protocol === 'bedrock') return 'bedrock';
  return 'anthropic';
}

const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;
const ANTHROPIC_EPHEMERAL_CACHE = {type: 'ephemeral' as const};
const BEDROCK_DEFAULT_CACHE_POINT = {type: 'default' as const};
export const ANTHROPIC_READ_RATE = 0.1;
export const ANTHROPIC_WRITE_RATE = {'5m': 1.25, '1h': 2};
export const ANTHROPIC_TTL_MS = {'5m': 300_000, '1h': 3_600_000};
const OPENAI_WRITE_RATE = 1;
// Mức giá thận trọng cho các họ GPT không có biểu giá cached-input theo từng model.
const OPENAI_READ_RATE = 0.1;
export type AnthropicCacheTtl = keyof typeof ANTHROPIC_TTL_MS;

type MessageProviderOptions = ModelMessage['providerOptions'];

function isCacheableAnthropicMessage(message: ModelMessage): boolean {
  if (message.role === 'system') return typeof message.content === 'string' && message.content.trim().length > 0;
  if (message.role === 'user') {
    if (typeof message.content === 'string') return message.content.trim().length > 0;
    return message.content.some(
      part => (part.type === 'text' && part.text.trim().length > 0) || part.type === 'file' || part.type === 'image',
    );
  }
  if (message.role === 'tool') {
    return Array.isArray(message.content) && message.content.some(part => part.type === 'tool-result');
  }
  if (message.role === 'assistant') {
    if (typeof message.content === 'string') return message.content.trim().length > 0;
    if (!Array.isArray(message.content) || message.content.length === 0) return false;
    // Anthropic áp dụng cache_control cấp tin nhắn lên phần nội dung cuối cùng, không thể là thinking/reasoning.
    const last = message.content[message.content.length - 1]!;
    if (last.type === 'reasoning' || last.type === 'reasoning-file') return false;
    if (last.type === 'text') return last.text.trim().length > 0;
    return true;
  }
  return false;
}

function anthropicToolRoundAnchor(messages: readonly ModelMessage[]): number {
  const round = messages.findLastIndex(
    message =>
      message.role === 'assistant' &&
      Array.isArray(message.content) &&
      message.content.some(part => part.type === 'tool-call'),
  );
  if (round <= 0) return -1;
  let blocks = 0;
  for (let index = round; index < messages.length; index++) {
    const content = messages[index]!.content;
    blocks += typeof content === 'string' ? 1 : content.length;
  }
  // Đặt mốc neo trước vòng tool cuối khi nó trải qua nhiều tin nhắn (tránh tạo breakpoint
  // bỏ đi trên một tool-result trung gian) hoặc chạm giới hạn nhìn ngược 20 khối của Anthropic.
  if (blocks < 20 && messages.length - round < 2) return -1;
  for (let index = round - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== 'system' && isCacheableAnthropicMessage(message)) return index;
  }
  return -1;
}

function mergeCacheMarker(
  existing: MessageProviderOptions,
  providerKey: 'anthropic' | 'bedrock',
  marker: Record<string, unknown>,
): NonNullable<MessageProviderOptions> {
  const current = existing?.[providerKey];
  return {
    ...existing,
    [providerKey]: {
      ...(current && typeof current === 'object' ? current : {}),
      ...marker,
    },
  } as NonNullable<MessageProviderOptions>;
}

function applyPromptCacheBreakpoints(
  instructions: string | undefined,
  messages: ModelMessage[],
  tools: ToolSet,
  toolNames: readonly string[],
  providerKey: 'anthropic' | 'bedrock',
  marker: Record<string, unknown>,
  useToolRoundAnchor: boolean,
): {messages: ModelMessage[]; tools: ToolSet; system?: SystemModelMessage} {
  let used = 0;
  const nextTools: ToolSet = {...tools};
  const lastToolName = toolNames[toolNames.length - 1];
  if (lastToolName && nextTools[lastToolName] && used < ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    const lastTool = nextTools[lastToolName]!;
    nextTools[lastToolName] = {
      ...lastTool,
      providerOptions: mergeCacheMarker(lastTool.providerOptions, providerKey, marker),
    };
    used++;
  }
  const hasSystem = typeof instructions === 'string' && instructions.trim().length > 0;
  let system: SystemModelMessage | undefined;
  if (hasSystem && used < ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    system = {
      role: 'system',
      content: instructions,
      providerOptions: {[providerKey]: marker} as NonNullable<MessageProviderOptions>,
    };
    used++;
  }
  const nextMessages: ModelMessage[] = [...messages];
  const remaining = Math.min(2, ANTHROPIC_MAX_CACHE_BREAKPOINTS - used);
  const anchor = useToolRoundAnchor ? anthropicToolRoundAnchor(messages) : -1;
  const candidates: number[] = [];
  for (let index = nextMessages.length - 1; index >= 0 && candidates.length < remaining; index--) {
    const candidate = nextMessages[index]!;
    if (candidate.role !== 'system' && isCacheableAnthropicMessage(candidate)) candidates.push(index);
  }
  // Một lô tool lớn có thể vượt giới hạn nhìn ngược của Anthropic. Giữ một checkpoint tường minh trước nó,
  // ở đuôi yêu cầu trước, bên cạnh việc cache phần đuôi hiện tại.
  if (anchor >= 0 && candidates.length === 2 && anchor < candidates[0]!) candidates[1] = anchor;
  for (const index of candidates) {
    const candidate = nextMessages[index]!;
    nextMessages[index] = {
      ...candidate,
      providerOptions: mergeCacheMarker(candidate.providerOptions, providerKey, marker),
    };
  }
  return {
    messages: nextMessages,
    tools: nextTools,
    ...(system ? {system} : {}),
  };
}

export function stripProviderReplay(request: ModelRequest): ModelRequest {
  return {
    ...request,
    messages: request.messages.map(m => {
      if (!m.providerReplay) return m;
      const {providerReplay: _providerReplay, ...rest} = m;
      return rest;
    }),
  };
}

/**
 * Ước lượng thận trọng số input token của yêu cầu (~3 byte UTF-8 mỗi token). Tệp media đính kèm
 * được tính theo hạn mức media thay vì độ dài base64 để ảnh/PDF lớn không làm nổ trần chi phí.
 */
export function estimateRequestInputTokens(request: ModelRequest, replay?: PromptReplayProfile): number {
  let mediaTokens = 0;
  let opaqueBytes = 0;
  const sanitizedMessages = request.messages.map(message => {
    const {providerReplay: _pr, reasoning: _r, ...rest} = message;
    if (!message.attachments?.length)
      return replay
        ? estimateAssistantInput(message, replay, bytes => {
            opaqueBytes += bytes;
          })
        : rest;
    for (const attachment of message.attachments) {
      mediaTokens += estimateMediaTokens(attachment.mime, attachment.data);
    }
    return {
      ...rest,
      attachments: message.attachments.map(({mime, name}) => ({mime, name})),
    };
  });
  const utf8Bytes =
    Buffer.byteLength(JSON.stringify(sanitizedMessages) ?? '') +
    Buffer.byteLength(JSON.stringify(request.tools ?? []) ?? '') +
    Buffer.byteLength(request.instructions ?? '') +
    opaqueBytes;
  return estimateUtf8Tokens(utf8Bytes) + mediaTokens + request.messages.length * 4 + 256;
}

/**
 * Áp dụng tối đa 4 điểm ngắt cache tạm của Anthropic (ADR 0120): định nghĩa tool cuối cùng,
 * tin nhắn system prompt và tối đa 2 tin nhắn hội thoại gần đây có thể cache.
 */
export function applyAnthropicCacheControl(
  instructions: string | undefined,
  messages: ModelMessage[],
  tools: ToolSet,
  toolNames: readonly string[],
  policy?: {ttl: AnthropicCacheTtl},
): {messages: ModelMessage[]; tools: ToolSet; system?: SystemModelMessage} {
  const cacheControl =
    policy?.ttl === '1h' ? {...ANTHROPIC_EPHEMERAL_CACHE, ttl: policy.ttl} : ANTHROPIC_EPHEMERAL_CACHE;
  return applyPromptCacheBreakpoints(
    instructions,
    messages,
    tools,
    toolNames,
    'anthropic',
    {cacheControl},
    Boolean(policy),
  );
}

/**
 * Áp dụng tối đa 4 checkpoint prompt-caching của AWS Bedrock Converse (ADR 0122):
 * định nghĩa tool cuối cùng, tin nhắn system prompt và tối đa 2 tin nhắn hội thoại gần đây có thể cache.
 */
export function applyBedrockCachePoints(
  instructions: string | undefined,
  messages: ModelMessage[],
  tools: ToolSet,
  toolNames: readonly string[],
): {messages: ModelMessage[]; tools: ToolSet; system?: SystemModelMessage} {
  return applyPromptCacheBreakpoints(
    instructions,
    messages,
    tools,
    toolNames,
    'bedrock',
    {cachePoint: BEDROCK_DEFAULT_CACHE_POINT},
    true,
  );
}

export function resolveCacheEconomics(
  provider: Provider,
  info: ModelInfo | undefined,
  useAnthropicCache: boolean,
  ttl: AnthropicCacheTtl,
  directOpenAI: boolean,
) {
  if (useAnthropicCache) {
    return {readRate: ANTHROPIC_READ_RATE, writeRate: ANTHROPIC_WRITE_RATE[ttl], ttlMs: ANTHROPIC_TTL_MS[ttl]};
  }
  const prices = info?.pricing;
  if (directOpenAI) {
    const rate =
      prices && prices.inputPerMillion > 0 && prices.cacheReadPerMillion !== undefined
        ? prices.cacheReadPerMillion / prices.inputPerMillion
        : OPENAI_READ_RATE;
    if (rate >= 0 && rate < OPENAI_WRITE_RATE) return {readRate: rate, writeRate: OPENAI_WRITE_RATE};
    return undefined;
  }
  if (prices && prices.inputPerMillion > 0 && prices.cacheReadPerMillion !== undefined) {
    const readRate = prices.cacheReadPerMillion / prices.inputPerMillion;
    const writeRate =
      prices.cacheWritePerMillion !== undefined ? prices.cacheWritePerMillion / prices.inputPerMillion : 1;
    if (readRate >= 0 && readRate < writeRate) return {readRate, writeRate, ttlMs: 5 * 60_000};
  }
  if (provider.protocol === 'gemini' || provider.protocol === 'vertex') {
    return {readRate: 0.25, writeRate: 1, ttlMs: 5 * 60_000};
  }
  if (provider.id === 'deepseek') {
    return {readRate: 0.1, writeRate: 1, ttlMs: 5 * 60_000};
  }
  return undefined;
}
