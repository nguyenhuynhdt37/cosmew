import {lessonExplanation, type Lesson, type MemoryInfo} from '@cosmew/contracts';
import type {FooterActionItem} from '../../ui/layout/action-bar';
import type {InspectorActionItem} from '../../ui/layout/master-detail';
import type {PickerItem} from '../../ui/input/list-picker';
import type {StudioOverviewSegment, StudioTabItem} from '../../ui/layout/studio-chrome';
import {formatLessonScope, formatLessonTitle, formatMemoryUsage} from './logic';
import type {MemoryStudioTab} from './types';

export function computeMemoryVisibleRows(
  override: number | undefined,
  fullScreen: boolean,
  effectiveRows: number,
  fallbackRows: number,
  mode: 'list' | 'detail',
): number {
  if (override !== undefined) return Math.max(1, override);
  if (fullScreen) {
    if (mode === 'list') return effectiveRows >= 18 ? Math.max(6, effectiveRows - 12) : Math.max(1, effectiveRows - 6);
    return effectiveRows >= 18 ? Math.max(6, effectiveRows - 8) : Math.max(2, effectiveRows - 6);
  }
  return fallbackRows;
}

export function buildMemoryStudioTabs(
  memoryCount: number,
  lessonCount: number,
  activeLessonCount: number,
): readonly StudioTabItem<MemoryStudioTab>[] {
  return [
    {id: 'memories', label: 'Memories', count: memoryCount},
    {id: 'lessons', label: 'Lessons', count: lessonCount, attention: activeLessonCount > 0},
    {id: 'folder', label: 'Open Folder', compactLabel: 'Folder'},
  ];
}

export function buildMemoryOverviewSegments(
  entries: readonly MemoryInfo[],
  lessonCount: number,
): readonly StudioOverviewSegment[] {
  let usedCount = 0;
  let unusedCount = 0;
  for (const item of entries) {
    if (item.usage_count > 0 && !item.unused) usedCount++;
    else unusedCount++;
  }
  const segments: StudioOverviewSegment[] = [];
  if (usedCount > 0) segments.push({label: `${usedCount} used`, tone: 'success'});
  if (unusedCount > 0) segments.push({label: `${unusedCount} unused`, tone: 'foregroundMuted'});
  segments.push({label: `${lessonCount} ${lessonCount === 1 ? 'lesson' : 'lessons'}`, tone: 'info'});
  return segments;
}

export function buildMemoryRootItems(
  entries: readonly MemoryInfo[],
  lessonCount: number,
  isSplit: boolean,
): readonly PickerItem[] {
  return [
    ...entries.map(e => ({
      id: e.name,
      label: e.name,
      description: isSplit
        ? undefined
        : `${e.type} · ${formatMemoryUsage(e)} · ${e.description}${e.last_usage ? ` · ${e.last_usage}` : ''}`,
      keywords: `${e.type} ${e.description}`,
    })),
    {id: '__open', label: 'Open memory folder'},
    {
      id: '__lessons',
      label: 'Lessons',
      description: isSplit ? undefined : `${lessonCount} learned in this workspace`,
      keywords: 'lessons',
    },
  ];
}

export function buildLessonItems(lessons: readonly Lesson[], isSplit: boolean): readonly PickerItem[] {
  return [
    ...lessons.map(item => ({
      id: item.id,
      label: formatLessonTitle(item),
      description: isSplit ? undefined : lessonExplanation(item),
      keywords: `${item.level} ${formatLessonScope(item)} ${lessonExplanation(item)}`,
    })),
    {id: '__back', label: 'Back to memories'},
  ];
}

export function buildMemoryInspectorActions(params: {
  highlightId: string;
  highlightedEntry: MemoryInfo | undefined;
  lessonCount: number;
  openMemoryDirectory: () => void;
  selectLessonsTab: () => void;
  readMemoryDetail: (name: string) => void;
  openMemoryDelete: (name: string) => void;
}): InspectorActionItem[] {
  if (params.highlightId === '__open') {
    return [
      {id: 'open', label: 'Open memory folder', tone: 'accent', hint: 'Enter', onTrigger: params.openMemoryDirectory},
    ];
  }
  if (params.highlightId === '__lessons') {
    return [
      {
        id: 'lessons',
        label: `View learned lessons (${params.lessonCount})`,
        tone: 'accent',
        hint: 'Enter',
        onTrigger: params.selectLessonsTab,
      },
      {id: 'open', label: 'Open memory folder', onTrigger: params.openMemoryDirectory},
    ];
  }
  const current = params.highlightedEntry;
  if (!current) return [];
  return [
    {id: 'read', label: 'Read memory', tone: 'accent', onTrigger: () => params.readMemoryDetail(current.name)},
    {id: 'delete', label: 'Delete memory…', tone: 'error', onTrigger: () => params.openMemoryDelete(current.name)},
    {id: 'open', label: 'Open memory folder', onTrigger: params.openMemoryDirectory},
  ];
}

export function buildLessonInspectorActions(params: {
  highlightId: string;
  highlightedLesson: Lesson | undefined;
  selectMemoriesTab: () => void;
  openEvidence: (id: string) => void;
  runLessonMutation: (id: string, action: 'disable' | 'delete' | 'reset') => void;
}): InspectorActionItem[] {
  const current = params.highlightedLesson;
  if (params.highlightId === '__back' || !current) {
    return [
      {
        id: 'back',
        label: 'Back to memories',
        tone: 'accent',
        hint: 'Enter',
        onTrigger: params.selectMemoriesTab,
      },
    ];
  }
  return [
    {
      id: 'evidence',
      label: 'View evidence',
      tone: 'accent',
      hint: `${current.stats.detections}`,
      onTrigger: () => params.openEvidence(current.id),
    },
    {id: 'disable', label: 'Disable lesson', onTrigger: () => params.runLessonMutation(current.id, 'disable')},
    {
      id: 'delete',
      label: 'Delete lesson',
      tone: 'error',
      onTrigger: () => params.runLessonMutation(current.id, 'delete'),
    },
    {id: 'reset', label: 'Reset lesson', onTrigger: () => params.runLessonMutation(current.id, 'reset')},
    {id: 'back', label: 'Back to memories', onTrigger: params.selectMemoriesTab},
  ];
}

export function buildStudioFooterItems(params: {
  detailFocused: boolean;
  closeLabel: string;
  onFocusMaster: () => void;
  onFocusDetail: () => void;
  onToggleTab: () => void;
  onClose: () => void;
}): readonly FooterActionItem[] {
  if (params.detailFocused) {
    return [
      {id: 'nav', keys: '↑/↓', label: 'action'},
      {id: 'apply', keys: 'Enter', label: 'apply'},
      {id: 'back', keys: '←/Esc', label: 'back to list', onTrigger: params.onFocusMaster},
    ];
  }
  return [
    {id: 'filter', label: 'Type to filter'},
    {id: 'nav', keys: '↑/↓', label: 'move'},
    {id: 'select', keys: 'Enter', label: 'select'},
    {id: 'actions', keys: '→', label: 'actions', onTrigger: params.onFocusDetail},
    {id: 'tabs', keys: 'Tab', label: 'tabs', onTrigger: params.onToggleTab},
    {id: 'close', keys: 'Esc', label: params.closeLabel, onTrigger: params.onClose},
  ];
}
