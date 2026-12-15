import {createSignal, onCleanup} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useOverlay} from '../../contexts/overlay';
import {useClientEvents} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useDialogFullScreen, useDialogRows} from './dialog-layout';
import {safeText, stringCells} from '../primitives/text-line';
import {
  applyCursorEditKey,
  clampGraphemeLength,
  insertAtCursor,
  sanitizeInlineInput,
  sliceCursorWindow,
  useInlinePaste,
  type CursorEditState,
} from '../input/text-cursor';
import {describeDialogError} from './picker-errors';

export type DialogProps = {width?: number; visibleRows?: number};

export interface TextEntryProps {
  label: string;
  onSubmit(value: string): unknown;
  onCancel?: () => void;
  /** Disable keyboard, paste, and Esc input (for example while a parent task is busy). */
  isActive?: boolean;
  /** Optional available dialog width for cursor window slicing. */
  width?: number;
  /** Clear the input after a valid submission unless the caller returns `false` (default `true`). */
  clearOnSubmit?: boolean;
  /** Optional synchronous validator; returning an error string preserves the current input. */
  validate?: (value: string) => string | undefined;
  hidden?: boolean;
  /** When `hidden` is true, reveal the last N characters once length > N (e.g. 4 for API keys). */
  revealLast?: number;
  /** Strip surrounding whitespace and embedded newlines from pasted/submitted values (e.g. API keys). */
  stripWhitespace?: boolean;
  mask?: (value: string) => string;
  initialValue?: string;
  maxLength?: number;
  allowEmpty?: boolean;
  hint?: string;
  placeholder?: string;
  examples?: string;
  multiline?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}

/** Streaming deltas do not invalidate dialog discovery snapshots. */
export function useDialogRefresh() {
  const [revision, setRevision] = createSignal(0);
  const refresh = () => {
    setRevision(value => value + 1);
  };
  useClientEvents({
    reactive: event => {
      if (!['streaming', 'reasoning', 'tool', 'thinking'].includes(event.kind)) refresh();
    },
    interaction: refresh,
    subagent: refresh,
  });
  return {revision, refresh};
}

export function useDialogSize(props: DialogProps) {
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  return {
    get width() {
      const columns = terminal().columns || 88;
      return Math.max(4, Math.min(props.width ?? columns, columns));
    },
    get visibleRows() {
      if (props.visibleRows !== undefined) return Math.max(1, props.visibleRows);
      if (fullScreen()) {
        const budget = dialogRows() ?? (terminal().rows || 24);
        return budget >= 20 ? Math.max(6, budget - 9) : Math.max(1, Math.min(8, budget - 6));
      }
      const rows = terminal().rows || 24;
      const fitted =
        rows >= 24 ? Math.max(6, Math.min(16, Math.floor((rows - 8) / 2))) : Math.max(1, Math.min(8, rows - 6));
      return Math.max(1, fitted);
    },
  };
}

/** Mask a secret string while optionally showing at most the final N chars once length exceeds N. */
export function maskSecretValue(value: string, revealLast = 0): string {
  const chars = Array.from(value);
  if (!chars.length) return '';
  if (revealLast <= 0 || chars.length <= revealLast) return '•'.repeat(Math.min(24, chars.length));
  const hiddenCount = Math.min(20, chars.length - revealLast);
  return '•'.repeat(hiddenCount) + chars.slice(-revealLast).join('');
}

/** Normalize pasted text for single-line dialog inputs; strip surrounding whitespace/newlines for secrets. */
export function sanitizePastedEntry(raw: string, stripWhitespace: boolean): string {
  const clean = safeText(raw).replace(/\r\n?/g, '\n');
  if (stripWhitespace) return clean.replace(/[\r\n]+/g, '').trim();
  return clean.replace(/\n/g, '');
}

