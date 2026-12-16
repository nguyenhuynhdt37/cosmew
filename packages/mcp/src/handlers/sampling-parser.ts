import {ErrorCode, McpError} from '@modelcontextprotocol/sdk/types.js';
import type {Attachment} from '@cosmew/contracts';
import {MAX_MCP_ATTACHMENTS, validateMcpMediaAttachment} from '../client/media';
import {
  isPlainRecord,
  MAX_SAMPLING_MAX_TOKENS,
  MAX_SAMPLING_MESSAGES,
  MAX_SAMPLING_SYSTEM_PROMPT_BYTES,
  MAX_SAMPLING_TEXT_BYTES,
  type McpSamplingContext,
  type McpSamplingMessage,
  type McpSamplingRequest,
} from './types';

const samplingContexts = new WeakMap<McpSamplingRequest, McpSamplingContext>();

/** Lấy bộ điều khiển giai đoạn timeout sampling đang hoạt động gắn với yêu cầu MCP sampling đã phân tích. */
export function getMcpSamplingContext(request: McpSamplingRequest): McpSamplingContext | undefined {
  return samplingContexts.get(request);
}

export function setMcpSamplingContext(request: McpSamplingRequest, context: McpSamplingContext): void {
  samplingContexts.set(request, context);
}

export function deleteMcpSamplingContext(request: McpSamplingRequest): void {
  samplingContexts.delete(request);
}

function invalidParams(message: string): never {
  throw new McpError(ErrorCode.InvalidParams, message);
}

function parseImageBlock(
  role: 'user' | 'assistant',
  block: Record<string, unknown>,
  totalAttachments: number,
  redact: (text: string) => string,
): {attachment: Attachment; summary: string} {
  if (role !== 'user') invalidParams('Only user sampling messages may attach images.');
  if (totalAttachments >= MAX_MCP_ATTACHMENTS) {
    invalidParams(`Sampling request exceeds maximum of ${MAX_MCP_ATTACHMENTS} image attachments.`);
  }
  const validated = validateMcpMediaAttachment({
    data: block.data,
    mimeType: block.mimeType,
    name: 'mcp-sampling-image',
    redact,
  });
  if (!validated.ok) {
    invalidParams(
      validated.reason === 'secret'
        ? 'Sampling image rejected: contained a registered secret.'
        : 'Sampling image content is invalid, oversized, or unsupported.',
    );
  }
  if (validated.attachment.mime === 'application/pdf') {
    invalidParams('Sampling image block must be an image, not PDF.');
  }
  return {attachment: validated.attachment, summary: validated.summary};
}

function parseSamplingMessages(
  rawMessages: readonly unknown[],
  redact: (text: string) => string,
): McpSamplingMessage[] {
  let totalTextBytes = 0;
  let totalAttachments = 0;
  const messages: McpSamplingMessage[] = [];

  for (const rawMsg of rawMessages) {
    if (!isPlainRecord(rawMsg) || (rawMsg.role !== 'user' && rawMsg.role !== 'assistant')) {
      invalidParams('Sampling message has an invalid role.');
    }
    const blocks = Array.isArray(rawMsg.content) ? rawMsg.content : [rawMsg.content];
    if (blocks.length === 0 || blocks.length > 16) {
      invalidParams('Sampling message content must have 1 to 16 blocks.');
    }

    const textParts: string[] = [];
    const imageSummaries: string[] = [];
    const attachments: Attachment[] = [];

    for (const block of blocks) {
      if (!isPlainRecord(block) || typeof block.type !== 'string') {
        invalidParams('Sampling content block is invalid.');
      }
      if (block.type === 'text') {
        if (typeof block.text !== 'string') invalidParams('Sampling text block must have a string text field.');
        totalTextBytes += Buffer.byteLength(block.text, 'utf8');
        if (totalTextBytes > MAX_SAMPLING_TEXT_BYTES) {
          invalidParams(`Sampling text content exceeds ${MAX_SAMPLING_TEXT_BYTES} byte limit.`);
        }
        textParts.push(redact(block.text));
      } else if (block.type === 'image') {
        const parsedImage = parseImageBlock(rawMsg.role, block, totalAttachments, redact);
        totalAttachments++;
        attachments.push(parsedImage.attachment);
        imageSummaries.push(parsedImage.summary);
      } else {
        invalidParams(`Unsupported sampling content block type "${block.type}". Only text and image are supported.`);
      }
    }

    const combinedText = textParts.join('\n');
    if (rawMsg.role === 'assistant' && !combinedText) {
      invalidParams('Assistant sampling messages must contain non-empty text.');
    }
    const text = combinedText || imageSummaries.join('\n');
    if (!text) invalidParams('Sampling message cannot be empty.');
    messages.push({role: rawMsg.role, text, ...(attachments.length ? {attachments} : {})});
  }

  return messages;
}

