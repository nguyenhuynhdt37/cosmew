/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For} from 'solid-js';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {Box, safeText, TextLine, wrapText} from '../../ui';

/** A bounded live tail. Manual scrolling pauses follow; reaching the end resumes it. */
export function TaskOutput(props: {text: string; width: number; visibleRows: number; onBack(): void}) {
  const lines = createMemo(() => wrapText(safeText(props.text.slice(-8192)) || '(No output yet)', props.width));
  const count = () => Math.max(1, props.visibleRows);
  const max = () => Math.max(0, lines().length - count());
  const [offset, setOffset] = createSignal<number | null>(null);
  const start = () => (offset() === null ? max() : Math.min(offset()!, max()));
  const move = (delta: number) => {
    const next = Math.max(0, Math.min(max(), start() + delta));
    setOffset(next === max() ? null : next);
  };
  const top = () => {
    setOffset(max() ? 0 : null);
  };
  const bottom = () => {
    setOffset(null);
  };
  const page = () => Math.max(1, Math.floor(count() / 2));

  createKeybindings({
    Select: {
      'select:previous': () => move(-1),
      'select:next': () => move(1),
      'select:pageUp': () => move(-page()),
      'select:pageDown': () => move(page()),
      'select:first': top,
      'select:last': bottom,
      'select:accept': () => props.onBack(),
      'select:cancel': () => {
        props.onBack();
      },
    },
    Scroll: {
      'scroll:lineUp': () => move(-1),
      'scroll:lineDown': () => move(1),
      'scroll:pageUp': () => move(-page()),
      'scroll:pageDown': () => move(page()),
      'scroll:top': top,
      'scroll:bottom': bottom,
    },
  });

  const followKey = useBindingLabel('Select', 'select:last');
  const visible = createMemo(() => lines().slice(start(), start() + count()));

  return (
    <>
      <Box
        flexDirection="column"
        width={props.width}
        minWidth={0}
        onMouseScroll={event => {
          if (event.scroll) move(event.scroll.direction === 'up' ? -1 : 1);
        }}
      >
        <For each={visible()}>
          {line => (
            <TextLine width={props.width} wrap="truncate-end">
              {line || ' '}
            </TextLine>
          )}
        </For>
      </Box>
      <TextLine width={props.width} wrap="truncate-end">
        {`${start() + 1}–${Math.min(lines().length, start() + count())}/${lines().length} · ${offset() === null ? 'following' : `${followKey()} follow`}`}
      </TextLine>
    </>
  );
}
