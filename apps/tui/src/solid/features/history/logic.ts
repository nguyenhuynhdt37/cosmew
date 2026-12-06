export function recordHistory(history: readonly string[], content: string): string[] {
  const clean = content.trim();
  return clean ? [...history.filter(item => item !== clean), clean].slice(-100) : [...history];
}
export function searchHistory(history: readonly string[], query: string, before = history.length): number {
  for (let i = Math.min(before, history.length) - 1; i >= 0; i--) {
    if (history[i]!.toLocaleLowerCase().includes(query.toLocaleLowerCase())) return i;
  }
  return -1;
}
/** Indices of entries that match `query`, newest first (Ctrl+R lists newest at the top). */
export function filterHistory(history: readonly string[], query: string): number[] {
  const needle = query.toLocaleLowerCase();
  const found: number[] = [];
  for (let i = history.length - 1; i >= 0; i--) if (history[i]!.toLocaleLowerCase().includes(needle)) found.push(i);
  return found;
}
/** Unknown legacy timestamps are displayed honestly. */
export function historyAge(timestamp: string, now = Date.now()): string {
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at)) return '—';
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}
