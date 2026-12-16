import {FutrynError} from '@cosmew/contracts';
import {McpHttpFailure} from '../client/types';
import type {McpServerSpec} from '../config/config';
import {MissingMcpValue} from '../config/config-values';
import {
  createDebouncedRefresh,
  StdioStartupError,
  type DebouncedRefreshState,
  type InternalConnectOptions,
  type McpHubOptions,
  type McpServerStatus,
  type ServerEntry,
} from './types';

const AUTO_RECONNECT_COOLDOWN_MS = 30_000;
const LIST_CHANGED_DEBOUNCE_MS = 75;

export function createServerEntry(spec: McpServerSpec): ServerEntry {
  const enabled = spec.enabled !== false;
  return {
    identity: crypto.randomUUID(),
    spec: structuredClone(spec),
    enabled,
    generation: 0,
    toolsEpoch: 0,
    warnings: [],
    status: {name: spec.name, transport: spec.transport, state: enabled ? 'stopped' : 'disabled', tools: 0},
  };
}

export async function stopServerEntry(entry: ServerEntry, onStatusChange?: () => void): Promise<void> {
  entry.generation++;
  entry.lifetime?.abort();
  if (entry.toolsRefresh?.timer) clearTimeout(entry.toolsRefresh.timer);
  if (entry.promptsRefresh?.timer) clearTimeout(entry.promptsRefresh.timer);
  entry.toolsRefresh = undefined;
  entry.promptsRefresh = undefined;
  const live = entry.live;
  const pending = entry.pending;
  entry.live = undefined;
  entry.pending = undefined;
  entry.status = {...entry.status, state: entry.enabled ? 'stopped' : 'disabled', tools: 0, error: undefined};
  onStatusChange?.();
  const stopping = Promise.allSettled([entry.stopping, live?.close(), pending]).then(() => undefined);
  entry.stopping = stopping;
  await stopping;
  if (entry.stopping === stopping) entry.stopping = undefined;
}

export function buildServerConnectOptions(params: {
  entry: ServerEntry;
  hubOptions: McpHubOptions;
  lifetime: AbortController;
  isCurrent: () => boolean;
  onReconnect: () => void;
}): InternalConnectOptions {
  const {entry, hubOptions, lifetime, isCurrent, onReconnect} = params;
  const isLiveCurrent = () => isCurrent() && Boolean(entry.live);
  const toolsRefreshState: DebouncedRefreshState = {refreshing: false, pending: false};
  const promptsRefreshState: DebouncedRefreshState = {refreshing: false, pending: false};
  entry.toolsRefresh = toolsRefreshState;
  entry.promptsRefresh = promptsRefreshState;

  return {
    ...hubOptions,
    warnings: entry.warnings,
    onDisconnect: () => {
      if (!isCurrent()) return;
      const live = entry.live;
      const now = performance.now();
      const recover = live && now >= (entry.autoReconnectAfter ?? 0);
      entry.live = undefined;
      entry.status = {
        ...entry.status,
        state: recover ? 'reconnecting' : 'failed',
        tools: 0,
        prompts: 0,
        error: 'connection closed',
      };
      lifetime.abort();
      if (live) {
        // Đăng ký cũ mất hiệu lực ngay lập tức. Chỉ chạy bước khám phá trên
        // kết nối mới, độc lập với signal của yêu cầu bị ngắt.
        if (recover) entry.autoReconnectAfter = now + AUTO_RECONNECT_COOLDOWN_MS;
        const stopping = Promise.allSettled([entry.stopping, live.close()]).then(() => undefined);
        entry.stopping = stopping;
        void stopping.then(() => {
          if (entry.stopping !== stopping) return;
          entry.stopping = undefined;
          if (recover && isCurrent()) onReconnect();
        });
      }
      hubOptions.onStatusChange?.();
    },
    onToolsListChanged: createDebouncedRefresh(LIST_CHANGED_DEBOUNCE_MS, isLiveCurrent, toolsRefreshState, async () => {
      const live = entry.live!;
      const previousSignature = JSON.stringify(live.tools);
      const nextTools = await live.refreshTools(entry.lifetime?.signal);
      if (!isLiveCurrent()) return false;
      entry.live!.tools = nextTools;
      entry.status = {...entry.status, tools: nextTools.length};
      if (JSON.stringify(nextTools) !== previousSignature) {
        // Tăng toolsEpoch để mọi phê duyệt đang chờ gắn với danh mục tool cũ đều bị vô hiệu (bảo vệ TOCTOU).
        entry.toolsEpoch++;
        hubOptions.onToolsChanged?.();
      }
      hubOptions.onStatusChange?.();
      return true;
    }),
    onPromptsListChanged: createDebouncedRefresh(
      LIST_CHANGED_DEBOUNCE_MS,
      isLiveCurrent,
      promptsRefreshState,
      async () => {
        const live = entry.live!;
        const nextPrompts = await live.refreshPrompts(entry.lifetime?.signal);
        if (!isLiveCurrent()) return false;
        entry.live!.prompts = nextPrompts;
        entry.status = {...entry.status, prompts: nextPrompts.length};
        hubOptions.onStatusChange?.();
        return true;
      },
    ),
    onResourcesListChanged: () => {
      if (isCurrent()) hubOptions.onStatusChange?.();
    },
  };
}

export function mapStartErrorStatus(params: {
  status: McpServerStatus;
  error: unknown;
  redact: (text: string) => string;
  cancelled: boolean;
}): McpServerStatus {
  const {status, error, redact, cancelled} = params;
  const state: McpServerStatus['state'] =
    error instanceof FutrynError && error.code === 'AUTH' ? 'needs-auth' : 'failed';
  let message: string;
  if (error instanceof MissingMcpValue || error instanceof StdioStartupError) {
    message = redact(error.message);
  } else if (error instanceof McpHttpFailure) {
    message = error.diagnostic;
  } else if (error instanceof FutrynError && error.code === 'AUTH') {
    message = 'authentication required';
  } else if (error instanceof FutrynError && error.code === 'TIMEOUT') {
    message = 'timed out';
  } else if (error instanceof FutrynError && error.code === 'PROTOCOL') {
    message = 'protocol error';
  } else {
    message = cancelled ? 'cancelled' : 'failed to start';
  }
  return {...status, state, tools: 0, error: message};
}
