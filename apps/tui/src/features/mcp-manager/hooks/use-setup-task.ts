import {createSignal} from 'solid-js';
import {McpManagementError} from '@cosmew/sdk';
import {useKeymap} from '../../../contexts/keymap';
import {safeText} from '../../../ui/primitives/text-layout';
import {useDialogTask} from '../../../ui/dialog/picker-dialog';

export function setupError(error: unknown, fallback: string): string {
  return error instanceof McpManagementError ? safeText(error.message) : fallback;
}

/** Nhấn Escape yêu cầu hủy trong lúc hộp thoại chờ host xử lý xong. */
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
