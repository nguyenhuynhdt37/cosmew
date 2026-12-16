import {z} from 'zod';

export const desktopNotificationKindSchema = z.enum([
  'approval_needed',
  'input_needed',
  'turn_completed',
  'turn_failed',
]);
export type DesktopNotificationKind = z.infer<typeof desktopNotificationKindSchema>;

export const desktopNotificationSchema = z.strictObject({
  /** Khóa khử trùng lặp ổn định ở backend, ví dụ `approval:<id>` hoặc `turn:<id>:completed`. */
  id: z.string().min(1),
  kind: desktopNotificationKindSchema,
  /** Rỗng với các prompt cấp workspace phát sinh trước khi có session. */
  sessionId: z.string(),
  workspaceName: z.string().min(1).max(40),
  title: z.string().min(1).max(80),
  body: z.string().max(180),
  createdAt: z.string().datetime(),
});
export type DesktopNotificationEvent = z.infer<typeof desktopNotificationSchema>;

/** Xóa các chuỗi điều khiển terminal trước khi lọc từng ký tự điều khiển đơn lẻ. */
export function sanitizeNotificationText(text: string, maxLen: number): string {
  return (
    text
      // Chuỗi OSC kết thúc bằng BEL hoặc ST. Cũng loại bỏ các chuỗi chưa đóng.
      .replace(/(?:\x1b\]|\x9d)(?:(?!\x1b\\)[^\x07\x9c])*(?:\x07|\x1b\\|\x9c|$)/gu, '')
      // Các chuỗi DCS, SOS, PM và APC kết thúc bằng ST.
      .replace(/(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])(?:(?!\x1b\\)[^\x9c])*(?:\x1b\\|\x9c|$)/gu, '')
      .replace(/(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*(?:[\x40-\x7e]|$)|\x1b[\x20-\x2f]*[\x30-\x7e]/gu, '')
      .replace(/[\t\n\v\f\r]/gu, ' ')
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, maxLen)
      .replace(/[\ud800-\udbff]$/u, '')
      .trimEnd()
  );
}