export function useTextEntryController(props: TextEntryProps) {
  const terminal = useTerminalSize();
  const maxLength = () => props.maxLength ?? 2048;
  const initialText = clampGraphemeLength(
    sanitizeInlineInput(props.initialValue ?? '', Boolean(props.stripWhitespace)),
    props.maxLength ?? 2048,
  );
  const [state, setState] = createSignal<CursorEditState>({text: initialText, cursor: initialText.length});
  const [validationError, setValidationError] = createSignal('');
  const active = () => props.isActive !== false;
  let submitting = false;
  let mounted = true;
  const applyState = (next?: CursorEditState) => {
    if (!next) return;
    if (next.text !== state().text) setValidationError('');
    setState(next);
  };
  const insertPasted = (raw: string) => {
    const clean = sanitizePastedEntry(raw, Boolean(props.stripWhitespace));
    if (!clean) return;
    applyState(insertAtCursor(state(), clean, false, maxLength()));
  };
  onCleanup(() => {
    mounted = false;
    setState({text: '', cursor: 0});
  });
  const pasteFromClipboard = useInlinePaste({
    active: () => active() && !submitting,
    readClipboard: props.readClipboard,
    onText: insertPasted,
  });
  createKeybindings(
    {
      Select: {
        'select:accept': () => {
          if (submitting) return;
          const raw = state().text;
          const submitted = props.stripWhitespace ? raw.trim() : raw;
          if (props.validate) {
            const problem = props.validate(submitted);
            if (problem) {
              setValidationError(problem);
              return;
            }
          }
          if (!props.allowEmpty && !submitted.trim()) return;
          setValidationError('');
          let result: unknown;
          try {
            result = props.onSubmit(submitted);
          } catch (error) {
            setValidationError(describeDialogError(error));
            return;
          }
          if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
            submitting = true;
            void Promise.resolve(result)
              .then(
                resolved => {
                  if (mounted && resolved !== false && props.clearOnSubmit !== false && state().text === raw) {
                    setState({text: '', cursor: 0});
                  }
                },
                error => {
                  if (mounted) setValidationError(describeDialogError(error));
                },
              )
              .finally(() => {
                submitting = false;
              });
            return;
          }
          if (result !== false && props.clearOnSubmit !== false && state().text === raw) {
            setState({text: '', cursor: 0});
          }
        },
        ...(props.onCancel
          ? {
              'select:cancel': () => {
                props.onCancel?.();
              },
            }
          : {}),
      },
    },
    {
      isActive: active,
      onKey: (input, key) => {
        if (key.eventType === 'release' || submitting) return;
        if (props.stripWhitespace && (input.length > 1 || /[\r\n]/.test(input))) {
          insertPasted(input);
          return true;
        }
        const result = applyCursorEditKey(state(), input, key, maxLength(), pasteFromClipboard);
        if (result.next) applyState(result.next);
        return result.handled ? true : undefined;
      },
    },
  );
  const stacked = () => Boolean(props.multiline || props.examples !== undefined || props.label.length > 28);
  const fieldWidth = () => {
    const columns = props.width ?? (terminal().columns || 80);
    const prefix = stacked() ? 2 : stringCells(safeText(props.label)) + 2;
    return Math.max(8, columns - 4 - prefix);
  };
  const rendered = () => {
    const current = state();
    if (props.hidden) {
      const masked = maskSecretValue(current.text, props.revealLast ?? 0);
      return sliceCursorWindow(masked, masked.length, fieldWidth());
    }
    if (props.mask) {
      const masked = props.mask(current.text);
      const cursor = masked.length === current.text.length ? current.cursor : masked.length;
      return sliceCursorWindow(masked, cursor, fieldWidth());
    }
    return sliceCursorWindow(current.text, current.cursor, fieldWidth());
  };
  return {state, validationError, stacked, rendered};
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
      if (mounted && !controller.signal.aborted) setMessage(describeDialogError(error));
    } finally {
      finish();
      router.tasks.delete(controller);
      if (active === controller) active = undefined;
      if (mounted) setBusy(false);
    }
  };
  const cancel = () => {
    active?.abort();
  };
  return {run, cancel, busy, message, setMessage};
}
