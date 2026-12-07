/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, onCleanup, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useTerminalSize} from '../contexts/terminal-size';
import {useOverlay} from '../contexts/overlay';
import {useClientEvents} from '../contexts/client';
import {createKeybindings} from '../contexts/keymap';
import {useTheme} from '../contexts/theme';
import {Box} from './primitives';
import {DialogFrame, useDialogFullScreen, useDialogRows} from './dialog-layout';
import {Panel} from './panel';
import {TextLine, safeText, stringCells} from './text-line';
import {KeyHint} from './key-hint';
import {ListPicker, type PickerItem} from './list-picker';
import {PanelTabs, type PanelTabsProps} from './panel-tabs';
import {
  applyCursorEditKey,
  clampGraphemeLength,
  insertAtCursor,
  sanitizeInlineInput,
  sliceCursorWindow,
  useInlinePaste,
  type CursorEditState,
} from './text-cursor';
import {describeDialogError} from '../../core/features/picker/errors';
export {describeDialogError} from '../../core/features/picker/errors';

export type DialogProps = {width?: number; visibleRows?: number};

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

export interface DialogViewProps extends DialogProps {
  title: string;
  children: JSX.Element;
  message?: string;
  tone?: 'info' | 'accent';
  ruleStyle?: 'panel' | 'dialog';
  step?: string;
  headerExtra?: JSX.Element;
  onClose?: () => void;
  showClose?: boolean;
  footerDivider?: boolean;
  footer?: JSX.Element;
}

export function Dialog(props: DialogViewProps) {
  const size = useDialogSize(props);
  const theme = useTheme();
  const content = () => (
    <>
      {props.children}
      <Show when={props.message}>
        <TextLine color={theme.color('warning')}>{props.message ?? ''}</TextLine>
      </Show>
    </>
  );
  return (
    <Show
      when={props.step}
      fallback={
        <Panel
          title={props.title}
          width={size.width}
          focused
          tone={props.tone}
          ruleStyle={props.ruleStyle}
          headerExtra={props.headerExtra}
          onClose={props.onClose}
          showClose={props.showClose}
          footerDivider={props.footerDivider}
          footer={props.footer}
        >
          {content()}
        </Panel>
      }
    >
      {step => (
        <DialogFrame
          width={size.width}
          header={{title: props.title, subtitle: step()}}
          headerExtra={props.headerExtra}
          onClose={props.onClose}
          showClose={props.showClose}
          footerDivider={props.footerDivider}
          options={content()}
          footer={props.footer}
        />
      )}
    </Show>
  );
}

export type PickerDialogProps<T extends PickerItem = PickerItem> = DialogProps & {
  title: string;
  step?: string;
  footer?: JSX.Element;
  hint?: string | false;
  filterable?: boolean;
  showSearch?: boolean;
  keepDescriptions?: boolean;
  rememberSelection?: boolean;
  onTextKey?: (input: string, query: string, item: T | undefined) => boolean;
  onQueryChange?: (query: string) => void;
  initialItem?: string;
  placeholder?: string;
  empty?: string;
  numbered?: boolean;
  cursor?: number;
  onCursorChange?: (index: number) => void;
  onHighlight?: (item: T) => void;
  items: readonly T[];
  onSelect(item: T): void;
  onCancel?: () => void;
  message?: string;
  children?: JSX.Element;
};

