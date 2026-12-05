import {ErrorCode, McpError} from '@modelcontextprotocol/sdk/types.js';
import type {Attachment, UserAnswers, UserQuestion} from '@cosmew/contracts';
import {MAX_MCP_ATTACHMENTS, validateMcpMediaAttachment} from './media';

export const MAX_SAMPLING_MESSAGES = 32;
export const MAX_SAMPLING_TEXT_BYTES = 64 * 1024;
export const MAX_SAMPLING_SYSTEM_PROMPT_BYTES = 24 * 1024;
export const MAX_SAMPLING_MAX_TOKENS = 4096;
export const MAX_ELICITATION_PROPERTIES = 12;
export const MCP_ELICITATION_TIMEOUT_MS = 120_000;

export type McpHandlerErrorCode = 'invalid_request' | 'invalid_params' | 'request_timeout' | 'internal_error';

/** Domain-level JSON-RPC error thrown by host sampling/elicitation handlers without leaking SDK types outside `@cosmew/mcp`. */
export class McpHandlerError extends Error {
  constructor(
    readonly code: McpHandlerErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const SKIP_OPTION_LABEL = '(Skip / leave unset)';
const NONE_OPTION_LABEL = '(None)';
const MANUAL_TEXT_PLACEHOLDER = 'Type text via "Other"';
const MANUAL_NUMBER_PLACEHOLDER = 'Type number via "Other"';
const MANUAL_CHOICE_PLACEHOLDER = 'Type choice via "Other"';
const USE_DEFAULT_LABEL = 'Use default';

export interface McpSamplingMessage {
  role: 'user' | 'assistant';
  text: string;
  attachments?: Attachment[];
}

export interface McpSamplingRequest {
  serverName: string;
  messages: McpSamplingMessage[];
  systemPrompt?: string;
  maxTokens: number;
  temperature?: number;
  stopSequences?: string[];
  modelHints?: string[];
  costPriority?: number;
  speedPriority?: number;
  intelligencePriority?: number;
}

export interface McpSamplingResult {
  model: string;
  role: 'assistant';
  text: string;
  stopReason?: 'endTurn' | 'stopSequence' | 'maxTokens' | string;
}

export type McpElicitationFormProperty =
  | {type: 'boolean'; title?: string; description?: string; default?: boolean}
  | {
      type: 'string';
      title?: string;
      description?: string;
      minLength?: number;
      maxLength?: number;
      format?: 'date' | 'uri' | 'email' | 'date-time';
      default?: string;
    }
  | {
      type: 'string';
      title?: string;
      description?: string;
      enum: string[];
      enumNames?: string[];
      default?: string;
    }
  | {
      type: 'string';
      title?: string;
      description?: string;
      oneOf: {const: string; title: string}[];
      default?: string;
    }
  | {
      type: 'number' | 'integer';
      title?: string;
      description?: string;
      minimum?: number;
      maximum?: number;
      default?: number;
    }
  | {
      type: 'array';
      title?: string;
      description?: string;
      minItems?: number;
      maxItems?: number;
      items: {type: 'string'; enum: string[]};
      default?: string[];
    }
  | {
      type: 'array';
      title?: string;
      description?: string;
      minItems?: number;
      maxItems?: number;
      items: {anyOf: {const: string; title: string}[]};
      default?: string[];
    };

export interface McpElicitationFormSchema {
  type: 'object';
  properties: Record<string, McpElicitationFormProperty>;
  required?: string[];
}

export type McpElicitationRequest =
  | {
      mode: 'form';
      serverName: string;
      message: string;
      requestedSchema: McpElicitationFormSchema;
    }
  | {
      mode: 'url';
      serverName: string;
      message: string;
      elicitationId: string;
      url: string;
    };

export interface McpElicitationResult {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, string | number | boolean | string[]>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripControlChars(value: string, allowNewlines = false): string {
  return allowNewlines
    ? value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    : value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}

function clipChars(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 1) return value.slice(0, maxChars);
  let slice = value.slice(0, maxChars - 1);
  // Avoid leaving an unmatched high surrogate before the ellipsis.
  if (slice.length > 0) {
    const last = slice.charCodeAt(slice.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) slice = slice.slice(0, -1);
  }
  return slice + '…';
}

function sanitizeLabel(value: string, fallback: string, maxChars = 80): string {
  const cleaned = stripControlChars(value, false).replace(/\s+/g, ' ').trim();
  if (!cleaned) return clipChars(fallback, maxChars);
  return clipChars(cleaned, maxChars);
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

/**
 * Validates an MCP URL-mode elicitation target: only `https:` or loopback `http:` without embedded credentials.
 */
export function validateElicitationUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2048 || /[\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL is invalid or exceeds length limit.');
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL could not be parsed.');
  }
  if (url.username || url.password) {
    throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL must not embed credentials.');
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  if (url.protocol === 'https:' && host.length > 0) return url;
  if (url.protocol === 'http:' && isLoopback) return url;
  throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL must use https: or loopback http:.');
}

function parseFormProperty(name: string, raw: unknown, redact: (text: string) => string): McpElicitationFormProperty {
  if (!isPlainRecord(raw)) {
    throw new McpError(ErrorCode.InvalidParams, `Elicitation field "${name}" must be a schema object.`);
  }
  const title = typeof raw.title === 'string' ? redact(raw.title) : undefined;
  const description = typeof raw.description === 'string' ? redact(raw.description) : undefined;
  const base = {
    ...(title !== undefined ? {title} : {}),
    ...(description !== undefined ? {description} : {}),
  };

  if (raw.type === 'boolean') {
    if (raw.default !== undefined && typeof raw.default !== 'boolean') {
      throw new McpError(ErrorCode.InvalidParams, `Boolean field "${name}" has a non-boolean default.`);
    }
    return {type: 'boolean', ...base, ...(raw.default !== undefined ? {default: raw.default} : {})};
  }

  if (raw.type === 'number' || raw.type === 'integer') {
    if (raw.minimum !== undefined && (typeof raw.minimum !== 'number' || !Number.isFinite(raw.minimum))) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has an invalid minimum.`);
    }
    if (raw.maximum !== undefined && (typeof raw.maximum !== 'number' || !Number.isFinite(raw.maximum))) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has an invalid maximum.`);
    }
    if (
      raw.default !== undefined &&
      (typeof raw.default !== 'number' ||
        !Number.isFinite(raw.default) ||
        (raw.type === 'integer' && !Number.isInteger(raw.default)))
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has an invalid default.`);
    }
    return {
      type: raw.type,
      ...base,
      ...(raw.minimum !== undefined ? {minimum: raw.minimum} : {}),
      ...(raw.maximum !== undefined ? {maximum: raw.maximum} : {}),
      ...(raw.default !== undefined ? {default: raw.default} : {}),
    };
  }

  if (raw.type === 'string') {
    if (raw.default !== undefined && typeof raw.default !== 'string') {
      throw new McpError(ErrorCode.InvalidParams, `String field "${name}" has a non-string default.`);
    }
    if (Array.isArray(raw.enum)) {
      if (raw.enum.length === 0 || raw.enum.length > 100 || raw.enum.some(v => typeof v !== 'string')) {
        throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" must have 1 to 100 string options.`);
      }
      let enumNames: string[] | undefined;
      if (raw.enumNames !== undefined) {
        if (!Array.isArray(raw.enumNames) || raw.enumNames.some(v => typeof v !== 'string')) {
          throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" has invalid enumNames.`);
        }
        enumNames = raw.enumNames.map(v => redact(v));
      }
      return {
        type: 'string',
        ...base,
        enum: raw.enum,
        ...(enumNames ? {enumNames} : {}),
        ...(raw.default !== undefined ? {default: raw.default} : {}),
      };
    }
    if (Array.isArray(raw.oneOf)) {
      if (raw.oneOf.length === 0 || raw.oneOf.length > 100) {
        throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" must have 1 to 100 oneOf options.`);
      }
      const oneOf = raw.oneOf.map(item => {
        if (!isPlainRecord(item) || typeof item.const !== 'string' || typeof item.title !== 'string') {
          throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" has an invalid oneOf item.`);
        }
        return {const: item.const, title: redact(item.title)};
      });
      return {
        type: 'string',
        ...base,
        oneOf,
        ...(raw.default !== undefined ? {default: raw.default} : {}),
      };
    }
    if (
      raw.minLength !== undefined &&
      (typeof raw.minLength !== 'number' || !Number.isInteger(raw.minLength) || raw.minLength < 0)
    ) {
      throw new McpError(ErrorCode.InvalidParams, `String field "${name}" has an invalid minLength.`);
    }
    if (
      raw.maxLength !== undefined &&
      (typeof raw.maxLength !== 'number' || !Number.isInteger(raw.maxLength) || raw.maxLength < 0)
    ) {
      throw new McpError(ErrorCode.InvalidParams, `String field "${name}" has an invalid maxLength.`);
    }
    let format: 'date' | 'uri' | 'email' | 'date-time' | undefined;
    if (raw.format !== undefined) {
      if (raw.format !== 'date' && raw.format !== 'uri' && raw.format !== 'email' && raw.format !== 'date-time') {
        throw new McpError(
          ErrorCode.InvalidParams,
          `String field "${name}" has unsupported format "${String(raw.format)}".`,
        );
      }
      format = raw.format;
    }
    return {
      type: 'string',
      ...base,
      ...(raw.minLength !== undefined ? {minLength: raw.minLength} : {}),
      ...(raw.maxLength !== undefined ? {maxLength: raw.maxLength} : {}),
      ...(format !== undefined ? {format} : {}),
      ...(raw.default !== undefined ? {default: raw.default} : {}),
    };
  }

  if (raw.type === 'array') {
    if (
      raw.minItems !== undefined &&
      (typeof raw.minItems !== 'number' || !Number.isInteger(raw.minItems) || raw.minItems < 0)
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid minItems.`);
    }
    if (
      raw.maxItems !== undefined &&
      (typeof raw.maxItems !== 'number' || !Number.isInteger(raw.maxItems) || raw.maxItems < 0)
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid maxItems.`);
    }
    if (raw.default !== undefined && (!Array.isArray(raw.default) || raw.default.some(v => typeof v !== 'string'))) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid default.`);
    }
    if (!isPlainRecord(raw.items)) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" requires an items schema.`);
    }
    if (raw.items.type === 'string' && Array.isArray(raw.items.enum)) {
      if (
        raw.items.enum.length === 0 ||
        raw.items.enum.length > 100 ||
        raw.items.enum.some(v => typeof v !== 'string')
      ) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" must have 1 to 100 enum options.`);
      }
      return {
        type: 'array',
        ...base,
        ...(raw.minItems !== undefined ? {minItems: raw.minItems} : {}),
        ...(raw.maxItems !== undefined ? {maxItems: raw.maxItems} : {}),
        items: {type: 'string', enum: raw.items.enum},
        ...(raw.default !== undefined ? {default: raw.default} : {}),
      };
    }
    if (Array.isArray(raw.items.anyOf)) {
      if (raw.items.anyOf.length === 0 || raw.items.anyOf.length > 100) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" must have 1 to 100 anyOf options.`);
      }
      const anyOf = raw.items.anyOf.map(item => {
        if (!isPlainRecord(item) || typeof item.const !== 'string' || typeof item.title !== 'string') {
          throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid anyOf item.`);
        }
        return {const: item.const, title: redact(item.title)};
      });
      return {
        type: 'array',
        ...base,
        ...(raw.minItems !== undefined ? {minItems: raw.minItems} : {}),
        ...(raw.maxItems !== undefined ? {maxItems: raw.maxItems} : {}),
        items: {anyOf},
        ...(raw.default !== undefined ? {default: raw.default} : {}),
      };
    }
    throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" items schema is unsupported.`);
  }

  throw new McpError(ErrorCode.InvalidParams, `Unsupported elicitation field type for "${name}".`);
}

