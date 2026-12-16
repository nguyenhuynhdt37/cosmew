export interface QuotedToken {
  value: string;
  start: number;
  nextIndex: number;
}

/**
 * Đọc một token đối số phân tách bằng khoảng trắng từ vị trí `startIndex` trở đi, hỗ trợ
 * dấu nháy đơn/nháy kép và ký tự thoát bằng dấu gạch chéo ngược bên trong chuỗi trích dẫn.
 */
export function readQuotedToken(raw: string, startIndex: number): QuotedToken | undefined {
  let index = startIndex;
  const len = raw.length;
  while (index < len && /\s/.test(raw[index]!)) index++;
  if (index >= len) return undefined;

  const start = index;
  const ch = raw[index]!;
  if (ch === '"' || ch === "'") {
    const quote = ch;
    index++;
    let value = '';
    while (index < len && raw[index] !== quote) {
      if (raw[index] === '\\' && index + 1 < len) {
        value += raw[index + 1]!;
        index += 2;
      } else {
        value += raw[index]!;
        index++;
      }
    }
    if (index < len && raw[index] === quote) index++;
    return {value, start, nextIndex: index};
  }

  while (index < len && !/\s/.test(raw[index]!)) index++;
  return {value: raw.slice(start, index), start, nextIndex: index};
}

/** Tách toàn bộ đối số phân tách bằng khoảng trắng / dấu nháy và ghi nhận vị trí bắt đầu của từng token. */
export function tokenizeQuotedArgs(raw: string): QuotedToken[] {
  const out: QuotedToken[] = [];
  let index = 0;
  while (index < raw.length) {
    const token = readQuotedToken(raw, index);
    if (!token) break;
    out.push(token);
    index = token.nextIndex;
  }
  return out;
}
