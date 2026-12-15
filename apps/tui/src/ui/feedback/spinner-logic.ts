export const SPINNER_FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
/** Cosmew's own verbs: [present participle for the spinner, past tense for the end-of-turn line]. */
export const TURN_VERBS: readonly (readonly [string, string])[] = [
  ['Exploring', 'Explored'],
  ['Connecting', 'Connected'],
  ['Crafting', 'Crafted'],
  ['Untangling', 'Untangled'],
  ['Assembling', 'Assembled'],
  ['Refining', 'Refined'],
  ['Weaving', 'Wove'],
  ['Tracing', 'Traced'],
  ['Distilling', 'Distilled'],
  ['Charting', 'Charted'],
  ['Stitching', 'Stitched'],
  ['Polishing', 'Polished'],
  ['Kindling', 'Kindled'],
  ['Mapping', 'Mapped'],
];
export const FUTRYN_VERBS = TURN_VERBS.map(([present]) => present);
/** One-line tips beside the spinner; every entry names a feature Cosmew really has. */
export const SPINNER_TIPS: readonly string[] = [
  'Send a message mid-task to steer Cosmew',
  'Press shift+tab to cycle the permission mode',
  'Use /compact to free up context',
  'Use /permissions to review Allow, Ask and Deny rules',
  'Type @ to mention a file',
  'Press ctrl+o to show every tool call',
  'Press ctrl+t to show or hide the todo list',
  'Use /memory to review what Cosmew remembers',
  'Use /agents to see subagents and custom agents',
  'Name sessions with /rename to find them in /resume',
];
const VIETNAMESE_SPINNER_TIPS = [
  'Gửi tin nhắn giữa tác vụ để hướng dẫn Cosmew',
  'Nhấn shift+tab để đổi chế độ cấp quyền',
  'Dùng /compact để giải phóng dung lượng ngữ cảnh',
  'Dùng /permissions để xem các quy tắc cấp quyền',
  'Gõ @ để nhắc đến một tệp',
  'Nhấn ctrl+o để xem mọi lượt gọi công cụ',
  'Nhấn ctrl+t để hiện hoặc ẩn danh sách việc cần làm',
  'Dùng /memory để xem nội dung Cosmew ghi nhớ',
  'Dùng /agents để xem tác nhân phụ và tác nhân tùy chỉnh',
  'Dùng /rename để dễ tìm phiên trong /resume',
] as const;
/** Elapsed seconds before the spinner adds its `(7s · ↓ 279 tokens)` detail; Needs verification against Claude Code. */
export const SPINNER_DETAIL_AFTER_SECONDS = 2;
function hash(seed: string | number | undefined): number {
  const text = String(seed ?? 0);
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  return value >>> 0;
}
/** The same seed gives the same verb pair, so the spinner and the finished line agree. */
export function turnVerb(seed?: string | number): {present: string; past: string} {
  const [present, past] = TURN_VERBS[hash(seed) % TURN_VERBS.length]!;
  return {present, past};
}
export function spinnerTip(seed?: string | number, language: 'en' | 'vi' = 'en'): string {
  const tips = language === 'vi' ? VIETNAMESE_SPINNER_TIPS : SPINNER_TIPS;
  return tips[hash(seed) % tips.length]!;
}
export function spinnerTokens(tokens?: number): string {
  if (tokens === undefined || !Number.isFinite(tokens)) return '';
  const count = Math.max(0, Math.floor(tokens));
  return ` · ↓ ${count >= 1000 ? `${(count / 1000).toFixed(1)}k` : count} tokens`;
}
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}
