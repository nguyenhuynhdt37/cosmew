/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, onCleanup, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useOverlay, type OverlayContent} from '../../contexts/overlay';
import {useClientEvents} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, DialogFrame, Panel, TextLine, KeyHint, ListPicker, safeText, type PickerItem} from '../../ui';
import {PanelTabs, type PanelTabsProps} from '../../ui/panel-tabs';
import {describeDialogError} from '../../../core/features/picker/errors';
export {describeDialogError} from '../../../core/features/picker/errors';

export type DialogProps = {width?: number; visibleRows?: number};
export function usePicker() {
  const router = useOverlay();
  return {open: (id: string, content: OverlayContent) => router.open(id, content), close: () => router.close()};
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
    onTextKey?: (input: string, query: string, item: T | undefined) => boolean;
    placeholder?: string;
    numbered?: boolean;
    cursor?: number;
    onCursorChange?: (index: number) => void;
    onHighlight?: (item: T) => void;
    items: readonly T[];
    onSelect(item: T): void;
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
            hint={props.hint}
            filterable={props.filterable}
            showSearch={props.showSearch}
            onTextKey={props.onTextKey}
            placeholder={props.placeholder}
            numbered={props.numbered}
            cursor={props.cursor}
            onCursorChange={props.onCursorChange}
            initialCursor={Math.max(
              0,
              props.items.findIndex(item => item.id === router.selections.get(props.title)),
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
export function TextEntry(props: {
  label: string;
  onSubmit(value: string): void;
  hidden?: boolean;
  mask?: (value: string) => string;
  initialValue?: string;
  maxLength?: number;
  allowEmpty?: boolean;
}) {
  const [value, setValue] = createSignal(props.initialValue ?? '');
  createKeybindings(
    {
      Select: {
        'select:accept': () => {
          if (props.allowEmpty || value().trim()) {
            const submitted = value();
            setValue('');
            props.onSubmit(submitted);
          }
        },
      },
    },
    {
      onKey: (input, key) => {
        if (
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;
        if (key.backspace || key.delete) setValue(previous => Array.from(previous).slice(0, -1).join(''));
        else if (input)
          setValue(previous => (previous + safeText(input).replace(/\n/g, '')).slice(0, props.maxLength ?? 2048));
        else return;
        return true;
      },
    },
  );
  const display = () =>
    props.hidden ? '•'.repeat(Math.min(24, Array.from(value()).length)) : props.mask ? props.mask(value()) : value();
  return (
    <>
      <TextLine>{`${props.label}: ${display()}▏`}</TextLine>
      <KeyHint keys="Enter Esc" label="save · close" />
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
  return {run, busy, message, setMessage};
}
export function DialogTabs(props: PanelTabsProps) {
  return <PanelTabs {...props} />;
}
