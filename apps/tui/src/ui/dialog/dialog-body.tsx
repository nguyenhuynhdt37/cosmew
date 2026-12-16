/** @jsxImportSource @opentui/solid */
import {createSignal} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useKeybindings} from '../../contexts/keymap';
import {KeyHint} from '../input/key-hint';
import {Box} from '../primitives/primitives';
import {useDialogBodyRows} from './dialog-context';

/** Các phím Page dùng để xem chi tiết trong khi Lên/Xuống tiếp tục di chuyển lựa chọn. */
export function DialogBody(props: {
  children: JSX.Element;
  maxRows?: number;
  active?: boolean;
  wheelStep?: number;
  arrowKeys?: boolean;
}) {
  const available = useDialogBodyRows();
  const [height, setHeight] = createSignal(0);
  const [offset, setOffset] = createSignal(0);
  const budget = () => Math.min(available(), props.maxRows ?? Infinity);
  const clipped = () => height() > budget();
  const visible = () => Math.max(0, Math.min(height(), budget() - Number(clipped())));
  const max = () => Math.max(0, height() - visible());
  const start = () => Math.min(offset(), max());
  const below = () => Math.max(0, height() - start() - visible());
  const scroll = (step: number) => {
    setOffset(Math.max(0, Math.min(max(), start() + step)));
  };
  useKeybindings(
    {
      Select: {
        'select:pageUp': () => {
          scroll(-Math.max(1, visible() - 1));
        },
        'select:pageDown': () => {
          scroll(Math.max(1, visible() - 1));
        },
        ...(props.arrowKeys
          ? {
              'select:previous': () => {
                scroll(-1);
              },
              'select:next': () => {
                scroll(1);
              },
              'select:first': () => {
                setOffset(0);
              },
              'select:last': () => {
                setOffset(max());
              },
            }
          : {}),
      },
    },
    {isActive: () => props.active !== false && clipped()},
  );
  return (
    <Box
      flexDirection="column"
      flexShrink={0}
      maxHeight={budget()}
      overflow="hidden"
      minWidth={0}
      onMouseScroll={event => {
        if (props.active !== false && event.scroll)
          scroll((event.scroll.direction === 'up' ? -1 : 1) * (props.wheelStep ?? 1));
      }}
    >
      <Box height={visible()} overflow="hidden" flexShrink={0} minWidth={0}>
        <Box
          position="absolute"
          top={-start()}
          width="100%"
          flexDirection="column"
          flexShrink={0}
          onSizeChange={function () {
            setHeight(this.height);
          }}
        >
          {props.children}
        </Box>
      </Box>
      {clipped() ? (
        <KeyHint
          keys=""
          label={
            props.arrowKeys
              ? `${start() + 1}–${start() + visible()} of ${height()} · ↑/↓ · PgUp/PgDn`
              : start() === 0
                ? `+${below()} more lines · PgUp/PgDn`
                : below() > 0
                  ? `↑ ${start()} above · +${below()} more lines · PgUp/PgDn`
                  : `↑ ${start()} more lines above · PgUp/PgDn`
          }
        />
      ) : null}
    </Box>
  );
}
