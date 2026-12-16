/**
 * Phân loại lệnh cho approval policy (ADR 0040), chuyển từ Codex tại
 * openai/codex 090be4df0724cdef5758e6a0934ba557af8b6bbe (đọc 2026-11-17):
 * - `core/src/exec_policy.rs` `commands_for_exec_policy`: script phân tích được thành lệnh đơn giản
 *   (`try_parse_word_only_commands_sequence`) được xét theo từng lệnh con; còn lại là một lệnh
 *   mờ đục;
 * - `shell-command/src/command_safety/is_dangerous_command.rs`: `rm` cưỡng bức, gọi qua `sudo`,
 *   `env`, hành động `trap` và các lệnh literal trong script `bash|zsh|sh -c|-lc`.
 *
 * Kiểm tra nguy hiểm chỉ là gợi ý hiển thị như trong Codex, KHÔNG phải ranh giới bảo mật:
 * ranh giới thật là sandbox (chỉ ghi trong thư mục làm việc, `.git` chỉ đọc, cấm đọc/ghi thư mục
 * trạng thái Cosmew và thông tin xác thực, mạng chỉ đi qua proxy lọc tên miền).
 */

/** Codex `MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH`. */
export const MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH = 8;

/** Các bộ phân tích Tree-sitter do `@cosmew/tools` cung cấp (Codex `bash.rs`); null = không phân tích được. */
export interface ShellParsers {
  /** `try_parse_word_only_commands_sequence`: dạng allowlist; trả null nếu xuất hiện cú pháp khác. */
  plain(script: string): string[][] | null;
  /** `parse_shell_lc_literal_commands` trên script: các từ literal của mọi nút lệnh. */
  literal(script: string): string[][] | null;
}

export type DangerousCommandMatch = 'forced-rm' | 'other';

export interface CommandClassification {
  /**
   * Các lệnh con đã phân tích (Codex `commands_for_exec_policy`), hoặc null khi không phân tích
   * được: khi đó coi là một lệnh mờ đục mà không allow rule nào khớp được.
   */
  commands: string[][] | null;
  dangerous: DangerousCommandMatch | null;
  /** Không thể nạp bộ phân tích: chưa kiểm tra được gì (đóng an toàn — fail closed). */
  parserUnavailable?: boolean;
}

export const commandBasename = (word: string): string => word.split('/').filter(Boolean).at(-1) ?? '';
