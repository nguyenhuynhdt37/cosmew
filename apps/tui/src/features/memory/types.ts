import type {Lesson, MemoryInfo} from '@cosmew/contracts';
import {safeText} from '../../ui/primitives/text-layout';

export type MemoryStudioTab = 'memories' | 'lessons' | 'folder';

export interface MemoryPreviewOptions {
  maxLines?: number;
  emptyFallback?: string;
  prefixBar?: boolean;
}

export function formatMemoryTimestamp(raw: string | null | undefined): string {
  if (!raw) return '';
  const clean = safeText(raw).trim();
  if (!clean) return '';
  return /^\d{4}-\d{2}-\d{2}T/.test(clean) ? clean.slice(0, 10) : clean;
}

export function formatLessonScope(item: Lesson): string {
  return item.scope.kind === 'path' ? item.scope.glob : item.scope.tool + ' · ' + item.scope.key.slice(0, 12);
}

export function formatLessonTitle(item: Lesson): string {
  return `${item.level} · ${formatLessonScope(item)}`;
}

export function formatMemoryUsage(memory: MemoryInfo): string {
  const count = memory.usage_count;
  return count
    ? `${memory.unused ? 'unused recently · ' : ''}used ${count} ${count === 1 ? 'time' : 'times'}`
    : 'unused';
}
