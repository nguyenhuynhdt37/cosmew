import type {WorkspaceDiffBase} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import type {Application} from '../../bootstrap/startup';

export type WebPermissionMode = 'default' | 'acceptEdits' | 'plan';
export const WEB_PERMISSION_MODES: readonly WebPermissionMode[] = ['default', 'acceptEdits', 'plan'];
export const WEB_SESSION_COOKIE_NAME = '__cosmew_web_session' as const;

export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_ATTACHMENT_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_ATTACHMENT_BODY_BYTES = 3 * 1024 * 1024;
export const MAX_SESSION_MESSAGES_BYTES = 512 * 1024;
export const MAX_PROMPT_CHARS = 100_000;
export const MAX_SSE_CLIENTS = 16;
export const MAX_SESSION_COOKIES = 32;
export const SSE_RING_BUFFER_SIZE = 256;
export const SSE_BACKPRESSURE_LIMIT = -64;
export const MAX_DIFF_FILES = 200;
export const MAX_DIFF_CHARS = 256 * 1024;
export const MAX_TOOL_SUMMARY_CHARS = 4096;
export const MAX_REASONING_SUMMARY_CHARS = 16_384;
export const MAX_DIFF_PREVIEW_CHARS = 16_384;
export const DEFAULT_HEARTBEAT_MS = 15_000;
export const LOOPBACK_HOST = '127.0.0.1' as const;

export const DIFF_BASES = new Set<WorkspaceDiffBase>(['session', 'uncommitted', 'branch']);
export const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const);
export type AllowedImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface WebCompanionOptions {
  workspace: string;
  port?: number;
  permissionMode?: WebPermissionMode;
  signal?: AbortSignal;
  /** Ghi đè chỉ dùng trong test để xác minh bearer token có tính tất định. */
  token?: string;
  /** Chu kỳ gửi nhịp tim SSE ping tính bằng mili giây. */
  heartbeatMs?: number;
  /** Điểm chèn cho test để tiêm SDK client đã cấu hình sẵn. */
  client?: CosmewClient;
}

export interface WebCompanionHandle {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  readonly token: string;
  readonly url: string;
  readonly origin: string;
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type SseClient = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  close: () => void;
  closed: boolean;
};

export type SseBufferedEvent = {
  id: number;
  event: string;
  frame: Uint8Array;
};

export type ActiveTurn = {
  controller: AbortController;
  done: Promise<void>;
};

export type SerializedSessionMessage = {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  state?: 'pending' | 'committed' | 'interrupted';
  revision?: number;
  reasoning?: string;
  toolCalls?: {id: string; name: string; inputPreview: string}[];
  toolResults?: {callId: string; name: string; content: string}[];
  toolCallId?: string;
  toolName?: string;
};

export type BroadcastOptions = {
  replayable?: boolean;
};

export interface ServerMutableState {
  activeTurn: ActiveTurn | undefined;
  turnStarting: boolean;
  opInFlight: boolean;
  closing: boolean;
  selectedMode: WebPermissionMode | undefined;
}

export interface WebCompanionContext {
  readonly app: Application;
  readonly client: CosmewClient;
  readonly workspace: string;
  readonly rawWorkspaceOption: string;
  readonly token: string;
  readonly lifecycle: AbortController;
  readonly activeSessionCookies: Set<string>;
  readonly state: ServerMutableState;
  readonly redact: (value: string) => string;
  readonly isBusy: () => boolean;
  readonly enforceSafeMode: () => void;
  readonly buildStatus: () => Record<string, unknown>;
  readonly cancelPendingPlan: () => boolean;
  readonly broadcast: (event: string, payload: unknown, opts?: BroadcastOptions) => void;
  readonly clearPermissionExpiry: (approvalId: string) => void;
  readonly jsonResponse: (status: number, body: unknown, extraHeaders?: Record<string, string>) => Response;
  readonly jsonError: (status: number, message: string, extraHeaders?: Record<string, string>) => Response;
}
