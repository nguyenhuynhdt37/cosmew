export function contextPercent(value: number | null) {
  return value == null || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, value));
}
