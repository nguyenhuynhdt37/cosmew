/**
 * Chuẩn hóa các giá trị tuần tự hóa được sang JSON (gọi `toJSON()` và lược bỏ trường phi JSON)
 * trước khi redact mọi khóa và chuỗi lá để dấu ngoặc kép hoặc dấu gạch chéo ngược không làm hỏng JSON.
 */
export function redactJsonValue(value: unknown, redact: (text: string) => string): unknown {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return undefined;
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return redact(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, entry]) => [redact(key), walk(entry)]));
    }
    return node;
  };
  return walk(JSON.parse(serialized));
}
