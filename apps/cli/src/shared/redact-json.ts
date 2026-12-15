/**
 * Normalize JSON-serializable values (invoking `toJSON()` and stripping non-JSON fields)
 * before redacting every key and leaf string so escaped quotes or backslashes cannot corrupt JSON.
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