interface ParsedModelPreferences {
  modelHints?: string[];
  costPriority?: number;
  speedPriority?: number;
  intelligencePriority?: number;
}

function parseModelPreferences(rawPrefs: unknown, redact: (text: string) => string): ParsedModelPreferences {
  if (rawPrefs === undefined) return {};
  if (!isPlainRecord(rawPrefs)) invalidParams('Sampling modelPreferences must be an object.');

  let modelHints: string[] | undefined;
  if (Array.isArray(rawPrefs.hints)) {
    const hints = rawPrefs.hints
      .filter((h): h is {name: string} => isPlainRecord(h) && typeof h.name === 'string' && h.name.trim().length > 0)
      .slice(0, 8)
      .map(h => redact(h.name.trim()).slice(0, 200));
    if (hints.length) modelHints = hints;
  }
  const boundedUnit = (val: unknown): number | undefined =>
    typeof val === 'number' && Number.isFinite(val) ? Math.min(Math.max(0, val), 1) : undefined;
  const costPriority = boundedUnit(rawPrefs.costPriority);
  const speedPriority = boundedUnit(rawPrefs.speedPriority);
  const intelligencePriority = boundedUnit(rawPrefs.intelligencePriority);
  return {
    ...(modelHints !== undefined ? {modelHints} : {}),
    ...(costPriority !== undefined ? {costPriority} : {}),
    ...(speedPriority !== undefined ? {speedPriority} : {}),
    ...(intelligencePriority !== undefined ? {intelligencePriority} : {}),
  };
}

/**
 * Kiểm tra và chuẩn hóa yêu cầu MCP `sampling/createMessage` không tin cậy.
 * Áp đặt giới hạn tin nhắn/byte/token, từ chối payload tool-use/task/audio/resource,
 * kiểm tra tệp ảnh đính kèm, redact văn bản và bỏ qua `includeContext`.
 */
export function parseSamplingRequest(
  serverName: string,
  params: unknown,
  redact: (text: string) => string,
): McpSamplingRequest {
  if (!isPlainRecord(params)) invalidParams('Invalid sampling parameters.');
  if (params.task !== undefined) invalidParams('Task-based MCP sampling is not supported.');
  if (params.tools !== undefined || params.toolChoice !== undefined) {
    invalidParams('Tool-use in MCP sampling is not supported.');
  }
  if (
    !Array.isArray(params.messages) ||
    params.messages.length === 0 ||
    params.messages.length > MAX_SAMPLING_MESSAGES
  ) {
    invalidParams(`Sampling messages must contain between 1 and ${MAX_SAMPLING_MESSAGES} items.`);
  }
  if (typeof params.maxTokens !== 'number' || !Number.isFinite(params.maxTokens)) {
    invalidParams('Sampling maxTokens must be a finite number.');
  }
  const maxTokens = Math.min(Math.max(1, Math.trunc(params.maxTokens)), MAX_SAMPLING_MAX_TOKENS);

  let systemPrompt: string | undefined;
  if (params.systemPrompt !== undefined) {
    if (typeof params.systemPrompt !== 'string') invalidParams('Sampling systemPrompt must be a string.');
    if (Buffer.byteLength(params.systemPrompt, 'utf8') > MAX_SAMPLING_SYSTEM_PROMPT_BYTES) {
      invalidParams(`Sampling systemPrompt exceeds ${MAX_SAMPLING_SYSTEM_PROMPT_BYTES} byte limit.`);
    }
    const redactedPrompt = redact(params.systemPrompt).trim();
    if (redactedPrompt) systemPrompt = redactedPrompt;
  }

  const messages = parseSamplingMessages(params.messages, redact);

  let temperature: number | undefined;
  if (params.temperature !== undefined) {
    if (typeof params.temperature !== 'number' || !Number.isFinite(params.temperature)) {
      invalidParams('Sampling temperature must be a finite number.');
    }
    temperature = Math.min(Math.max(0, params.temperature), 2);
  }

  let stopSequences: string[] | undefined;
  if (params.stopSequences !== undefined) {
    if (!Array.isArray(params.stopSequences) || params.stopSequences.some(s => typeof s !== 'string')) {
      invalidParams('Sampling stopSequences must be an array of strings.');
    }
    stopSequences = (params.stopSequences as string[]).slice(0, 16).map(seq => redact(seq).slice(0, 256));
  }

  const preferences = parseModelPreferences(params.modelPreferences, redact);

  // Cố tình bỏ qua `includeContext` để lịch sử hội thoại của host không bao giờ rò rỉ sang MCP server.
  return {
    serverName,
    messages,
    ...(systemPrompt !== undefined ? {systemPrompt} : {}),
    maxTokens,
    ...(temperature !== undefined ? {temperature} : {}),
    ...(stopSequences !== undefined ? {stopSequences} : {}),
    ...preferences,
  };
}
