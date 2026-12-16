/** Tiền tố dài nhất của `text` có mã hóa UTF-8 vừa trong `maxBytes`, không bao giờ cắt ngang code point. */
export function fitUtf8Prefix(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.byteLength <= maxBytes) return text;
  let end = Math.max(0, maxBytes);
  // Lùi qua các byte tiếp nối (10xxxxxx) để điểm cắt rơi đúng ranh giới code point.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}
