import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {
  CreateMessageRequestSchema,
  ElicitationCompleteNotificationSchema,
  ElicitRequestSchema,
  ErrorCode,
  ListRootsRequestSchema,
  McpError,
  PromptListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {FutrynError} from '@cosmew/contracts';
import {parseElicitationRequest} from '../handlers/elicitation-parser';
import {deleteMcpSamplingContext, parseSamplingRequest, setMcpSamplingContext} from '../handlers/sampling-parser';
import {
  MCP_ELICITATION_TIMEOUT_MS,
  McpHandlerError,
  type McpHandlerErrorCode,
  type McpSamplingContext,
} from '../handlers/types';
import {MCP_SAMPLING_TIMEOUT_MS, type McpHandlerRegistrationOptions} from './types';

/** Dựng tập capability của MCP `Client` hoàn toàn dựa trên các handler đã đăng ký tường minh. */
export function buildMcpClientCapabilities(
  options: Pick<McpHandlerRegistrationOptions, 'roots' | 'onSampling' | 'onElicitation'>,
): Record<string, unknown> {
  const capabilities: Record<string, unknown> = {};
  if (options.roots) capabilities.roots = {listChanged: true};
  if (options.onSampling) capabilities.sampling = {};
  if (options.onElicitation) capabilities.elicitation = {form: {applyDefaults: true}, url: {}};
  return capabilities;
}

const MCP_ERROR_CODES: Record<McpHandlerErrorCode, ErrorCode> = {
  invalid_request: ErrorCode.InvalidRequest,
  invalid_params: ErrorCode.InvalidParams,
  request_timeout: ErrorCode.RequestTimeout,
  internal_error: ErrorCode.InternalError,
};

function mapHandlerError(error: McpHandlerError): McpError {
  return new McpError(MCP_ERROR_CODES[error.code], error.message);
}

export function linkAbortSignals(signals: readonly AbortSignal[]): {controller: AbortController; unlink(): void} {
  const controller = new AbortController();
  const forward = function (this: AbortSignal) {
    controller.abort(this.reason);
  };
  for (const sig of signals) {
    if (sig.aborted) {
      controller.abort(sig.reason);
      return {controller, unlink: () => {}};
    }
  }
  for (const sig of signals) sig.addEventListener('abort', forward, {once: true});
  return {
    controller,
    unlink() {
      for (const sig of signals) sig.removeEventListener('abort', forward);
    },
  };
}

/** Theo dõi kích thước byte từng event xuyên qua mọi ranh giới chunk của stream SSE (`text/event-stream`). */
export function createSseEventByteTracker(maxEventBytes: number): (chunk: Uint8Array) => boolean {
  // Trạng thái EOL: 0 = chưa có, 1 = thấy \r, 2 = thấy 1 EOL (\n hoặc \r\n), 3 = thấy 1 EOL + \r
  let eolState = 0;
  let eventBytes = 0;
  return (chunk: Uint8Array): boolean => {
    for (let i = 0; i < chunk.byteLength; i++) {
      const byte = chunk[i]!;
      if (byte === 0x0a) {
        eventBytes++;
        if (eventBytes > maxEventBytes) return false;
        if (eolState === 2 || eolState === 3) {
          eventBytes = 0;
          eolState = 0;
        } else {
          eolState = 2;
        }
      } else if (byte === 0x0d) {
        if (eolState === 3) {
          eventBytes = 1;
          if (eventBytes > maxEventBytes) return false;
          eolState = 1;
        } else {
          eventBytes++;
          if (eventBytes > maxEventBytes) return false;
          if (eolState === 1) {
            eventBytes = 0;
            eolState = 0;
          } else if (eolState === 2) {
            eolState = 3;
          } else {
            eolState = 1;
          }
        }
      } else {
        eventBytes = eolState === 3 ? 1 : eventBytes + 1;
        if (eventBytes > maxEventBytes) return false;
        eolState = 0;
      }
    }
    return true;
  };
}

/** Đăng ký các handler request chủ động từ MCP server tới client và thông báo list-changed trên `client`. */
export function registerMcpClientHandlers(
  client: Client,
  options: McpHandlerRegistrationOptions,
  lifetimeSignal: AbortSignal,
): void {
  const serverName = options.serverName ?? 'mcp';
  if (options.roots) {
    const readRoots = options.roots;
    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: [...readRoots()],
    }));
  }
  if (options.onSampling) {
    const handleSampling = options.onSampling;
    const samplingTimeoutMs = options.samplingTimeoutMs ?? MCP_SAMPLING_TIMEOUT_MS;
    client.setRequestHandler(CreateMessageRequestSchema, async (request, extra) => {
      const parsed = parseSamplingRequest(serverName, request.params, options.redact);
      const {controller, unlink} = linkAbortSignals([lifetimeSignal, extra.signal]);
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let phase: 'initial' | 'approval' | 'execution' = 'initial';
      const clearTimer = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
      const armTimer = () => {
        clearTimer();
        if (controller.signal.aborted) return;
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort(new DOMException('MCP sampling request timed out.', 'TimeoutError'));
        }, samplingTimeoutMs);
        timer.unref?.();
      };
      armTimer();
      const samplingContext: McpSamplingContext = {
        timeoutMs: samplingTimeoutMs,
        beginApproval() {
          if (phase !== 'initial') return;
          phase = 'approval';
          clearTimer();
        },
        beginExecution() {
          if (phase !== 'execution') {
            phase = 'execution';
            armTimer();
          }
          return controller.signal;
        },
      };
      setMcpSamplingContext(parsed, samplingContext);
      if (controller.signal.aborted) {
        clearTimer();
        unlink();
        deleteMcpSamplingContext(parsed);
        throw new McpError(
          timedOut ? ErrorCode.RequestTimeout : ErrorCode.InvalidRequest,
          'MCP sampling request cancelled or timed out.',
        );
      }
      try {
        const result = await handleSampling(parsed, controller.signal, samplingContext);
        return {
          model: result.model,
          role: result.role,
          content: {type: 'text' as const, text: result.text},
          ...(result.stopReason !== undefined ? {stopReason: result.stopReason} : {}),
        };
      } catch (error) {
        if (error instanceof McpError) throw error;
        if (error instanceof McpHandlerError) throw mapHandlerError(error);
        if (timedOut) throw new McpError(ErrorCode.RequestTimeout, 'MCP sampling request timed out.');
        if (lifetimeSignal.aborted || extra.signal.aborted) {
          throw new McpError(ErrorCode.InvalidRequest, 'MCP sampling request was cancelled.');
        }
        if (error instanceof FutrynError && (error.code === 'POLICY' || error.code === 'AUTH')) {
          throw new McpError(ErrorCode.InvalidRequest, 'MCP sampling request is not permitted.');
        }
        throw new McpError(ErrorCode.InternalError, 'MCP sampling failed.');
      } finally {
        clearTimer();
        unlink();
        deleteMcpSamplingContext(parsed);
      }
    });
  }
  if (options.onElicitation) {
    const handleElicitation = options.onElicitation;
    const elicitTimeoutMs = options.elicitTimeoutMs ?? MCP_ELICITATION_TIMEOUT_MS;
    client.setRequestHandler(ElicitRequestSchema, async (request, extra) => {
      const parsed = parseElicitationRequest(serverName, request.params, options.redact);
      const {controller, unlink} = linkAbortSignals([lifetimeSignal, extra.signal]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (!controller.signal.aborted) {
        timer = setTimeout(() => {
          controller.abort(new DOMException('MCP elicitation request timed out.', 'TimeoutError'));
        }, elicitTimeoutMs);
        timer.unref?.();
      }
      if (controller.signal.aborted) {
        if (timer !== undefined) clearTimeout(timer);
        unlink();
        return {action: 'cancel' as const};
      }
      try {
        const result = await handleElicitation(parsed, controller.signal);
        return {
          action: result.action,
          ...(result.content !== undefined ? {content: result.content} : {}),
        };
      } catch (error) {
        if (error instanceof McpError) throw error;
        if (error instanceof McpHandlerError) throw mapHandlerError(error);
        if (controller.signal.aborted) return {action: 'cancel' as const};
        throw new McpError(ErrorCode.InternalError, 'MCP elicitation failed.');
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        unlink();
      }
    });
  }
  if (options.onElicitation || options.onElicitationComplete) {
    client.setNotificationHandler(ElicitationCompleteNotificationSchema, notification => {
      options.onElicitationComplete?.(serverName, notification.params.elicitationId);
    });
  }
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    options.onToolsListChanged?.();
  });
  client.setNotificationHandler(PromptListChangedNotificationSchema, () => {
    options.onPromptsListChanged?.();
  });
  client.setNotificationHandler(ResourceListChangedNotificationSchema, () => {
    options.onResourcesListChanged?.();
  });
}
