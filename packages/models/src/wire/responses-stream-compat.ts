export interface ResponsesCompatFallbackState {
  responseId?: string;
  createdAt?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const VALID_FUNCTION_CALL_STATUSES = new Set(['in_progress', 'completed', 'incomplete']);

/** Kiểm tra xem yêu cầu fetch có phải POST gửi tới endpoint `/responses` hay không. */
export function isResponsesPostRequest(url: string | URL | Request, init: RequestInit | undefined): boolean {
  const method = (init?.method ?? (url instanceof Request ? url.method : 'GET')).toUpperCase();
  if (method !== 'POST') return false;
  const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
  try {
    const pathname = new URL(rawUrl, 'http://localhost').pathname.replace(/\/+$/, '');
    return pathname.endsWith('/responses');
  } catch {
    return false;
  }
}

/** Trích xuất trường `model` từ JSON body của yêu cầu Responses, dự phòng bằng `fallbackModel`. */
export function extractResponsesRequestModel(body: RequestInit['body'], fallbackModel?: string): string {
  if (typeof body === 'string') {
    try {
      const parsed: unknown = JSON.parse(body);
      if (isPlainObject(parsed) && typeof parsed.model === 'string' && parsed.model.trim().length > 0) {
        return parsed.model;
      }
    } catch {
      // Giữ model dự phòng nếu body không phải JSON hợp lệ.
    }
  }
  return fallbackModel ?? '';
}

/**
 * Bổ sung các trường bắt buộc mà một số custom Responses gateway (9Router, LiteLLM, OpenRouter)
 * bỏ sót trong chunk SSE nhưng schema nghiêm ngặt của `@ai-sdk/openai` bắt buộc phải có.
 * Giữ nguyên mọi chunk hợp lệ hoặc lỗi protocol thực sự mà không biến đổi thừa.
 */
export function normalizeResponsesSsePayload(
  data: string,
  fallbackModel: string,
  fallbackState: {responseId?: string; createdAt?: number},
): string {
  const trimmed = data.trim();
  if (!trimmed || trimmed === '[DONE]' || !trimmed.startsWith('{')) return data;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return data;
  }
  if (!isPlainObject(parsed)) return data;

  const type = parsed.type;
  if ((type === 'response.created' || type === 'response.in_progress') && isPlainObject(parsed.response)) {
    const response = parsed.response;
    let mutated = false;

    if (typeof response.id === 'string' && response.id.length > 0) {
      fallbackState.responseId = response.id;
    } else {
      const nextId = fallbackState.responseId ?? `resp_${crypto.randomUUID()}`;
      if (nextId.length > 0) {
        fallbackState.responseId = nextId;
        response.id = nextId;
        mutated = true;
      }
    }

    if (typeof response.created_at === 'number' && Number.isFinite(response.created_at)) {
      fallbackState.createdAt = response.created_at;
    } else {
      fallbackState.createdAt ??= Math.floor(Date.now() / 1000);
      response.created_at = fallbackState.createdAt;
      mutated = true;
    }

    if ((typeof response.model !== 'string' || !response.model.trim()) && fallbackModel.trim().length > 0) {
      response.model = fallbackModel;
      mutated = true;
    }

    return mutated ? JSON.stringify(parsed) : data;
  }

  if (type === 'response.output_item.done' && isPlainObject(parsed.item)) {
    const item = parsed.item;
    const needsFunctionStatus =
      item.type === 'function_call' &&
      (typeof item.status !== 'string' || !VALID_FUNCTION_CALL_STATUSES.has(item.status));
    const needsCustomToolStatus = item.type === 'custom_tool_call' && item.status !== 'completed';
    if (needsFunctionStatus || needsCustomToolStatus) {
      item.status = 'completed';
      return JSON.stringify(parsed);
    }
  }

  return data;
}

/** Hàm thuần chuẩn hóa một payload JSON `data:` của Responses SSE theo `requestedModel` và `fallbackResponseId`. */
export function normalizeResponsesSseData(
  jsonText: string,
  requestedModel: string,
  fallbackResponseId: string,
): string {
  return normalizeResponsesSsePayload(jsonText, requestedModel, {responseId: fallbackResponseId});
}

function normalizeSseLine(line: string, fallbackModel: string, fallbackState: ResponsesCompatFallbackState): string {
  const hasCr = line.endsWith('\r');
  const content = hasCr ? line.slice(0, -1) : line;
  if (!content.startsWith('data:')) return line;

  const afterColon = content.slice(5);
  const hasLeadingSpace = afterColon.startsWith(' ');
  const payload = hasLeadingSpace ? afterColon.slice(1) : afterColon;
  const normalized = normalizeResponsesSsePayload(payload, fallbackModel, fallbackState);
  if (normalized === payload) return line;

  return `${hasLeadingSpace ? 'data: ' : 'data:'}${normalized}${hasCr ? '\r' : ''}`;
}

/**
 * Bọc luồng `text/event-stream` của custom Responses gateway theo từng dòng (không gom toàn bộ body)
 * để chuẩn hóa các chunk SSE bị thiếu trường bắt buộc mà vẫn giữ nguyên TTFT streaming.
 */
export function wrapResponsesCompatResponse(response: Response, fallbackModel: string): Response {
  if (!response.ok || !response.body) return response;
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('text/event-stream')) return response;

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const fallbackState: ResponsesCompatFallbackState = {};
  let buffer = '';

  const transformed = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, {stream: true});
        let out = '';
        let start = 0;
        while (true) {
          const newlineIndex = buffer.indexOf('\n', start);
          if (newlineIndex === -1) break;
          const line = buffer.slice(start, newlineIndex);
          out += `${normalizeSseLine(line, fallbackModel, fallbackState)}\n`;
          start = newlineIndex + 1;
        }
        if (start > 0) buffer = buffer.slice(start);
        if (out.length > 0) controller.enqueue(encoder.encode(out));
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer.length > 0) {
          controller.enqueue(encoder.encode(normalizeSseLine(buffer, fallbackModel, fallbackState)));
          buffer = '';
        }
      },
    }),
  );

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(transformed, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Áp dụng lớp tương thích SSE nếu đây là phản hồi cho yêu cầu POST `/responses`. */
export function maybeWrapResponsesCompatResponse(
  response: Response,
  url: string | URL | Request,
  init: RequestInit | undefined,
  body: RequestInit['body'],
  fallbackModel?: string,
): Response {
  if (!isResponsesPostRequest(url, init)) return response;
  return wrapResponsesCompatResponse(response, extractResponsesRequestModel(body, fallbackModel));
}
