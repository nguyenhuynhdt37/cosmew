import type {Attachment} from '@cosmew/contracts';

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

export interface McpSamplingContext {
  /** Configured timeout for model execution once user consent has been granted. */
  readonly timeoutMs: number;
  /** Pause the sampling timeout while awaiting interactive user approval. */
  beginApproval(): void;
  /** Start the sampling execution deadline after user approval and return its signal. */
  beginExecution(): AbortSignal;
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

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function stripControlChars(value: string, allowNewlines = false): string {
  return allowNewlines
    ? value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    : value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}
