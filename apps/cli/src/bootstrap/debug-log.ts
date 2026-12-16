import {appendFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';

/** Mỗi dòng là một đối tượng JSON. Quá trình redact chạy trên dòng đã tuần tự hóa, không chạy trên giá trị thô. */
export interface DebugLog {
  write(kind: string, data: Record<string, unknown>): void;
}

/**
 * `COSMEW_DEBUG_LOG=<absolute file>` ghi nối thêm bản ghi JSONL đã redact về các quyết định tool
 * (cùng loại bản ghi mà dispatcher ghi vào `tool_audit`). Tự tắt khi chưa đặt biến hoặc không phải
 * đường dẫn tuyệt đối. Chỉ dùng cho chẩn đoán: không cấp bất kỳ quyền nào và nuốt lỗi ghi để
 * việc ghi trace không bao giờ làm hỏng tool call.
 */
export function createDebugLog(
  env: Record<string, string | undefined>,
  redact: (text: string) => string,
): DebugLog | undefined {
  const path = env.COSMEW_DEBUG_LOG;
  if (!path || !isAbsolute(path)) return undefined;
  let failed = false;
  return {
    write(kind, data) {
      if (failed) return;
      try {
        const line = redact(JSON.stringify({at: new Date().toISOString(), pid: process.pid, kind, ...data}));
        appendFileSync(path, `${line}\n`, {mode: 0o600});
      } catch {
        failed = true;
      }
    },
  };
}
