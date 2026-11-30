/** @jsxImportSource @opentui/solid */
import {usePaste} from '@opentui/solid';
import type {JSX} from '@opentui/solid';
import {createMemo, createSignal, onCleanup, Show} from 'solid-js';
import {McpManagementError} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import {createKeybindings, useKeymap, type Keystroke} from '../../contexts/keymap';
import type {Key} from '../../../core/hooks/keymap/key';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {DialogBody, DialogFrame, KeyHint, TextLine, safeText, wrapText} from '../../ui';
import {useDialogRows} from '../../ui/dialog-layout';
import {OptionList, type OptionItem} from '../../ui/option-list';
import {useDialogTask} from '../../ui/picker-dialog';

export type MenuRow = OptionItem & {choose?: () => void};
export const backHint = 'Enter select · Esc back';
export const toggleHint = 'Enter next · Space toggle · Esc back';

export function setupError(error: unknown, fallback: string): string {
  return error instanceof McpManagementError ? safeText(error.message) : fallback;
}

export function SetupFrame(props: {
  width: number;
  title: string;
  body?: JSX.Element;
  options?: JSX.Element;
  hint?: string;
  reviewArrows?: boolean;
}) {
  return (
    <DialogFrame
      width={props.width}
      header={{title: props.title}}
      body={<DialogBody arrowKeys={props.reviewArrows}>{props.body}</DialogBody>}
      options={props.options}
      footer={<KeyHint keys="" label={props.hint ?? backHint} essential />}
    />
  );
}

/** Fit whole, wrapped choices around the cursor and leave space for the pinned footer. */
export function SetupMenu(props: {
  rows: readonly MenuRow[];
  cursor: number;
  setCursor: (index: number) => void;
  width: number;
  reserve?: number;
  active?: boolean;
}) {
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const budget = () => Math.max(2, (dialogRows() ?? terminal().rows) - 4 - (props.reserve ?? 0));
  const window = createMemo(() => {
    const costs = props.rows.map(
      row =>
        wrapText(safeText((row.prefix ?? '') + row.label), props.width - 4).length +
        (row.description ? wrapText(safeText(row.description), props.width - 4).length : 0),
    );
    if (costs.reduce((sum, cost) => sum + cost, 0) <= budget()) return [0, costs.length] as const;
    const cursor = Math.max(0, Math.min(costs.length - 1, props.cursor));
    const limit = budget() - 1;
    let start = cursor;
    let end = cursor + 1;
    let total = costs[cursor] ?? 0;
    while (start > 0 && total + costs[start - 1]! <= limit) total += costs[--start]!;
    while (end < costs.length && total + costs[end]! <= limit) total += costs[end++]!;
    return [start, end] as const;
  });
  return (
    <>
      <OptionList
        width={props.width - 2}
        items={props.rows.slice(...window()).map(row => ({...row, numbered: false}))}
        cursor={props.cursor - window()[0]}
        onCursorChange={index => props.setCursor(window()[0] + index)}
        onWheel={direction => props.setCursor(Math.max(0, Math.min(props.rows.length - 1, props.cursor + direction)))}
        isActive={props.active}
      />
      <Show when={window()[0] > 0 || window()[1] < props.rows.length}>
        <KeyHint keys="↑/↓" label={`${window()[0] + 1}–${window()[1]} of ${props.rows.length}`} />
      </Show>
    </>
  );
}

export function useSetupMenu(
  rows: () => readonly MenuRow[],
  cursor: () => number,
  setCursor: (index: number) => void,
  back: () => void,
  active: () => boolean,
  submit = () => rows()[cursor()]?.choose?.(),
) {
  useKeymap(
    {
      previous: () => setCursor(Math.max(0, cursor() - 1)),
      next: () => setCursor(Math.max(0, Math.min(rows().length - 1, cursor() + 1))),
      submit,
      close: back,
    },
    {isActive: active},
  );
}

const decoder = new TextDecoder();

/** Controlled entry lets a parent retain drafts when the user goes back. */
export function useMcpInput(props: {
  value: () => string;
  onInput: (value: string) => void;
  submit: () => void;
  back: () => void;
  active: () => boolean;
  multiline?: boolean;
}) {
  const enabled = useInputEnabled(props.active);
  const limit = props.multiline ? 64 * 1024 + 1 : 4096;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const append = (raw: string) => {
    // Leave a multiline snippet's whitespace intact for parser validation.
    const text = props.multiline ? raw.replace(/\r\n?/g, '\n') : safeText(raw).replace(/[\r\n]/g, '');
    props.onInput((props.value() + text).slice(0, limit));
  };
  usePaste(event => {
    if (!enabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    append(decoder.decode(event.bytes));
  });
  const onKey = (input: string, key: Key) => {
    if (key.eventType === 'release') return;
    if ((key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v') {
      void readClipboardText()
        .then(text => {
          if (mounted && enabled() && text) append(text);
        })
        .catch(() => undefined);
      return true;
    }
    if (key.ctrl && input.toLowerCase() === 'u') {
      props.onInput('');
      return true;
    }
    if (props.multiline && key.return && key.shift) {
      append('\n');
      return true;
    }
    if (
      key.escape ||
      key.return ||
      key.ctrl ||
      key.meta ||
      key.super ||
      key.tab ||
      key.upArrow ||
      key.downArrow ||
      key.leftArrow ||
      key.rightArrow
    )
      return;
    if (key.backspace || key.delete) {
      const value = props.value();
      const last = value.at(-1)?.charCodeAt(0);
      props.onInput(value.slice(0, last !== undefined && last >= 0xdc00 && last <= 0xdfff ? -2 : -1));
    } else if (input) append(input);
    else return;
    return true;
  };
  createKeybindings(
    {
      Select: {
        'select:accept': (stroke: Keystroke) => {
          if (props.multiline && stroke.shift) append('\n');
          else props.submit();
        },
        'select:cancel': props.back,
      },
    },
    {isActive: props.active, onKey, rawFirst: true},
  );
  // Non-printable editing commands fall through normal keymap dispatch.
  createKeybindings({}, {isActive: props.active, onKey});
}

export function SetupWarnings(props: {problems: readonly string[]}) {
  const theme = useTheme();
  return (
    <Show when={props.problems.length}>
      <TextLine color={theme.color('warning')}>{props.problems.map(problem => `⚠ ${problem}`).join('\n')}</TextLine>
    </Show>
  );
}

export function DiscardForm(props: {width: number; keep: () => void; discard: () => void}) {
  const [cursor, setCursor] = createSignal(0);
  const rows: MenuRow[] = [
    {id: 'keep', label: 'Keep editing', choose: props.keep},
    {id: 'discard', label: 'Discard draft', choose: props.discard},
  ];
  useSetupMenu(
    () => rows,
    cursor,
    setCursor,
    props.keep,
    () => true,
  );
  return (
    <SetupFrame
      width={props.width}
      title="Discard this draft?"
      options={<SetupMenu width={props.width} rows={rows} cursor={cursor()} setCursor={setCursor} />}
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
