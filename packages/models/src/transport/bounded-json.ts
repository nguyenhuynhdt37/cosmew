import {CosmewError} from '@cosmew/contracts';
import {normalizeError} from './errors';

export const DEFAULT_MAX_JSON_BYTES = 4 * 1024 * 1024;

/** Đọc body phản hồi JSON UTF-8 có giới hạn, hủy stream bên dưới khi tràn cỡ hoặc bị hủy. */
export async function readBoundedJson(
  response: Response,
  maxBytes = DEFAULT_MAX_JSON_BYTES,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!response.body) throw new CosmewError('PROTOCOL');
  const reader = response.body.getReader();
  const onAbort = () => void reader.cancel().catch(() => {});
  signal?.addEventListener('abort', onAbort, {once: true});
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  let completed = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) {
        completed = true;
        break;
      }
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new CosmewError('PROTOCOL');
      }
      text += decoder.decode(chunk.value, {stream: true});
    }
    text += decoder.decode();
    return JSON.parse(text);
  } catch (error) {
    if (signal?.aborted) throw normalizeError(error, signal);
    if (error instanceof CosmewError) throw error;
    throw new CosmewError('PROTOCOL');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!completed) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
