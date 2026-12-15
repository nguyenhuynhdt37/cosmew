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

/** Retrieves the active sampling timeout phase controller associated with a parsed MCP sampling request. */
export function getMcpSamplingContext(request: McpSamplingRequest): McpSamplingContext | undefined {
  return samplingContexts.get(request);
}

export function setMcpSamplingContext(request: McpSamplingRequest, context: McpSamplingContext): void {
  samplingContexts.set(request, context);
}

export function deleteMcpSamplingContext(request: McpSamplingRequest): void {
  samplingContexts.delete(request);
}

/**
 * Validates and normalizes an untrusted MCP `sampling/createMessage` request.
 * Enforces message/byte/token bounds, rejects tool-use/task/audio/resource payloads,
 * validates image attachments, redacts text, and drops `includeContext`.
 */
export function parseSamplingRequest(
  serverName: string,
  params: unknown,
  redact: (text: string) => string,
): McpSamplingRequest {
  if (!isPlainRecord(params)) throw new McpError(ErrorCode.InvalidParams, 'Invalid sampling parameters.');
  if (params.task !== undefined) {
    throw new McpError(ErrorCode.InvalidParams, 'Task-based MCP sampling is not supported.');
  }
  if (params.tools !== undefined || params.toolChoice !== undefined) {
    throw new McpError(ErrorCode.InvalidParams, 'Tool-use in MCP sampling is not supported.');
  }
  if (
    !Array.isArray(params.messages) ||
    params.messages.length === 0 ||
    params.messages.length > MAX_SAMPLING_MESSAGES
  ) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Sampling messages must contain between 1 and ${MAX_SAMPLING_MESSAGES} items.`,
    );
  }
  if (typeof params.maxTokens !== 'number' || !Number.isFinite(params.maxTokens)) {
    throw new McpError(ErrorCode.InvalidParams, 'Sampling maxTokens must be a finite number.');
  }
  const maxTokens = Math.min(Math.max(1, Math.trunc(params.maxTokens)), MAX_SAMPLING_MAX_TOKENS);

  let systemPrompt: string | undefined;
  if (params.systemPrompt !== undefined) {
    if (typeof params.systemPrompt !== 'string') {
      throw new McpError(ErrorCode.InvalidParams, 'Sampling systemPrompt must be a string.');
    }
    if (Buffer.byteLength(params.systemPrompt, 'utf8') > MAX_SAMPLING_SYSTEM_PROMPT_BYTES) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Sampling systemPrompt exceeds ${MAX_SAMPLING_SYSTEM_PROMPT_BYTES} byte limit.`,
      );
    }
    const redactedPrompt = redact(params.systemPrompt).trim();
    if (redactedPrompt) systemPrompt = redactedPrompt;
  }

  let totalTextBytes = 0;
  let totalAttachments = 0;
  const messages: McpSamplingMessage[] = [];

  for (const rawMsg of params.messages) {
    if (!isPlainRecord(rawMsg) || (rawMsg.role !== 'user' && rawMsg.role !== 'assistant')) {
      throw new McpError(ErrorCode.InvalidParams, 'Sampling message has an invalid role.');
    }
    const blocks = Array.isArray(rawMsg.content) ? rawMsg.content : [rawMsg.content];
    if (blocks.length === 0 || blocks.length > 16) {
      throw new McpError(ErrorCode.InvalidParams, 'Sampling message content must have 1 to 16 blocks.');
    }

    const textParts: string[] = [];
    const imageSummaries: string[] = [];
    const attachments: Attachment[] = [];

    for (const block of blocks) {
      if (!isPlainRecord(block) || typeof block.type !== 'string') {
        throw new McpError(ErrorCode.InvalidParams, 'Sampling content block is invalid.');
      }
      if (block.type === 'text') {
        if (typeof block.text !== 'string') {
          throw new McpError(ErrorCode.InvalidParams, 'Sampling text block must have a string text field.');
        }
        totalTextBytes += Buffer.byteLength(block.text, 'utf8');
        if (totalTextBytes > MAX_SAMPLING_TEXT_BYTES) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Sampling text content exceeds ${MAX_SAMPLING_TEXT_BYTES} byte limit.`,
          );
        }
        textParts.push(redact(block.text));
        continue;
      }
      if (block.type === 'image') {
        if (rawMsg.role !== 'user') {
          throw new McpError(ErrorCode.InvalidParams, 'Only user sampling messages may attach images.');
        }
        if (totalAttachments >= MAX_MCP_ATTACHMENTS) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Sampling request exceeds maximum of ${MAX_MCP_ATTACHMENTS} image attachments.`,
          );
        }
        const validated = validateMcpMediaAttachment({
          data: block.data,
          mimeType: block.mimeType,
          name: 'mcp-sampling-image',
          redact,
        });
        if (!validated.ok) {
          throw new McpError(
            ErrorCode.InvalidParams,
            validated.reason === 'secret'
              ? 'Sampling image rejected: contained a registered secret.'
              : 'Sampling image content is invalid, oversized, or unsupported.',
          );
        }
        if (validated.attachment.mime === 'application/pdf') {
          throw new McpError(ErrorCode.InvalidParams, 'Sampling image block must be an image, not PDF.');
        }
        totalAttachments++;
        attachments.push(validated.attachment);
        imageSummaries.push(validated.summary);
        continue;
      }
      throw new McpError(
        ErrorCode.InvalidParams,
        `Unsupported sampling content block type "${block.type}". Only text and image are supported.`,
      );
    }

    const combinedText = textParts.join('\n');
    if (rawMsg.role === 'assistant' && !combinedText) {
      throw new McpError(ErrorCode.InvalidParams, 'Assistant sampling messages must contain non-empty text.');
    }
    const text = combinedText || imageSummaries.join('\n');
    if (!text) {
      throw new McpError(ErrorCode.InvalidParams, 'Sampling message cannot be empty.');
    }
    messages.push({
      role: rawMsg.role,
      text,
      ...(attachments.length ? {attachments} : {}),
    });
  }

  let temperature: number | undefined;
  if (params.temperature !== undefined) {
    if (typeof params.temperature !== 'number' || !Number.isFinite(params.temperature)) {
      throw new McpError(ErrorCode.InvalidParams, 'Sampling temperature must be a finite number.');
    }
    temperature = Math.min(Math.max(0, params.temperature), 2);
  }

  let stopSequences: string[] | undefined;
  if (params.stopSequences !== undefined) {
    if (!Array.isArray(params.stopSequences) || params.stopSequences.some(s => typeof s !== 'string')) {
      throw new McpError(ErrorCode.InvalidParams, 'Sampling stopSequences must be an array of strings.');
    }
    stopSequences = params.stopSequences.slice(0, 16).map(seq => redact(seq).slice(0, 256));
  }

  let modelHints: string[] | undefined;
  let costPriority: number | undefined;
  let speedPriority: number | undefined;
  let intelligencePriority: number | undefined;
  if (params.modelPreferences !== undefined) {
    if (!isPlainRecord(params.modelPreferences)) {
      throw new McpError(ErrorCode.InvalidParams, 'Sampling modelPreferences must be an object.');
    }
    if (Array.isArray(params.modelPreferences.hints)) {
      const hints = params.modelPreferences.hints
        .filter((h): h is {name: string} => isPlainRecord(h) && typeof h.name === 'string' && h.name.trim().length > 0)
        .slice(0, 8)
        .map(h => redact(h.name.trim()).slice(0, 200));
      if (hints.length) modelHints = hints;
    }
    const boundedUnit = (val: unknown): number | undefined =>
      typeof val === 'number' && Number.isFinite(val) ? Math.min(Math.max(0, val), 1) : undefined;
    costPriority = boundedUnit(params.modelPreferences.costPriority);
    speedPriority = boundedUnit(params.modelPreferences.speedPriority);
    intelligencePriority = boundedUnit(params.modelPreferences.intelligencePriority);
  }

  // `includeContext` is intentionally ignored so host conversation history never leaks to MCP servers.
  return {
    serverName,
    messages,
    ...(systemPrompt !== undefined ? {systemPrompt} : {}),
    maxTokens,
    ...(temperature !== undefined ? {temperature} : {}),
    ...(stopSequences !== undefined ? {stopSequences} : {}),
    ...(modelHints !== undefined ? {modelHints} : {}),
    ...(costPriority !== undefined ? {costPriority} : {}),
    ...(speedPriority !== undefined ? {speedPriority} : {}),
    ...(intelligencePriority !== undefined ? {intelligencePriority} : {}),
  };
}
