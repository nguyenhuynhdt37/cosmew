import type {OAuthClientProvider} from '@modelcontextprotocol/sdk/client/auth.js';
import type {Attachment} from '@cosmew/contracts';
import type {McpPromptGetResult, McpResourceReadResult, McpRoot, RemotePromptArgument} from '../client/types';
import type {McpServerSpec} from '../config/config';
import type {
  McpElicitationRequest,
  McpElicitationResult,
  McpSamplingContext,
  McpSamplingRequest,
  McpSamplingResult,
} from '../handlers/types';

export type McpToolCallResult = string | {text: string; isError?: boolean; attachments?: Attachment[]};

/** Thông tin `cosmew mcp` và `/mcp` được phép hiển thị. Không lộ lệnh, đối số, biến môi trường, URL hay header. */
export interface McpServerStatus {
  name: string;
  transport: 'stdio' | 'http';
  state: 'stopped' | 'connecting' | 'reconnecting' | 'connected' | 'needs-auth' | 'failed' | 'disabled';
  tools: number;
  prompts?: number;
  error?: string;
}

export interface McpPromptRecord {
  qualifiedName: string;
  server: string;
  name: string;
  description?: string;
  arguments: RemotePromptArgument[];
  identity?: string;
}

export interface McpToolRecord {
  configurationOrigin?: McpServerSpec['configurationOrigin'];
  /** `mcp__server__tool`, vừa là mục tiêu rule quyền vừa là tên tool hiển thị cho model. */
  name: string;
  server: string;
  tool: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint?: boolean;
  identity?: string;
}

export interface McpResourceItem {
  server: string;
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

export interface McpResourceTemplateItem {
  server: string;
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpSnapshot {
  configPath: string;
  servers: McpServerStatus[];
  problems: string[];
}

export interface McpHubOptions {
  redact(text: string): string;
  configPath: string;
  problems?: string[];
  timeoutMs?: number;
  samplingTimeoutMs?: number;
  elicitTimeoutMs?: number;
  fetch?: typeof fetch;
  resolveSpec?(spec: McpServerSpec): Promise<McpServerSpec>;
  authProvider?(spec: Extract<McpServerSpec, {transport: 'http'}>): OAuthClientProvider | undefined;
  onDisconnect?(): void;
  onStatusChange?(): void;
  /** Được gọi khi danh mục tool của server thay đổi động qua `notifications/tools/list_changed`. */
  onToolsChanged?(): void;
  roots?: () => readonly McpRoot[];
  onSampling?: (
    request: McpSamplingRequest,
    signal: AbortSignal,
    context?: McpSamplingContext,
  ) => Promise<McpSamplingResult>;
  onElicitation?: (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResult>;
  onElicitationComplete?: (serverName: string, elicitationId: string) => void;
  warnings?: string[];
}

export interface InternalConnectOptions extends McpHubOptions {
  onToolsListChanged?(): void;
  onPromptsListChanged?(): void;
  onResourcesListChanged?(): void;
}

export interface LiveServer {
  status: McpServerStatus;
  tools: McpToolRecord[];
  prompts: McpPromptRecord[];
  call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolCallResult>;
  listResources(signal?: AbortSignal): Promise<readonly McpResourceItem[]>;
  listResourceTemplates(signal?: AbortSignal): Promise<readonly McpResourceTemplateItem[]>;
  readResource(uri: string, signal?: AbortSignal): Promise<string | McpResourceReadResult>;
  getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<McpPromptGetResult>;
  refreshTools(signal?: AbortSignal): Promise<McpToolRecord[]>;
  refreshPrompts(signal?: AbortSignal): Promise<McpPromptRecord[]>;
  notifyRootsChanged(): Promise<void>;
  close(): Promise<void>;
}

export interface DebouncedRefreshState {
  refreshing: boolean;
  pending: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export interface ServerEntry {
  identity: string;
  spec: McpServerSpec;
  enabled: boolean;
  generation: number;
  toolsEpoch: number;
  status: McpServerStatus;
  lifetime?: AbortController;
  live?: LiveServer;
  pending?: Promise<void>;
  stopping?: Promise<void>;
  autoReconnectAfter?: number;
  toolsRefresh?: DebouncedRefreshState;
  promptsRefresh?: DebouncedRefreshState;
  warnings: string[];
}

export class StdioStartupError extends Error {}

const MAX_SERVER_WARNINGS = 64;

export function pushUniqueServerWarning(warnings: string[], message: string): void {
  if (warnings.length >= MAX_SERVER_WARNINGS || warnings.includes(message)) return;
  warnings.push(message);
}

export function createDebouncedRefresh(
  delayMs: number,
  isCurrent: () => boolean,
  state: DebouncedRefreshState,
  run: () => Promise<boolean>,
): () => void {
  const schedule = (): void => {
    if (!isCurrent()) return;
    if (state.refreshing) {
      state.pending = true;
      return;
    }
    if (state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (!isCurrent()) return;
      if (state.refreshing) {
        state.pending = true;
        return;
      }
      state.refreshing = true;
      state.pending = false;
      void (async () => {
        let shouldReschedule = false;
        try {
          const ok = await run();
          shouldReschedule = ok && state.pending && isCurrent();
        } catch {
          /* Giữ nguyên session đang kết nối khi làm mới động thất bại. */
        } finally {
          state.refreshing = false;
          state.pending = false;
          if (shouldReschedule) schedule();
        }
      })();
    }, delayMs);
    state.timer.unref?.();
  };
  return schedule;
}
