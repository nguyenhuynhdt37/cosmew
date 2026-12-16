import type {OAuthClientProvider} from '@modelcontextprotocol/sdk/client/auth.js';
import {CallToolResultSchema, ContentBlockSchema, ResourceLinkSchema} from '@modelcontextprotocol/sdk/types.js';
import {FutrynError, type Attachment} from '@cosmew/contracts';
import type {
  McpElicitationRequest,
  McpElicitationResult,
  McpSamplingContext,
  McpSamplingRequest,
  McpSamplingResult,
} from '../handlers/types';
import type {McpOAuthLookup} from '../oauth/network';

export const MCP_TIMEOUT_MS = 30_000;
export const MCP_SAMPLING_TIMEOUT_MS = MCP_TIMEOUT_MS;
export const MAX_MCP_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_MCP_OUTPUT_BYTES = 64 * 1024;
export const MAX_MCP_RESOURCES = 128;
export const MAX_MCP_PROMPTS = 64;

// SDK định kiểu callTool bằng schema kết quả tích hợp. Đặt mặc định tên truyền tải tùy chọn
// thành chuỗi rỗng giúp giữ kiểu kết quả đã phân tích mà vẫn chấp nhận liên kết chỉ có URI.
export const toolResultSchema = CallToolResultSchema.extend({
  content: ContentBlockSchema.or(ResourceLinkSchema.extend({name: ResourceLinkSchema.shape.name.default('')}))
    .array()
    .default([]),
}) as unknown as typeof CallToolResultSchema;

export interface McpRoot {
  uri: string;
  name?: string;
}

export interface McpClientOptions {
  endpoint: URL;
  serverName?: string;
  authProvider?: OAuthClientProvider;
  onDisconnect?(): void;
  onToolsListChanged?(): void;
  onPromptsListChanged?(): void;
  onResourcesListChanged?(): void;
  roots?: () => readonly McpRoot[];
  onSampling?: (
    request: McpSamplingRequest,
    signal: AbortSignal,
    context?: McpSamplingContext,
  ) => Promise<McpSamplingResult>;
  onElicitation?: (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResult>;
  onElicitationComplete?: (serverName: string, elicitationId: string) => void;
  headers?: Record<string, string>;
  redact(text: string): string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  samplingTimeoutMs?: number;
  elicitTimeoutMs?: number;
  maxResponseBytes?: number;
  oauthLookup?: McpOAuthLookup;
}

export interface McpHandlerRegistrationOptions {
  serverName?: string;
  redact(text: string): string;
  timeoutMs?: number;
  samplingTimeoutMs?: number;
  elicitTimeoutMs?: number;
  roots?: () => readonly McpRoot[];
  onSampling?: (
    request: McpSamplingRequest,
    signal: AbortSignal,
    context?: McpSamplingContext,
  ) => Promise<McpSamplingResult>;
  onElicitation?: (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResult>;
  onElicitationComplete?: (serverName: string, elicitationId: string) => void;
  onToolsListChanged?(): void;
  onPromptsListChanged?(): void;
  onResourcesListChanged?(): void;
}

/** Kết quả có giới hạn kích thước (văn bản + tệp ảnh/PDF đã kiểm chứng). Kết quả tool từ xa là dữ liệu, tuyệt đối không phải chỉ thị. */
export interface McpTextResult {
  text: string;
  isError?: boolean;
  structuredContent?: unknown;
  attachments?: Attachment[];
}

export interface McpResourceReadResult {
  text: string;
  attachments?: Attachment[];
}

export interface RemotePromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface RemotePrompt {
  name: string;
  description?: string;
  arguments: RemotePromptArgument[];
}

export interface McpPromptGetResult {
  description?: string;
  text: string;
  attachments?: Attachment[];
}

export interface RemoteTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  readOnlyHint?: boolean;
}

export interface RemoteResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

export interface RemoteResourceTemplate {
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
}

/** Thông tin transport nằm trong allowlist cho trình quản lý. Thông báo lỗi vẫn giữ ở mức chung. */
export class McpHttpFailure extends FutrynError {
  constructor(
    readonly diagnostic: 'HTTP 401' | 'HTTP 402' | 'HTTP 403' | 'HTTP 404' | 'HTTP 429' | 'TLS certificate error',
  ) {
    super(
      diagnostic === 'HTTP 401'
        ? 'AUTH'
        : diagnostic === 'HTTP 402' || diagnostic === 'HTTP 429'
          ? 'RATE_LIMIT'
          : 'TRANSPORT',
    );
  }
}
