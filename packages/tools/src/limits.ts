/** Các giới hạn dùng chung cho nhóm tool chỉ đọc (ADR 0017; căn khớp tài liệu giới hạn của OpenCode). */
export const LIMITS = {
  readLines: 2000,
  readOutputBytes: 50 * 1024,
  lineChars: 2000,
  readFileBytes: 8 * 1024 * 1024,
  results: 100,
  /** Kích thước trang grep tối đa (head_limit) và cửa sổ ngữ cảnh (ADR 0038). */
  grepEntries: 2000,
  grepContext: 20,
  searchFileBytes: 1024 * 1024,
  patternChars: 500,
  deadlineMs: 30000,
} as const;

/** Cắt văn bản theo ngân sách byte UTF-8 mà không làm đứt gãy ký tự. */
export function clipBytes(text: string, maxBytes: number): {text: string; clipped: boolean} {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.byteLength <= maxBytes) return {text, clipped: false};
  return {text: new TextDecoder().decode(bytes.subarray(0, maxBytes)).replace(/�$/, ''), clipped: true};
}
