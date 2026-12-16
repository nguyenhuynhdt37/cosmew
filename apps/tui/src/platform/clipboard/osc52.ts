/** Giới hạn cầu nối clipboard của host terminal và các hàm trợ giúp OSC 52. Chỉ vùng chọn đã render/redact mới tới module này. */
export const MAX_OSC52_CLIPBOARD_BYTES = 65536;
export const MAX_NATIVE_CLIPBOARD_BYTES = 4 * 1024 * 1024;

export function encodeOsc52Sequence(text: string): string | undefined {
  const bytes = Buffer.byteLength(text);
  if (!text || bytes > MAX_OSC52_CLIPBOARD_BYTES) return undefined;
  return `\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`;
}

/** Ưu tiên trình ghi native của host; OSC 52 là phương án fallback cho kết nối từ xa hoặc host không hỗ trợ. */
export async function deliverClipboard(
  sequence: string,
  terminal: (sequence: string) => void,
  native?: (text: string) => Promise<boolean>,
): Promise<void> {
  const match = /^\x1b\]52;c;([A-Za-z0-9+/]*={0,2})\x07$/.exec(sequence);
  if (!match || sequence.length > 87400) return;
  const bytes = Buffer.from(match[1]!, 'base64');
  if (!bytes.length || bytes.length > MAX_OSC52_CLIPBOARD_BYTES) return;
  try {
    if (native && (await native(bytes.toString('utf8')))) return;
  } catch {
    /* Fallback về phía terminal. */
  }
  terminal(sequence);
}
