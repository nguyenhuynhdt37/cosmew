/** @jsxImportSource @opentui/solid */
import {createSignal} from 'solid-js';
import {McpManagementError} from '@cosmew/sdk';
import {useKeymap} from '../../contexts/keymap';
import {OpenDialogConfirm, safeText} from '../../ui';
import {useDialogTask} from '../../ui/picker-dialog';

export function setupError(error: unknown, fallback: string): string {
  return error instanceof McpManagementError ? safeText(error.message) : fallback;
}

export function DiscardForm(props: {
  width: number;
  embedded?: boolean;
  title?: string;
  message?: string;
  keep: () => void;
  discard: () => void;
}) {
  return (
    <OpenDialogConfirm
      width={props.width}
      embedded={props.embedded}
      title={props.title ?? 'Discard this draft?'}
      message={props.message ?? 'Your unsaved changes will be lost.'}
      confirmLabel="Discard draft"
      cancelLabel="Keep editing"
      confirmTone="warning"
      defaultFocus="cancel"
      onConfirm={props.discard}
      onCancel={props.keep}
    />
  );
}

/** Escape requests cancellation while the dialog waits for the host to settle. */
export function useSetupTask() {
  const task = useDialogTask();
  const [cancelling, setCancelling] = createSignal(false);
  let active: AbortController | undefined;
  useKeymap(
    {
      close: () => {
        if (active) {
          active.abort();
          setCancelling(true);
        }
      },
    },
    {isActive: task.busy},
  );
  return {
    busy: task.busy,
    cancelling,
    run: (work: (signal: AbortSignal, owner: AbortSignal) => Promise<void>) => {
      if (task.busy()) return;
      void task.run(async owner => {
        const cancellation = new AbortController();
        active = cancellation;
        try {
          await work(AbortSignal.any([owner, cancellation.signal]), owner);
        } finally {
          active = undefined;
          setCancelling(false);
        }
      });
    },
  };
}
