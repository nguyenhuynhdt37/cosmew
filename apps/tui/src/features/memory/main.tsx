/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {DialogProps} from '../../ui/dialog/picker-dialog';
import {useMemory} from './use-memory';
import {LessonActionsView, LessonEvidenceView, LessonsListView} from './views/lessons-views';
import {MemoryActionsView, MemoryDeleteView, MemoryDetailView} from './views/memory-detail-views';
import {MemoryListView} from './views/memory-list-view';

export function MemoryDialog(props: DialogProps) {
  const state = useMemory(props);

  return (
    <Switch fallback={<MemoryListView state={state} />}>
      <Match when={state.showLessons() && state.seeEvidence() && state.lesson() ? state.lesson() : undefined}>
        {current => <LessonEvidenceView state={state} lesson={current()} />}
      </Match>
      <Match when={state.showLessons() && state.lesson() ? state.lesson() : undefined}>
        {current => <LessonActionsView state={state} lesson={current()} />}
      </Match>
      <Match when={state.showLessons()}>
        <LessonsListView state={state} />
      </Match>
      <Match when={state.detail() !== null}>
        <MemoryDetailView state={state} />
      </Match>
      <Match when={state.entry() && state.deleting() ? state.entry() : undefined}>
        {e => <MemoryDeleteView state={state} entry={e()} />}
      </Match>
      <Match when={state.entry()}>{e => <MemoryActionsView state={state} entry={e()} />}</Match>
    </Switch>
  );
}
