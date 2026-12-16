import type {HistoryScope} from './types';

export function recordHistory(history: readonly string[], content: string): string[] {
  const clean = content.trim();
  return clean ? [...history.filter(item => item !== clean), clean].slice(-100) : [...history];
}

export function searchHistory(history: readonly string[], query: string, before = history.length): number {
  const needle = query.normalize('NFC').toLocaleLowerCase();
  for (let i = Math.min(before, history.length) - 1; i >= 0; i--) {
    if (history[i]!.normalize('NFC').toLocaleLowerCase().includes(needle)) return i;
  }
  return -1;
}

/** Chỉ mục các mục khớp `query`, xếp mới nhất trước (Ctrl+R đưa mục mới nhất lên đầu). */
export function filterHistory(history: readonly string[], query: string): number[] {
  const needle = query.normalize('NFC').toLocaleLowerCase();
  const found: number[] = [];
  for (let i = history.length - 1; i >= 0; i--)
    if (history[i]!.normalize('NFC').toLocaleLowerCase().includes(needle)) found.push(i);
  return found;
}

/** Tách `text` thành các đoạn NFC đánh dấu các vị trí khớp `query` không phân biệt hoa/thường. */
export function splitQueryMatches(text: string, query: string): {text: string; match: boolean}[] {
  const source = text.normalize('NFC');
  const needle = query.normalize('NFC');
  if (!source) return [];
  if (!needle) return [{text: source, match: false}];
  const lowerNeedle = needle.toLocaleLowerCase();
  const lowerSource = source.toLocaleLowerCase();
  if (lowerSource.length === source.length) {
    const parts: {text: string; match: boolean}[] = [];
    let at = 0;
    while (at < source.length) {
      const hit = lowerSource.indexOf(lowerNeedle, at);
      if (hit < 0) {
        parts.push({text: source.slice(at), match: false});
        break;
      }
      if (hit > at) parts.push({text: source.slice(at, hit), match: false});
      parts.push({text: source.slice(hit, hit + needle.length), match: true});
      at = hit + needle.length;
    }
    return parts;
  }
  let lowered = '';
  const startOffsets: number[] = [];
  const endOffsets: number[] = [];
  let utf16 = 0;
  for (const ch of source) {
    const low = ch.toLocaleLowerCase();
    for (let k = 0; k < low.length; k++) {
      startOffsets.push(utf16);
      endOffsets.push(utf16 + ch.length);
    }
    lowered += low;
    utf16 += ch.length;
  }
  const parts: {text: string; match: boolean}[] = [];
  let lowAt = 0;
  let rawAt = 0;
  while (lowAt < lowered.length) {
    const hit = lowered.indexOf(lowerNeedle, lowAt);
    if (hit < 0) {
      if (rawAt < source.length) parts.push({text: source.slice(rawAt), match: false});
      break;
    }
    const rawStart = startOffsets[hit]!;
    const rawEnd = endOffsets[hit + lowerNeedle.length - 1]!;
    if (rawStart > rawAt) parts.push({text: source.slice(rawAt, rawStart), match: false});
    parts.push({text: source.slice(rawStart, rawEnd), match: true});
    rawAt = rawEnd;
    lowAt = hit + lowerNeedle.length;
  }
  return parts;
}

/** Nhãn phạm vi tìm kiếm bản địa hóa EN/VI (sửa lỗi dịch nhầm `session` ở bản cũ). */
export function historyScopeLabel(scope: HistoryScope, language: 'en' | 'vi' = 'en'): string {
  if (language === 'vi') {
    if (scope === 'session') return 'Phiên này';
    if (scope === 'project') return 'Dự án';
    return 'Mọi nơi';
  }
  if (scope === 'session') return 'Session';
  if (scope === 'project') return 'Project';
  return 'Everywhere';
}

/** Mốc thời gian tương đối bản địa hóa EN/VI; mốc không xác định hiển thị `—`. */
export function historyAge(timestamp: string, now = Date.now(), language: 'en' | 'vi' = 'en'): string {
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at)) return '—';
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (language === 'vi') {
    if (minutes < 1) return 'vừa xong';
    if (minutes < 60) return `${minutes}p trước`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}g trước`;
    return `${Math.floor(minutes / 1440)}n trước`;
  }
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

export interface HistoryEntryBadge {
  readonly label: string;
  readonly tone: 'warning' | 'accent' | 'dim';
}

/** Phân loại ngắn cho mục lịch sử: lệnh shell (`!`), slash command (`/`), hoặc prompt nhiều dòng. */
export function historyEntryBadge(entry: string, language: 'en' | 'vi' = 'en'): HistoryEntryBadge | undefined {
  const trimmed = entry.trimStart();
  const lineCount = entry.split('\n').length;
  if (trimmed.startsWith('!')) {
    return {label: lineCount > 1 ? `shell · ↵${lineCount}` : 'shell', tone: 'warning'};
  }
  if (trimmed.startsWith('/')) {
    return {label: language === 'vi' ? 'lệnh' : 'cmd', tone: 'accent'};
  }
  if (lineCount > 1) {
    return {label: language === 'vi' ? `↵ ${lineCount} dòng` : `↵ ${lineCount} lines`, tone: 'dim'};
  }
  return undefined;
}
