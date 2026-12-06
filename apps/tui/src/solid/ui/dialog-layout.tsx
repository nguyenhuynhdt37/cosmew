/** @jsxImportSource @opentui/solid */
import {createContext, createSignal, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box} from './primitives';
import {useTerminalSize} from '../contexts/terminal-size';
import {useTheme} from '../contexts/theme';
import {useKeybindings} from '../contexts/keymap';
import {spacing, type DialogFrameSpec} from './design';
import {SectionHeader} from './section-header';
import {KeyHint} from './key-hint';
import {Rule} from './rule';

const DialogRows = createContext<Accessor<number | undefined>>(() => undefined);
export const useDialogRows = () => useContext(DialogRows);
export function LiveDialog(props: {rows?: number; children: JSX.Element}) {
  const theme = useTheme();
  return (
    <DialogRows.Provider value={() => props.rows}>
      <Box
        flexDirection="column"
        width="100%"
        maxHeight={props.rows}
        minHeight={0}
        flexShrink={0}
        overflow="hidden"
        backgroundColor={theme.color('background')}
      >
        {props.children}
      </Box>
    </DialogRows.Provider>
  );
}

const BodyRows = createContext<Accessor<number>>(() => 1);
export const useDialogBodyRows = () => useContext(BodyRows);

/** Only the body gives up rows on resize. Pinned regions measure their actual terminal rows. */
export function DialogFrame(
  props: DialogFrameSpec<JSX.Element> & {
    width: number;
    accent?: string;
    ruleGlyph?: '─' | '▔' | false;
    headerExtra?: JSX.Element;
  },
) {
  const rows = useDialogRows();
  const terminal = useTerminalSize();
  const theme = useTheme();
  const [top, setTop] = createSignal(1);
  const [bottom, setBottom] = createSignal(0);
  const available = () =>
    Math.max(0, (rows() ?? terminal().rows) - Number(props.ruleGlyph !== false) - top() - bottom());
  return (
    <Box
      width={props.width}
      flexDirection="column"
      flexShrink={0}
      minWidth={0}
      overflow="hidden"
      backgroundColor={theme.color('background')}
    >
      {props.ruleGlyph === false ? null : (
        <Rule width={props.width} color={props.accent} glyph={props.ruleGlyph ?? '─'} />
      )}
      <Box
        flexDirection="column"
        width="100%"
        paddingX={spacing.inset}
        minWidth={0}
        overflow="hidden"
        backgroundColor={theme.color('background')}
      >
        <Box
          flexDirection="column"
          width="100%"
          flexShrink={0}
          backgroundColor={theme.color('background')}
          onSizeChange={function () {
            setTop(this.height);
          }}
        >
          <SectionHeader {...props.header} accent={props.accent} extra={props.headerExtra} />
          {props.subject}
        </Box>
        <BodyRows.Provider value={available}>{props.body}</BodyRows.Provider>
        <Box
          flexDirection="column"
          width="100%"
          flexShrink={0}
          backgroundColor={theme.color('background')}
          onSizeChange={function () {
            setBottom(this.height);
          }}
        >
          {props.options}
          {props.footer}
        </Box>
      </Box>
    </Box>
  );
}

/** Page keys review details while Up/Down keep moving the selection. */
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
  const scroll = (step: number) => void setOffset(Math.max(0, Math.min(max(), start() + step)));
  useKeybindings(
    {
      Select: {
        'select:pageUp': () => scroll(-Math.max(1, visible() - 1)),
        'select:pageDown': () => scroll(Math.max(1, visible() - 1)),
        ...(props.arrowKeys
          ? {
              'select:previous': () => scroll(-1),
              'select:next': () => scroll(1),
              'select:first': () => void setOffset(0),
              'select:last': () => void setOffset(max()),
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
