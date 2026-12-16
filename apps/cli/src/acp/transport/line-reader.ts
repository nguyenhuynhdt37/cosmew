import type {Readable} from 'node:stream';
import {MAX_LINE_BYTES, object, RpcError, type ObjectValue, type RpcId} from './errors';

export type ParsedRpcFrame = {ok: true; message: ObjectValue} | {ok: false; id: RpcId; error: RpcError};

export function isBlankBuffer(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i++) {
    const byte = buf[i]!;
    if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0d && byte !== 0x0a) return false;
  }
  return true;
}

function appendFrameSlice(frame: Buffer, bytes: number, data: Buffer, start: number, end: number): Buffer {
  const size = bytes + end - start;
  if (size > MAX_LINE_BYTES) return frame;
  let target = frame;
  if (size > target.length) {
    target = Buffer.allocUnsafe(Math.min(MAX_LINE_BYTES, Math.max(size, target.length * 2)));
    frame.copy(target, 0, 0, bytes);
  }
  data.copy(target, bytes, start, end);
  return target;
}

/** Đếm byte trước khi giải mã. Bỏ qua frame quá kích thước cho tới ký tự xuống dòng rồi tiếp tục. */
export async function* readLines(input: Readable): AsyncGenerator<Buffer | undefined> {
  let frame: Buffer = Buffer.alloc(4096);
  let bytes = 0;
  for await (const chunk of input) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    while (start < data.length) {
      const newline = data.indexOf(10, start);
      const end = newline === -1 ? data.length : newline;
      const size = bytes + end - start;
      frame = appendFrameSlice(frame, bytes, data, start, end);
      bytes = Math.min(size, MAX_LINE_BYTES + 1);
      if (newline === -1) break;
      yield bytes > MAX_LINE_BYTES ? undefined : frame.subarray(0, bytes);
      bytes = 0;
      start = end + 1;
    }
  }
  if (bytes) yield bytes > MAX_LINE_BYTES ? undefined : frame.subarray(0, bytes);
}

export function parseRpcFrame(
  line: Buffer | undefined,
  decoder: TextDecoder,
  redact: (text: string) => string,
): ParsedRpcFrame {
  let value: unknown;
  try {
    if (!line) throw new Error();
    value = JSON.parse(decoder.decode(line));
  } catch {
    return {ok: false, id: null, error: new RpcError(-32700, 'Malformed or oversized JSON-RPC message')};
  }
  const message = object(value);
  const id = message?.id;
  const validId =
    id === null ||
    (typeof id === 'number' && Number.isSafeInteger(id)) ||
    (typeof id === 'string' && id.length <= 1024 && redact(id) === id);
  const invalidStructure =
    !message ||
    message.jsonrpc !== '2.0' ||
    (Object.hasOwn(message, 'id') && !validId) ||
    (Object.hasOwn(message, 'method') && typeof message.method !== 'string') ||
    (!Object.hasOwn(message, 'method') &&
      !(validId && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))));
  if (invalidStructure) {
    return {ok: false, id: validId ? (id as RpcId) : null, error: new RpcError(-32600, 'Invalid JSON-RPC request')};
  }
  return {ok: true, message};
}