export function PickerDialog<T extends PickerItem>(props: PickerDialogProps<T>) {
  const size = useDialogSize(props);
  const router = useOverlay();
  const remember = () =>
    props.rememberSelection !== false &&
    props.initialItem !== 'cancel' &&
    (props.rememberSelection === true || props.items[0]?.id !== 'cancel');
  return (
    <Dialog
      title={props.title}
      width={size.width}
      visibleRows={size.visibleRows}
      message={props.message}
      step={props.step}
      footer={props.footer}
    >
      {props.children}
      <Show when={props.title} keyed>
        {_title => (
          <ListPicker
            items={props.items}
            onSelect={props.onSelect}
            onCancel={props.onCancel}
            hint={props.hint}
            filterable={props.filterable}
            showSearch={props.showSearch}
            keepDescriptions={props.keepDescriptions}
            onTextKey={props.onTextKey}
            onQueryChange={props.onQueryChange}
            placeholder={props.placeholder}
            empty={props.empty}
            numbered={props.numbered}
            cursor={props.cursor}
            onCursorChange={props.onCursorChange}
            initialCursor={Math.max(
              0,
              props.items.findIndex(
                item =>
                  item.id === (props.initialItem ?? (remember() ? router.selections.get(props.title) : undefined)),
              ),
            )}
            onHighlight={item => {
              if (remember()) router.selections.set(props.title, item.id);
              props.onHighlight?.(item);
            }}
            visibleRows={size.visibleRows}
          />
        )}
      </Show>
    </Dialog>
  );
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

export function TextEntry(props: {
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
}) {
  const theme = useTheme();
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
  return (
    <>
      <Show when={stacked()} fallback={<TextLine>{`${props.label}: ${rendered()}`}</TextLine>}>
        <TextLine color={theme.color('foregroundMuted')}>{props.label}</TextLine>
        <TextLine>{`❯ ${rendered()}${!state().text && props.placeholder ? `  ${safeText(props.placeholder)}` : ''}`}</TextLine>
        <Show when={props.examples}>
          {examples => <TextLine color={theme.color('foregroundMuted')}>{examples()}</TextLine>}
        </Show>
      </Show>
      <Show when={validationError()}>{err => <TextLine color={theme.color('error')}>{err()}</TextLine>}</Show>
      {props.hint ? <KeyHint keys="" label={props.hint} /> : <KeyHint keys="Enter Esc" label="save · close" />}
    </>
  );
}

export function Detail(props: {text: string; visibleRows?: number; onBack?: () => void}) {
  const lines = createMemo(() => safeText(props.text.slice(0, 262144)).split('\n'));
  const [offset, setOffset] = createSignal(0);
  const limit = () => Math.max(1, props.visibleRows ?? 10);
  const max = () => Math.max(0, lines().length - limit());
  const start = () => Math.min(offset(), max());
  const page = () => Math.max(1, limit() - 1);
  const scrollTo = (next: number) => {
    setOffset(Math.max(0, Math.min(max(), next)));
  };
  createKeybindings({
    Select: {
      'select:accept': () => props.onBack?.(),
      'select:previous': stroke => {
        if (stroke.key === 'j' || stroke.key === 'k') return false;
        scrollTo(start() - 1);
      },
      'select:next': stroke => {
        if (stroke.key === 'j' || stroke.key === 'k') return false;
        scrollTo(start() + 1);
      },
      'select:pageUp': () => scrollTo(start() - page()),
      'select:pageDown': () => scrollTo(start() + page()),
      'select:first': () => scrollTo(0),
      'select:last': () => scrollTo(max()),
    },
  });
  return (
    <>
      <Box
        flexDirection="column"
        minWidth={0}
        onMouseScroll={event => {
          const scroll = event.scroll;
          if (scroll) setOffset(value => Math.max(0, Math.min(max(), value + (scroll.direction === 'up' ? -1 : 1))));
        }}
      >
        <TextLine>
          {lines()
            .slice(start(), start() + limit())
            .join('\n')}
        </TextLine>
      </Box>
      <TextLine>{`${start() + 1}–${Math.min(lines().length, start() + limit())}/${lines().length}${props.text.length > 262144 ? ' · truncated' : ''}`}</TextLine>
      <Show when={max() > 0 || props.onBack}>
        <KeyHint
          keys=""
          label={
            max() > 0
              ? props.onBack
                ? '↑/↓ · PgUp/PgDn · Home/End · Enter back'
                : '↑/↓ · PgUp/PgDn · Home/End'
              : 'Enter back'
          }
        />
      </Show>
    </>
  );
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

/** Input stays with the feature so tabs cannot steal text-entry or approval keys. */
export function DialogTabs(props: PanelTabsProps) {
  return <PanelTabs {...props} />;
}
