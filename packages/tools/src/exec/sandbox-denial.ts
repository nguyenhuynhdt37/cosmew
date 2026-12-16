/**
 * Bản chuyển từ `is_likely_sandbox_denied` của Codex (sandboxing/src/denial.rs, ghim tại 75fc67e8).
 *
 * Không có cách tất định để biết lệnh lỗi do sandbox, nên đây là phép đoán heuristic:
 * mã thoát lỗi kèm thông báo từ chối điển hình. Nó chỉ gắn nhãn kết quả,
 * không bao giờ là lý do để chạy lại lệnh.
 */
const QUICK_REJECT_EXIT_CODES = [2, 126, 127];

const DENIAL_KEYWORDS = [
  'operation not permitted',
  'permission denied',
  'read-only file system',
  'device or resource busy',
  // Bổ sung của Cosmew: bubblewrap gắn `/tmp` riêng (ADR 0189), nên thư mục làm việc nằm ngoài
  // các điểm gắn của sandbox sẽ không tồn tại bên trong và bwrap lỗi trước khi lệnh kịp chạy.
  "bwrap: can't chdir to",
];

export function likelySandboxDenied(exitCode: number | null, output: string): boolean {
  if (exitCode === null || exitCode === 0) return false;
  if (QUICK_REJECT_EXIT_CODES.includes(exitCode)) return false;

  const lower = output.toLowerCase();
  return DENIAL_KEYWORDS.some(keyword => lower.includes(keyword));
}
