/** @jsxImportSource @opentui/solid */
import {createSignal, onCleanup, Show, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {FutrynError} from '@cosmew/contracts';
import {useClientEvents} from '../contexts/client';
import {createKeybindings, useKeymap} from '../contexts/keymap';
import {useOverlay} from '../contexts/overlay';
import {useTheme} from '../contexts/theme';
import {Box} from './primitives';
import {Panel} from './panel';
import {ListPicker, type PickerItem} from './list-picker';
import {TextLine, safeText} from './text-line';
import {KeyHint} from './key-hint';
import {PanelTabs, type PanelTabsProps} from './panel-tabs';
import {useDialogSize, type DialogProps} from '../features/picker';

export {useDialogSize, type DialogProps};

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

/** Keep feature reads event driven; rendering never invokes discovery or other I/O. */
export function useDialogRefresh(): {revision: Accessor<number>; refresh: () => void} {
  const [revision, setRevision] = createSignal(0);
  const refresh = () => setRevision(n => n + 1);
  useClientEvents({
    reactive: event => {
      if (!['streaming', 'reasoning', 'tool', 'thinking'].includes(event.kind)) refresh();
    },
    interaction: refresh,
    subagent: refresh,
  });
  return {revision, refresh};
}

export function Dialog(
  props: DialogProps & {
    title: string;
    children: JSX.Element;
    message?: string;
    tone?: 'info' | 'accent';
    ruleStyle?: 'panel' | 'dialog';
  },
) {
  const size = useDialogSize(props);
  const theme = useTheme();
  return (
    <Panel title={props.title} width={size.width} focused tone={props.tone} ruleStyle={props.ruleStyle}>
      {props.children}
      <Show when={props.message}>{message => <TextLine color={theme.color('warning')}>{message()}</TextLine>}</Show>
    </Panel>
  );
}

export function PickerDialog<T extends PickerItem>(
  props: DialogProps & {
    title: string;
    hint?: string | false;
    filterable?: boolean;
    showSearch?: boolean;
    onTextKey?: (input: string, query: string, item: T | undefined) => boolean;
    placeholder?: string;
    empty?: string;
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
    <Dialog title={props.title} width={size.width} visibleRows={size.visibleRows} message={props.message}>
      {props.children}
      <Show when={props.title} keyed>
        {title => (
          <ListPicker
            items={props.items}
            onSelect={props.onSelect}
            hint={props.hint}
            filterable={props.filterable}
            showSearch={props.showSearch}
            onTextKey={props.onTextKey}
            placeholder={props.placeholder}
            empty={props.empty}
            numbered={props.numbered}
            cursor={props.cursor}
            onCursorChange={props.onCursorChange}
            initialCursor={Math.max(
              0,
              props.items.findIndex(item => item.id === router.selections.get(title)),
            )}
            onHighlight={item => {
              router.selections.set(title, item.id);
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
  const maxLength = () => props.maxLength ?? 2048;
  useKeymap({
    submit: () => {
      const current = value();
      if (props.allowEmpty || current.trim()) {
        setValue('');
        props.onSubmit(current);
      }
    },
  });
  createKeybindings(
    {},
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
        if (key.backspace || key.delete) {
          setValue(s => Array.from(s).slice(0, -1).join(''));
          return true;
        }
        if (input) {
          setValue(s => (s + safeText(input).replace(/\n/g, '')).slice(0, maxLength()));
          return true;
        }
      },
    },
  );
  const display = () => {
    const current = value();
    return props.hidden
      ? '•'.repeat(Math.min(24, Array.from(current).length))
      : props.mask
        ? props.mask(current)
        : current;
  };
  return (
    <>
      <TextLine>{`${props.label}: ${display()}▏`}</TextLine>
      <KeyHint keys="Enter Esc" label="save · close" />
    </>
  );
}

export function Detail(props: {text: string; visibleRows?: number; onBack?: () => void}) {
  const lines = () => safeText(props.text.slice(0, 262144)).split('\n');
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
          if (event.scroll) {
            const delta = event.scroll.direction === 'up' ? -1 : 1;
            setOffset(value => Math.max(0, Math.min(max(), value + delta)));
          }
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

export function describeDialogError(error: unknown): string {
  return error instanceof FutrynError
    ? error.code === 'UNSUPPORTED'
      ? `${error.code}: ${error.message}`
      : `${error.code}: Action failed; review current state and retry.`
    : 'Action failed; review current state and retry.';
}

/** Input stays with the feature so tabs cannot steal text-entry or approval keys. */
export function DialogTabs(props: PanelTabsProps) {
  return <PanelTabs {...props} />;
}
