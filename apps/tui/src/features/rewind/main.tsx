/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {RewindDialogProps} from './types';
import {useRewind} from './use-rewind';
import {RewindCheckpointListView} from './views/checkpoint-list-view';
import {RewindConfirmDialogView, RewindConfirmSplitView} from './views/confirm-view';

/** SDK sở hữu policy khôi phục, kiểm tra xung đột, ghi qua dispatcher và phân nhánh hội thoại. */
export function RewindDialog(props: RewindDialogProps) {
  const controller = useRewind(props);

  return (
    <Switch fallback={<RewindCheckpointListView controller={controller} />}>
      <Match when={controller.canConfirmSplit()}>
        <RewindConfirmSplitView controller={controller} />
      </Match>
      <Match when={controller.confirm() && !controller.summaryFocus()}>
        <RewindConfirmDialogView controller={controller} />
      </Match>
    </Switch>
  );
}
