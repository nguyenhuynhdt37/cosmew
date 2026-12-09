import {ErrorCode, McpError} from '@modelcontextprotocol/sdk/types.js';
import type {Attachment} from '@cosmew/contracts';
import {
  buildElicitationQuestionPages,
  isValidElicitationFormat,
  parseElicitationAnswers,
  stripControlChars,
  type McpElicitationFormProperty,
  type McpElicitationFormSchema,
} from './elicitation-wizard';
import {MAX_MCP_ATTACHMENTS, validateMcpMediaAttachment} from './media';

export {
  buildElicitationQuestionPages,
  parseElicitationAnswers,
  type McpElicitationFormProperty,
  type McpElicitationFormSchema,
};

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

function isPrivateOrBlockedIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if ([a, b, c, d].some(n => n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hextets(raw: string): number[] | undefined {
  const cleaned = raw.replace(/^\[|\]$/g, '').toLowerCase();
  if (!cleaned || cleaned.includes('%')) return undefined;
  let working = cleaned;
  let ipv4Tail: [number, number] | undefined;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Part);
    if (!match) return undefined;
    const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
    if (octets.some(n => n < 0 || n > 255)) return undefined;
    ipv4Tail = [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
    working = working.slice(0, lastColon);
    if (working.endsWith(':')) working += ':';
  }
  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return undefined;
  const parseGroup = (part: string): number[] | undefined => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return undefined;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };
  const targetLen = ipv4Tail ? 6 : 8;
  let hextets: number[];
  if (doubleColonParts.length === 2) {
    const left = parseGroup(doubleColonParts[0]!);
    const right = parseGroup(doubleColonParts[1]!);
    if (!left || !right || left.length + right.length >= targetLen) return undefined;
    const missing = targetLen - left.length - right.length;
    hextets = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const full = parseGroup(doubleColonParts[0]!);
    if (!full || full.length !== targetLen) return undefined;
    hextets = full;
  }
  return ipv4Tail ? [...hextets, ipv4Tail[0], ipv4Tail[1]] : hextets;
}

function isBlockedHttpsIpv6(raw: string): boolean {
  const h = expandIpv6Hextets(raw);
  if (!h) return true;
  if (h.every(v => v === 0)) return true; // ::
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 1) {
    return true; // ::1
  }
  // Block all IPv4-mapped (::ffff:0:0/96), IPv4-translated, NAT64-private, and IPv4-compatible (::/96) forms.
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) return true;
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) return true;
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return true;
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    const dotted = `${(h[6]! >> 8) & 0xff}.${h[6]! & 0xff}.${(h[7]! >> 8) & 0xff}.${h[7]! & 0xff}`;
    return isPrivateOrBlockedIpv4(dotted);
  }
  if ((h[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((h[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((h[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10
  if ((h[0]! & 0xff00) === 0xff00) return true; // ff00::/8
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 100::/64
  return false;
}

function isBlockedHttpsHost(rawHost: string): boolean {
  const host = rawHost
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog'
  ) {
    return true;
  }
  if (host.includes(':')) return isBlockedHttpsIpv6(host);
  return isPrivateOrBlockedIpv4(host);
}

/**
 * Validates an MCP URL-mode elicitation target: only public `https:` (blocking private, loopback,
 * link-local, and metadata addresses) or loopback `http:` without embedded credentials.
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
  if (url.protocol === 'https:') {
    if (host.length === 0 || isBlockedHttpsHost(host)) {
      throw new McpError(
        ErrorCode.InvalidParams,
        'Elicitation HTTPS URL must target a public host (private, loopback, link-local, and metadata hosts are blocked).',
      );
    }
    return url;
  }
  if (url.protocol === 'http:' && isLoopback) return url;
  throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL must use public https: or loopback http:.');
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
      raw.minimum !== undefined &&
      raw.maximum !== undefined &&
      (raw.minimum > raw.maximum || (raw.type === 'integer' && Math.ceil(raw.minimum) > Math.floor(raw.maximum)))
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has minimum greater than maximum.`);
    }
    if (
      raw.default !== undefined &&
      (typeof raw.default !== 'number' ||
        !Number.isFinite(raw.default) ||
        (raw.type === 'integer' && !Number.isInteger(raw.default)))
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has an invalid default.`);
    }
    if (raw.default !== undefined) {
      if (raw.minimum !== undefined && raw.default < raw.minimum) {
        throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" default is below minimum.`);
      }
      if (raw.maximum !== undefined && raw.default > raw.maximum) {
        throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" default exceeds maximum.`);
      }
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
      if (raw.default !== undefined && !raw.enum.includes(raw.default)) {
        throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" default is not in allowed options.`);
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
      if (raw.default !== undefined && !oneOf.some(item => item.const === raw.default)) {
        throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" default is not in allowed oneOf options.`);
      }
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
    if (raw.minLength !== undefined && raw.maxLength !== undefined && raw.minLength > raw.maxLength) {
      throw new McpError(ErrorCode.InvalidParams, `String field "${name}" has minLength greater than maxLength.`);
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
    if (raw.default !== undefined) {
      if (raw.minLength !== undefined && raw.default.length < raw.minLength) {
        throw new McpError(ErrorCode.InvalidParams, `String field "${name}" default is shorter than minLength.`);
      }
      if (raw.maxLength !== undefined && raw.default.length > raw.maxLength) {
        throw new McpError(ErrorCode.InvalidParams, `String field "${name}" default exceeds maxLength.`);
      }
      if (format !== undefined && !isValidElicitationFormat(raw.default, format)) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `String field "${name}" default does not match format "${format}".`,
        );
      }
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
    const minItems = raw.minItems;
    const maxItems = raw.maxItems;
    if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has minItems greater than maxItems.`);
    }
    if (raw.default !== undefined && (!Array.isArray(raw.default) || raw.default.some(v => typeof v !== 'string'))) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid default.`);
    }
    const validateArrayDefault = (allowed: ReadonlySet<string>): void => {
      if (raw.default === undefined) return;
      const defaults = raw.default as string[];
      if (defaults.some(v => !allowed.has(v))) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" default contains an unsupported option.`);
      }
      const uniqueCount = new Set(defaults).size;
      if (minItems !== undefined && (defaults.length < minItems || uniqueCount < minItems)) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" default has fewer items than minItems.`);
      }
      if (maxItems !== undefined && defaults.length > maxItems) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" default exceeds maxItems.`);
      }
    };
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
      validateArrayDefault(new Set(raw.items.enum as string[]));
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
      validateArrayDefault(new Set(anyOf.map(item => item.const)));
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
    if (
      !key ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      /[\x00-\x1f\x7f]/.test(key) ||
      key.length > 128
    ) {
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
