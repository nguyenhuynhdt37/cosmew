/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, onCleanup, Show} from 'solid-js';
import {usePaste, type JSX} from '@opentui/solid';
import {useTerminalSize} from '../contexts/terminal-size';
import {useOverlay} from '../contexts/overlay';
import {useClientEvents} from '../contexts/client';
import {useInputEnabled} from '../contexts/input-scope';
import {createKeybindings, useKeymap} from '../contexts/keymap';
import {useTheme} from '../contexts/theme';
import {Box} from './primitives';
import {DialogFrame} from './dialog-layout';
import {Panel} from './panel';
import {TextLine, safeText} from './text-line';
import {KeyHint} from './key-hint';
import {ListPicker, type PickerItem} from './list-picker';
import {PanelTabs, type PanelTabsProps} from './panel-tabs';
import {backspaceUnicode} from './use-filterable-list';
import {readClipboardText} from '../../clipboard';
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

export interface DialogViewProps extends DialogProps {
  title: string;
  children: JSX.Element;
  message?: string;
  tone?: 'info' | 'accent';
  ruleStyle?: 'panel' | 'dialog';
  step?: string;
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
        <Panel title={props.title} width={size.width} focused tone={props.tone} ruleStyle={props.ruleStyle}>
          {content()}
        </Panel>
      }
    >
      {step => (
        <DialogFrame
          width={size.width}
          header={{title: props.title, subtitle: step()}}
          options={content()}
          footer={props.footer}
        />
      )}
    </Show>
  );
}

export function PickerDialog<T extends PickerItem>(
  props: DialogProps & {
    title: string;
    step?: string;
    footer?: JSX.Element;
    hint?: string | false;
    filterable?: boolean;
    showSearch?: boolean;
    keepDescriptions?: boolean;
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
  },
) {
  const size = useDialogSize(props);
  const router = useOverlay();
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
              props.items.findIndex(item => item.id === (props.initialItem ?? router.selections.get(props.title))),
            )}
            onHighlight={item => {
              router.selections.set(props.title, item.id);
              props.onHighlight?.(item);
            }}
            visibleRows={size.visibleRows}
          />
        )}
      </Show>
    </Dialog>
  );
}

const pasteTextDecoder = new TextDecoder();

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
  const [value, setValue] = createSignal(props.initialValue ?? '');
  const [validationError, setValidationError] = createSignal('');
  const maxLength = () => props.maxLength ?? 2048;
  const appendText = (raw: string, fromPaste: boolean) => {
    const clean = fromPaste
      ? sanitizePastedEntry(raw, Boolean(props.stripWhitespace))
      : safeText(raw).replace(/[\r\n]/g, '');
    if (!clean) return;
    setValidationError('');
    setValue(previous => {
      const combined = previous + clean;
      const normalized = fromPaste && props.stripWhitespace ? combined.trim() : combined;
      return normalized.slice(0, maxLength());
    });
  };
  let pastingClipboard = false;
  let submitting = false;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
    setValue('');
  });
  const pasteFromClipboard = () => {
    if (pastingClipboard) return;
    pastingClipboard = true;
    const reader = props.readClipboard ?? readClipboardText;
    void Promise.resolve()
      .then(() => reader())
      .then(text => {
        if (mounted && text) appendText(text, true);
      })
      .catch(() => {
        /* Clipboard unavailable on this host; ignore silently. */
      })
      .finally(() => {
        pastingClipboard = false;
      });
  };
  const pasteEnabled = useInputEnabled();
  usePaste(event => {
    if (!pasteEnabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    appendText(pasteTextDecoder.decode(event.bytes), true);
  });
  createKeybindings(
    {
      Select: {
        'select:accept': () => {
          if (submitting) return;
          const raw = value();
          const submitted = props.stripWhitespace ? raw.trim() : raw;
          if (!props.allowEmpty && !submitted.trim()) return;
          if (props.validate) {
            const problem = props.validate(submitted);
            if (problem) {
              setValidationError(problem);
              return;
            }
          }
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
                  if (mounted && resolved !== false && props.clearOnSubmit !== false && value() === raw) setValue('');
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
          if (result !== false && props.clearOnSubmit !== false && value() === raw) setValue('');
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
      onKey: (input, key) => {
        if (key.eventType === 'release') return;
        const lower = input.toLowerCase();
        if ((key.ctrl || key.super || key.meta) && lower === 'v') {
          pasteFromClipboard();
          return true;
        }
        if (
          key.ctrl ||
          key.meta ||
          key.super ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;
        if (key.backspace || key.delete) {
          setValidationError('');
          setValue(previous => backspaceUnicode(previous));
        } else if (input) appendText(input, input.length > 1 || /[\r\n]/.test(input));
        else return;
        return true;
      },
    },
  );
  const display = () =>
    props.hidden ? maskSecretValue(value(), props.revealLast ?? 0) : props.mask ? props.mask(value()) : value();
  const stacked = () => Boolean(props.multiline || props.examples !== undefined || props.label.length > 28);
  return (
    <>
      <Show when={stacked()} fallback={<TextLine>{`${props.label}: ${display()}▏`}</TextLine>}>
        <TextLine color={theme.color('foregroundMuted')}>{props.label}</TextLine>
        <TextLine>{`❯ ${display()}▏${!value() && props.placeholder ? `  ${safeText(props.placeholder)}` : ''}`}</TextLine>
        <Show when={props.examples}>
          {examples => <TextLine color={theme.color('foregroundMuted')}>{examples()}</TextLine>}
        </Show>
      </Show>
      <Show when={validationError()}>{err => <TextLine color={theme.color('warning')}>{err()}</TextLine>}</Show>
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
  useKeymap({
    submit: () => props.onBack?.(),
    previous: () => setOffset(Math.max(0, start() - 1)),
    next: () => setOffset(Math.min(max(), start() + 1)),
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
