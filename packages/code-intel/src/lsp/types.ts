import {FutrynError, type ServiceProcess} from '@cosmew/contracts';
import type {ResolvedPath, WorkspaceRoot} from '@cosmew/workspace';

export interface LspDiagnostic {
  range: {start: {line: number; character: number}; end: {line: number; character: number}};
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

/** Thời gian chờ phát hành chẩn đoán (OpenCode v1 debounce 150 ms) và mức trần (kế hoạch: tối đa 3 giây). */
export const DIAGNOSTIC_DEBOUNCE_MS = 150;
export const DIAGNOSTIC_WAIT_MS = 3_000;

/**
 * Các language server Cosmew có thể dùng (ADR 0043, ADR 0124): preset tích hợp cùng các server
 * người dùng khai báo thêm trong `~/.cosmew/config.toml` `[lsp.<id>]`. Không tải hay cài đặt gì:
 * server lấy từ `node_modules/.bin` của dự án (JS/TS/Python) hoặc chương trình tuyệt đối trên PATH
 * nằm ngoài workspace, và luôn chạy trong command sandbox (chỉ đọc, không có mạng).
 */
export interface ServerSpec {
  id: string;
  extensions: string[];
  /** Các tệp đánh dấu thư mục gốc dự án, ưu tiên gần nhất trước. */
  roots: string[];
  /** Giá trị languageId của LSP theo từng phần mở rộng tệp. */
  languageId(extension: string): string;
  /** Các dòng lệnh ứng viên theo thứ tự ưu tiên; `bin:` = node_modules/.bin của dự án, `path:` = PATH. */
  commands(rootAbsolute: string, workspaceRoot: string, workingRoot?: string): string[][];
  /** Hướng dẫn cài đặt, hiển thị khi không tìm thấy server. */
  install: string;
}

/** Mục cấu hình LSP server tùy chỉnh cấp người dùng khai báo dưới `[lsp.<id>]` trong `~/.cosmew/config.toml` (ADR 0124). */
export interface CustomLspServerConfig {
  id: string;
  extensions: string[];
  roots: string[];
  command: string;
  args: string[];
  languageId?: string;
}

/** Khởi chạy tiến trình server bên trong command sandbox; ném lỗi khi không có sandbox. */
export type LspLauncher = (argv: string[], cwd: string) => ServiceProcess;

/** Hạn mức khởi động lại mỗi server (kế hoạch W4), trần kích thước đồng bộ, thời gian chờ thử lại và tự tắt sau 10 phút nhàn rỗi. */
export const LSP_LIMITS = {
  maxRestarts: 3,
  restartBaseMs: 250,
  idleMs: 10 * 60_000,
  maxErrorsPerFile: 20,
  maxSyncFileBytes: 8 * 1024 * 1024,
  failedCooldownMs: 30_000,
} as const;

export type LspStatus =
  | {ok: true; spec: ServerSpec; root: string}
  | {ok: false; reason: 'no-server-for-language' | 'not-installed' | 'unavailable' | 'crashed'; message: string};

export interface LspManagerOptions {
  workspace: WorkspaceRoot;
  /** Bằng undefined khi host không có command sandbox: lúc đó LSP không khả dụng. */
  launch?: LspLauncher;
  available?: () => boolean;
  servers?: readonly ServerSpec[];
  idleMs?: number;
  /** Thời gian backoff cơ sở khi khởi động lại/thử khởi động; mặc định là `LSP_LIMITS.restartBaseMs`. */
  restartBaseMs?: number;
  /** Thời gian chờ trước khi thử lại sau khi hết hạn mức khởi động lại/khởi động; mặc định là `LSP_LIMITS.failedCooldownMs`. */
  failedCooldownMs?: number;
  /** Hạn chót của yêu cầu; mặc định là 10 giây. */
  requestTimeoutMs?: number;
  /** Đánh giá lại policy đọc trước khi đồng bộ nền; nếu không truyền sẽ tắt việc đọc nền. */
  canRead?(file: ResolvedPath): boolean;
}

/** Thông điệp dễ đọc cho người/model khi xảy ra lỗi LSP. */
export function lspFailureMessage(error: unknown): string | undefined {
  return (error as {lspMessage?: string} | undefined)?.lspMessage;
}

export function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export function diffNewErrors(
  after: readonly LspDiagnostic[],
  before: readonly LspDiagnostic[] | undefined,
): {errors: LspDiagnostic[]; more: number} {
  const key = (d: LspDiagnostic) => JSON.stringify([d.message, d.source ?? '', d.code ?? '']);
  const old = new Map<string, number>();
  for (const d of before ?? []) old.set(key(d), (old.get(key(d)) ?? 0) + 1);
  const fresh: LspDiagnostic[] = [];
  for (const d of after.filter(d => (d.severity ?? 1) === 1)) {
    const count = old.get(key(d)) ?? 0;
    if (count > 0) old.set(key(d), count - 1);
    else fresh.push(d);
  }
  return {
    errors: fresh.slice(0, LSP_LIMITS.maxErrorsPerFile),
    more: Math.max(0, fresh.length - LSP_LIMITS.maxErrorsPerFile),
  };
}
