/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Show} from 'solid-js';
import {createKeybindings} from '../../contexts/keymap';
import {KeyHint} from '../input/key-hint';
import {Box} from '../primitives/primitives';
import {TextLine, safeText} from '../primitives/text-line';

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
      'select:accept': () => {
        props.onBack?.();
      },
      'select:previous': stroke => {
        if (stroke.key === 'j' || stroke.key === 'k') return false;
        scrollTo(start() - 1);
      },
      'select:next': stroke => {
        if (stroke.key === 'j' || stroke.key === 'k') return false;
        scrollTo(start() + 1);
      },
      'select:pageUp': () => {
        scrollTo(start() - page());
      },
      'select:pageDown': () => {
        scrollTo(start() + page());
      },
      'select:first': () => {
        scrollTo(0);
      },
      'select:last': () => {
        scrollTo(max());
      },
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
