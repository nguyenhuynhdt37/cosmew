const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Chỉ khôi phục các trường JSON cấp cao đầy đủ; không đoán hay chạy giá trị hỏng. */
export function recoverTopLevelJsonMembers(text: string): Record<string, unknown> {
  const raw: Record<string, unknown> = Object.create(null);
  if (!text.trimStart().startsWith('{')) return raw;
  let start = text.indexOf('{') + 1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  const member = (end: number) => {
    try {
      const value: unknown = JSON.parse('{' + text.slice(start, end) + '}');
      if (isPlainRecord(value)) Object.assign(raw, value);
    } catch {
      /* trường chưa hoàn chỉnh chỉ giữ trong bản sao lưu */
    }
  };
  for (let at = start; at < text.length; at++) {
    const char = text[at];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') {
      if (depth === 0) {
        member(at);
        return raw;
      }
      depth--;
    } else if (char === ',' && depth === 0) {
      member(at);
      start = at + 1;
    }
  }
  member(text.length);
  return raw;
}
