/** @jsxImportSource @opentui/solid */
import {createSignal, onCleanup} from 'solid-js';
import {FutrynError} from '@cosmew/contracts';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useOverlay} from '../../contexts/overlay';

export type DialogProps = {width?: number; visibleRows?: number};
export function useDialogSize(props: DialogProps) {
  const terminal = useTerminalSize();
  return {
    get width() {
      const columns = terminal().columns || 88;
      return Math.max(4, Math.min(props.width ?? columns, columns));
    },
    get visibleRows() {
      const rows = terminal().rows || 24;
      const fitted =
        rows >= 24 ? Math.max(6, Math.min(16, Math.floor((rows - 8) / 2))) : Math.max(1, Math.min(8, rows - 6));
      return Math.max(1, props.visibleRows ?? fitted);
    },
  };
}

/** Abort work on close and prevent late task completion from changing a disposed dialog. */
export function useDialogTask() {
  const router = useOverlay();
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal('');
  let active: AbortController | undefined;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
    active?.abort();
  });
  const run = async (task: (signal: AbortSignal) => void | Promise<void>) => {
    if (active || !mounted) return;
    const controller = new AbortController();
    active = controller;
    setBusy(true);
    setMessage('');
    let finish!: () => void;
    const pending = new Promise<void>(resolve => {
      finish = resolve;
    });
    router.tasks.set(controller, pending);
    try {
      await task(controller.signal);
    } catch (error) {
      if (mounted && !controller.signal.aborted)
        setMessage(
          error instanceof FutrynError && error.code === 'UNSUPPORTED'
            ? `${error.code}: ${error.message}`
            : 'Action failed; review current state and retry.',
        );
    } finally {
      finish();
      router.tasks.delete(controller);
      if (active === controller) active = undefined;
      if (mounted) setBusy(false);
    }
  };
  return {run, busy, message, setMessage};
}