/**
 * Validates and normalizes an untrusted MCP `elicitation/create` request (both `form` and `url` modes).
 */
export function parseElicitationRequest(
  serverName: string,
  params: unknown,
  redact: (text: string) => string,
): McpElicitationRequest {
  if (!isPlainRecord(params)) throw new McpError(ErrorCode.InvalidParams, 'Invalid elicitation parameters.');
  if (params.task !== undefined) {
    throw new McpError(ErrorCode.InvalidParams, 'Task-based MCP elicitation is not supported.');
  }
  if (typeof params.message !== 'string' || params.message.length > 8192) {
    throw new McpError(ErrorCode.InvalidParams, 'Elicitation message must be a bounded string.');
  }
  const message = stripControlChars(redact(params.message), true).trim();
  const mode = params.mode ?? 'form';

  if (mode === 'url') {
    if (
      typeof params.elicitationId !== 'string' ||
      !params.elicitationId.trim() ||
      params.elicitationId.length > 256 ||
      /[\x00-\x1f\x7f]/.test(params.elicitationId)
    ) {
      throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL mode requires a valid elicitationId.');
    }
    if (typeof params.url !== 'string') {
      throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL mode requires a url string.');
    }
    const validUrl = validateElicitationUrl(params.url);
    return {
      mode: 'url',
      serverName,
      message,
      elicitationId: params.elicitationId,
      url: validUrl.toString(),
    };
  }

  if (mode !== 'form') {
    throw new McpError(ErrorCode.InvalidParams, `Unsupported elicitation mode "${String(mode)}".`);
  }

  if (
    !isPlainRecord(params.requestedSchema) ||
    params.requestedSchema.type !== 'object' ||
    !isPlainRecord(params.requestedSchema.properties)
  ) {
    throw new McpError(
      ErrorCode.InvalidParams,
      'Form elicitation requires requestedSchema with type="object" and properties.',
    );
  }
  const entries = Object.entries(params.requestedSchema.properties);
  if (entries.length > MAX_ELICITATION_PROPERTIES) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Form elicitation exceeds maximum of ${MAX_ELICITATION_PROPERTIES} fields.`,
    );
  }
  const properties: Record<string, McpElicitationFormProperty> = {};
  for (const [key, value] of entries) {
    if (!key || key === '__proto__' || /[\x00-\x1f\x7f]/.test(key) || key.length > 128) {
      throw new McpError(ErrorCode.InvalidParams, 'Elicitation property key is invalid.');
    }
    properties[key] = parseFormProperty(key, value, redact);
  }
  let required: string[] | undefined;
  if (params.requestedSchema.required !== undefined) {
    if (
      !Array.isArray(params.requestedSchema.required) ||
      params.requestedSchema.required.some(k => typeof k !== 'string')
    ) {
      throw new McpError(ErrorCode.InvalidParams, 'Elicitation requestedSchema.required must be an array of strings.');
    }
    required = params.requestedSchema.required.filter(k => Object.hasOwn(properties, k));
  }

  return {
    mode: 'form',
    serverName,
    message,
    requestedSchema: {
      type: 'object',
      properties,
      ...(required ? {required} : {}),
    },
  };
}

interface ChoiceMapping {
  value: string;
  label: string;
  description: string;
}

function choicesForProperty(prop: McpElicitationFormProperty): ChoiceMapping[] {
  if (prop.type === 'string' && 'enum' in prop) {
    const usedLabels = new Set<string>();
    return prop.enum.map((val, idx) => {
      const rawTitle = prop.enumNames?.[idx];
      let label = sanitizeLabel(rawTitle ?? val, `Option ${idx + 1}`, 80);
      if (usedLabels.has(label) || label === SKIP_OPTION_LABEL) {
        label = sanitizeLabel(`${label} (${val})`, `Option ${idx + 1}`, 80);
      }
      usedLabels.add(label);
      const isDefault = prop.default === val;
      const descParts: string[] = [];
      if (rawTitle && rawTitle !== val) descParts.push(val);
      if (isDefault) descParts.push('(default)');
      return {value: val, label, description: clipChars(descParts.join(' '), 300)};
    });
  }
  if (prop.type === 'string' && 'oneOf' in prop) {
    const usedLabels = new Set<string>();
    return prop.oneOf.map((item, idx) => {
      let label = sanitizeLabel(item.title || item.const, `Option ${idx + 1}`, 80);
      if (usedLabels.has(label) || label === SKIP_OPTION_LABEL) {
        label = sanitizeLabel(`${label} (${item.const})`, `Option ${idx + 1}`, 80);
      }
      usedLabels.add(label);
      const isDefault = prop.default === item.const;
      const descParts: string[] = [];
      if (item.title && item.title !== item.const) descParts.push(item.const);
      if (isDefault) descParts.push('(default)');
      return {value: item.const, label, description: clipChars(descParts.join(' '), 300)};
    });
  }
  if (prop.type === 'array' && 'enum' in prop.items) {
    const defaults = new Set(prop.default ?? []);
    return prop.items.enum.map((val, idx) => ({
      value: val,
      label: sanitizeLabel(val, `Item ${idx + 1}`, 80),
      description: defaults.has(val) ? '(default)' : '',
    }));
  }
  if (prop.type === 'array' && 'anyOf' in prop.items) {
    const defaults = new Set(prop.default ?? []);
    const usedLabels = new Set<string>();
    return prop.items.anyOf.map((item, idx) => {
      let label = sanitizeLabel(item.title || item.const, `Item ${idx + 1}`, 80);
      if (usedLabels.has(label) || label === SKIP_OPTION_LABEL) {
        label = sanitizeLabel(`${label} (${item.const})`, `Item ${idx + 1}`, 80);
      }
      usedLabels.add(label);
      const descParts: string[] = [];
      if (item.title && item.title !== item.const) descParts.push(item.const);
      if (defaults.has(item.const)) descParts.push('(default)');
      return {value: item.const, label, description: clipChars(descParts.join(' '), 300)};
    });
  }
  return [];
}

function formatConstraints(prop: McpElicitationFormProperty, isRequired: boolean): string[] {
  const notes: string[] = [isRequired ? 'required' : 'optional'];
  if (prop.type === 'string') {
    if (!('enum' in prop) && !('oneOf' in prop)) {
      if (prop.format) notes.push(`format: ${prop.format}`);
      if (prop.minLength !== undefined) notes.push(`minLength: ${prop.minLength}`);
      if (prop.maxLength !== undefined) notes.push(`maxLength: ${prop.maxLength}`);
    }
    if (prop.default !== undefined) notes.push(`default: ${JSON.stringify(prop.default)}`);
  } else if (prop.type === 'number' || prop.type === 'integer') {
    notes.push(prop.type);
    if (prop.minimum !== undefined) notes.push(`min: ${prop.minimum}`);
    if (prop.maximum !== undefined) notes.push(`max: ${prop.maximum}`);
    if (prop.default !== undefined) notes.push(`default: ${prop.default}`);
  } else if (prop.type === 'boolean') {
    notes.push('boolean');
    if (prop.default !== undefined) notes.push(`default: ${prop.default}`);
  } else if (prop.type === 'array') {
    notes.push('multi-select');
    if (prop.minItems !== undefined) notes.push(`minItems: ${prop.minItems}`);
    if (prop.maxItems !== undefined) notes.push(`maxItems: ${prop.maxItems}`);
  }
  return notes;
}

/**
 * Maps an MCP form elicitation schema into paged groups of at most 3 `UserQuestion` prompts
 * compatible with `FutrynClient.askUser` / `userQuestionSchema`.
 */
export function buildElicitationQuestionPages(
  message: string,
  requestedSchema: McpElicitationFormSchema,
  serverName?: string,
): UserQuestion[][] {
  const entries = Object.entries(requestedSchema.properties);
  const cleanMessage = stripControlChars(message, true).trim();
  const cleanServer = serverName ? stripControlChars(serverName, false).trim().slice(0, 64) : '';
  const sourceBadge = cleanServer ? `[MCP server "${cleanServer}"] ` : '';

  if (entries.length === 0) {
    return [
      [
        {
          id: 'q_0',
          header: 'Confirm',
          question: clipChars(`${sourceBadge}${cleanMessage || 'Confirm MCP server request.'}`, 500),
          options: [{label: 'Confirm', description: 'Accept and continue'}],
        },
      ],
    ];
  }

  const requiredSet = new Set(requestedSchema.required ?? []);
  const questions: UserQuestion[] = entries.map(([key, prop], index) => {
    const isRequired = requiredSet.has(key);
    const title = prop.title ? stripControlChars(prop.title, false).trim() : key;
    const header = sanitizeLabel(title, `Field ${index + 1}`, 24);
    const constraintText = formatConstraints(prop, isRequired).join(', ');
    const description = prop.description ? stripControlChars(prop.description, true).trim() : '';

    const prefix = index === 0 ? `${sourceBadge}${cleanMessage ? `${clipChars(cleanMessage, 220)}\n\n` : ''}` : '';
    const details = `${title} (${constraintText})${description ? `: ${description}` : ''}`;

    const options: {label: string; description: string}[] = [];
    let multiple = false;
    let extraAllowedNote = '';

    if (prop.type === 'boolean') {
      options.push(
        {label: 'Yes', description: prop.default === true ? 'true (default)' : 'true'},
        {label: 'No', description: prop.default === false ? 'false (default)' : 'false'},
      );
      if (!isRequired) options.push({label: SKIP_OPTION_LABEL, description: 'Leave this optional field unset'});
    } else if ((prop.type === 'string' && ('enum' in prop || 'oneOf' in prop)) || prop.type === 'array') {
      multiple = prop.type === 'array';
      const choices = choicesForProperty(prop);
      const maxSlots = isRequired ? 6 : 5;
      if (choices.length <= maxSlots) {
        for (const choice of choices) {
          options.push({label: choice.label, description: choice.description});
        }
      } else {
        const directSlots = maxSlots - 1;
        for (const choice of choices.slice(0, directSlots)) {
          options.push({label: choice.label, description: choice.description});
        }
        options.push({
          label: MANUAL_CHOICE_PLACEHOLDER,
          description: 'Select "Other" below to enter an allowed choice',
        });
        extraAllowedNote = ` Allowed: ${choices.map(c => c.value).join(', ')}`;
      }
      if (prop.type === 'array' && isRequired && prop.minItems === 0 && options.length < 6) {
        options.push({label: NONE_OPTION_LABEL, description: 'Select zero items'});
      }
      if (!isRequired) {
        options.push({label: SKIP_OPTION_LABEL, description: 'Leave this optional field unset'});
      }
    } else if (prop.type === 'number' || prop.type === 'integer') {
      if (prop.default !== undefined && Number.isFinite(prop.default)) {
        options.push({label: String(prop.default), description: 'Default value'});
      } else if (isRequired) {
        options.push({
          label: MANUAL_NUMBER_PLACEHOLDER,
          description: 'Select "Other" below to type a numeric value',
        });
      }
      if (!isRequired) {
        options.push({label: SKIP_OPTION_LABEL, description: 'Leave this optional field unset'});
      }
    } else if (prop.type === 'string') {
      // Plain string field
      if (prop.default !== undefined) {
        const cleanDefault = stripControlChars(prop.default, false).trim();
        const defaultLabel =
          cleanDefault && cleanDefault.length <= 80 && cleanDefault !== SKIP_OPTION_LABEL
            ? cleanDefault
            : USE_DEFAULT_LABEL;
        options.push({
          label: defaultLabel,
          description:
            defaultLabel === USE_DEFAULT_LABEL ? `Default: ${clipChars(cleanDefault || '""', 280)}` : 'Default value',
        });
      } else if (isRequired) {
        options.push({
          label: MANUAL_TEXT_PLACEHOLDER,
          description: 'Select "Other" below to enter your answer',
        });
      }
      if (!isRequired) {
        options.push({label: SKIP_OPTION_LABEL, description: 'Leave this optional field unset'});
      }
    }

    const questionText = clipChars(`${prefix}${details}${extraAllowedNote}`, 500);
    return {
      id: `q_${index}`,
      header,
      question: questionText,
      options: options.slice(0, 6),
      ...(multiple ? {multiple: true} : {}),
    };
  });

  const pages: UserQuestion[][] = [];
  for (let i = 0; i < questions.length; i += 3) {
    pages.push(questions.slice(i, i + 3));
  }
  return pages;
}

function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isValidIsoDateTime(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!match) return false;
  if (!isValidIsoDate(match[1]!)) return false;
  return Number.isFinite(Date.parse(value));
}

function isValidFormat(value: string, format: 'date' | 'uri' | 'email' | 'date-time'): boolean {
  switch (format) {
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    case 'uri':
      try {
        new URL(value);
        return true;
      } catch {
        return false;
      }
    case 'date':
      return isValidIsoDate(value);
    case 'date-time':
      return isValidIsoDateTime(value);
  }
}

/**
 * Validates collected `UserAnswers` against `requestedSchema` and produces the typed
 * `content` payload for `ElicitResult`. Optional skipped fields are omitted so the SDK
 * can apply schema defaults when `applyDefaults` is enabled.
 */
export function parseElicitationAnswers(
  requestedSchema: McpElicitationFormSchema,
  collectedAnswers: UserAnswers,
): {ok: true; content: Record<string, string | number | boolean | string[]>} | {ok: false; reason: string} {
  const entries = Object.entries(requestedSchema.properties);
  if (entries.length === 0) {
    const ans = collectedAnswers.q_0?.answers;
    if (!ans?.length) return {ok: false, reason: 'Confirmation response is missing.'};
    return {ok: true, content: {}};
  }

  const requiredSet = new Set(requestedSchema.required ?? []);
  const content: Record<string, string | number | boolean | string[]> = {};

  for (let index = 0; index < entries.length; index++) {
    const [key, prop] = entries[index]!;
    const qId = `q_${index}`;
    const rawAnswers = collectedAnswers[qId]?.answers ?? [];
    const isRequired = requiredSet.has(key);

    if (rawAnswers.length === 0) {
      if (isRequired) return {ok: false, reason: `Missing required field "${key}".`};
      continue;
    }
    if (rawAnswers.includes(SKIP_OPTION_LABEL)) {
      if (isRequired || rawAnswers.length > 1) {
        return {ok: false, reason: `Field "${key}" cannot be skipped.`};
      }
      continue;
    }

    if (prop.type === 'boolean') {
      const token = rawAnswers[0]!.trim().toLowerCase();
      if (token === 'yes' || token === 'true' || token === '1') {
        content[key] = true;
      } else if (token === 'no' || token === 'false' || token === '0') {
        content[key] = false;
      } else {
        return {ok: false, reason: `Field "${key}" requires a boolean answer.`};
      }
      continue;
    }

    if (prop.type === 'number' || prop.type === 'integer') {
      const raw = rawAnswers[0]!.trim();
      if (!raw) return {ok: false, reason: `Field "${key}" requires a numeric answer.`};
      const num = Number(raw);
      if (!Number.isFinite(num)) return {ok: false, reason: `Field "${key}" must be a valid number.`};
      if (prop.type === 'integer' && !Number.isInteger(num)) {
        return {ok: false, reason: `Field "${key}" must be an integer.`};
      }
      if (prop.minimum !== undefined && num < prop.minimum) {
        return {ok: false, reason: `Field "${key}" is below minimum ${prop.minimum}.`};
      }
      if (prop.maximum !== undefined && num > prop.maximum) {
        return {ok: false, reason: `Field "${key}" exceeds maximum ${prop.maximum}.`};
      }
      content[key] = num;
      continue;
    }

    if (prop.type === 'array') {
      const choices = choicesForProperty(prop);
      const allowedValues = new Set(choices.map(c => c.value));
      const labelToValue = new Map(choices.map(c => [c.label, c.value]));
      let resolved: string[];
      if (rawAnswers.length === 1 && rawAnswers[0] === NONE_OPTION_LABEL && prop.minItems === 0) {
        resolved = [];
      } else {
        resolved = [];
        for (const item of rawAnswers) {
          if (item === MANUAL_CHOICE_PLACEHOLDER) {
            return {ok: false, reason: `Field "${key}" requires selecting a valid choice.`};
          }
          if (allowedValues.has(item)) {
            resolved.push(item);
          } else if (labelToValue.has(item)) {
            resolved.push(labelToValue.get(item)!);
          } else {
            return {ok: false, reason: `Field "${key}" contains an unsupported choice "${item}".`};
          }
        }
        resolved = [...new Set(resolved)];
      }
      if (prop.minItems !== undefined && resolved.length < prop.minItems) {
        return {ok: false, reason: `Field "${key}" requires at least ${prop.minItems} items.`};
      }
      if (prop.maxItems !== undefined && resolved.length > prop.maxItems) {
        return {ok: false, reason: `Field "${key}" allows at most ${prop.maxItems} items.`};
      }
      content[key] = resolved;
      continue;
    }

    if (prop.type === 'string' && ('enum' in prop || 'oneOf' in prop)) {
      const choices = choicesForProperty(prop);
      const allowedValues = new Set(choices.map(c => c.value));
      const labelToValue = new Map(choices.map(c => [c.label, c.value]));
      const chosen = rawAnswers[0]!;
      if (chosen === MANUAL_CHOICE_PLACEHOLDER) {
        return {ok: false, reason: `Field "${key}" requires selecting a valid option.`};
      }
      if (allowedValues.has(chosen)) {
        content[key] = chosen;
      } else if (labelToValue.has(chosen)) {
        content[key] = labelToValue.get(chosen)!;
      } else {
        return {ok: false, reason: `Field "${key}" value "${chosen}" is not in allowed options.`};
      }
      continue;
    }

    if (prop.type === 'string') {
      let text = rawAnswers[0]!;
      if (text === MANUAL_TEXT_PLACEHOLDER) {
        return {ok: false, reason: `Field "${key}" requires user-provided text.`};
      }
      if (text === USE_DEFAULT_LABEL && prop.default !== undefined) {
        text = prop.default;
      }
      if (prop.minLength !== undefined && text.length < prop.minLength) {
        return {ok: false, reason: `Field "${key}" is shorter than minLength ${prop.minLength}.`};
      }
      if (prop.maxLength !== undefined && text.length > prop.maxLength) {
        return {ok: false, reason: `Field "${key}" exceeds maxLength ${prop.maxLength}.`};
      }
      if (prop.format !== undefined && !isValidFormat(text, prop.format)) {
        return {ok: false, reason: `Field "${key}" does not match format "${prop.format}".`};
      }
      content[key] = text;
    }
  }

  return {ok: true, content};
}
