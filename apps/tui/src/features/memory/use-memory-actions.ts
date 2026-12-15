import {createMemo, onCleanup, type Accessor, type Setter} from 'solid-js';
import type {Lesson, MemoryInfo} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {createKeybindings} from '../../contexts/keymap';
import {useMasterDetailFocus} from '../../ui/layout/master-detail';
import type {useDialogTask} from '../../ui/dialog/picker-dialog';
import {buildLessonInspectorActions, buildMemoryInspectorActions} from './builders';
import type {MemoryStudioTab} from './types';

export interface UseMemoryActionsParams {
  client: CosmewClient;
  task: ReturnType<typeof useDialogTask>;
  refresh: () => void;
  selected: Accessor<string | null>;
  setSelected: Setter<string | null>;
  setDetail: Setter<string | null>;
  deleting: Accessor<boolean>;
  setDeleting: Setter<boolean>;
  setDeletePreview: Setter<string | null>;
  showLessons: Accessor<boolean>;
  setShowLessons: Setter<boolean>;
  setLessonId: Setter<string | undefined>;
  setSeeEvidence: Setter<boolean>;
  lessons: Accessor<Lesson[]>;
  highlightedEntry: Accessor<MemoryInfo | undefined>;
  resolvedHighlightId: Accessor<string>;
  highlightedLesson: Accessor<Lesson | undefined>;
  resolvedLessonHighlightId: Accessor<string>;
  canMainSplit: Accessor<boolean>;
  canLessonsSplit: Accessor<boolean>;
  isAtTopTabs: Accessor<boolean>;
}

export function useMemoryActions(params: UseMemoryActionsParams) {
  const {client, task, refresh} = params;
  const previewCache = new Map<string, string>();
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const openMemoryDirectory = () => {
    void task.run(() => client.openMemoryDirectory());
  };

  const openMemoryDelete = (name: string) => {
    params.setSelected(name);
    const cached = previewCache.get(name) ?? null;
    params.setDeletePreview(cached);
    params.setDeleting(true);
    if (cached === null) {
      void client
        .readMemory(name)
        .then(result => {
          if (!mounted) return;
          if (result.status === 'ok') {
            previewCache.set(name, result.content);
            if (params.deleting() && params.selected() === name) params.setDeletePreview(result.content);
          }
        })
        .catch(() => {});
    }
  };

  const readMemoryDetail = (name: string) => {
    params.setSelected(name);
    void task.run(async signal => {
      const result = await client.readMemory(name);
      if (signal.aborted) return;
      if (result.status !== 'ok') {
        task.setMessage(result.content);
        return;
      }
      previewCache.set(name, result.content);
      params.setDetail(result.content);
      refresh();
    });
  };

  const handleDeleteSelect = (name: string, actionId: string) => {
    void task.run(async signal => {
      if (actionId === 'delete') {
        const result = await client.deleteMemory(name);
        if (signal.aborted) return;
        task.setMessage(result.content);
        if (result.status !== 'ok') return;
        previewCache.delete(name);
      }
      params.setDeletePreview(null);
      params.setSelected(null);
      params.setDeleting(false);
      refresh();
    });
  };

  const runLessonMutation = (id: string, action: 'disable' | 'delete' | 'reset') => {
    void task.run(async signal => {
      if (action === 'disable') await client.disableLesson(id);
      else if (action === 'delete') await client.deleteLesson(id);
      else await client.resetLesson(id);
      if (signal.aborted) return;
      params.setLessonId(undefined);
      params.setSeeEvidence(false);
      refresh();
    });
  };

  const resetMemorySubstate = (clearSelected: boolean) => {
    task.setMessage('');
    params.setDetail(null);
    params.setDeletePreview(null);
    params.setDeleting(false);
    if (clearSelected) params.setSelected(null);
  };
  const backToMemories = () => {
    task.setMessage('');
    params.setSelected(null);
  };
  const backFromMemoryDetail = () => params.setDetail(null);
  const backToMemoriesReset = () => resetMemorySubstate(true);
  const cancelMemoryDelete = () => {
    task.setMessage('');
    params.setDeletePreview(null);
    params.setDeleting(false);
  };
  const backToLessons = () => {
    task.setMessage('');
    params.setSeeEvidence(false);
    params.setLessonId(undefined);
  };
  const backFromEvidence = () => params.setSeeEvidence(false);

  const inspectorActions = createMemo(() =>
    buildMemoryInspectorActions({
      highlightId: params.resolvedHighlightId(),
      highlightedEntry: params.highlightedEntry(),
      lessonCount: params.lessons().length,
      openMemoryDirectory,
      selectLessonsTab: () => selectTopTab('lessons'),
      readMemoryDetail,
      openMemoryDelete,
    }),
  );

  const lessonInspectorActions = createMemo(() =>
    buildLessonInspectorActions({
      highlightId: params.resolvedLessonHighlightId(),
      highlightedLesson: params.highlightedLesson(),
      selectMemoriesTab: () => selectTopTab('memories'),
      openEvidence: id => {
        task.setMessage('');
        params.setLessonId(id);
        params.setSeeEvidence(true);
      },
      runLessonMutation,
    }),
  );

  const focus = useMasterDetailFocus({enabled: params.canMainSplit, actions: inspectorActions});
  const lessonsFocus = useMasterDetailFocus({enabled: params.canLessonsSplit, actions: lessonInspectorActions});

  const selectTopTab = (next: MemoryStudioTab) => {
    if (task.busy()) return;
    task.setMessage('');
    if (next === 'folder') {
      openMemoryDirectory();
      return;
    }
    focus.focusMaster();
    lessonsFocus.focusMaster();
    if (next === 'lessons') {
      resetMemorySubstate(true);
      params.setLessonId(undefined);
      params.setSeeEvidence(false);
      params.setShowLessons(true);
      return;
    }
    params.setLessonId(undefined);
    params.setSeeEvidence(false);
    params.setShowLessons(false);
  };

  const toggleTopTab = () => selectTopTab(params.showLessons() ? 'memories' : 'lessons');

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          toggleTopTab();
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          toggleTopTab();
        },
      },
    },
    {isActive: () => params.isAtTopTabs() && !focus.detailFocused() && !lessonsFocus.detailFocused() && !task.busy()},
  );

  return {
    getCachedPreview: (name: string) => previewCache.get(name) ?? null,
    openMemoryDirectory,
    openMemoryDelete,
    readMemoryDetail,
    handleDeleteSelect,
    runLessonMutation,
    backToMemories,
    backFromMemoryDetail,
    backToMemoriesFromDetail: backToMemoriesReset,
    cancelMemoryDelete,
    backToMemoriesFromDelete: backToMemoriesReset,
    backToLessons,
    backFromEvidence,
    inspectorActions,
    lessonInspectorActions,
    focus,
    lessonsFocus,
    selectTopTab,
    toggleTopTab,
  };
}
