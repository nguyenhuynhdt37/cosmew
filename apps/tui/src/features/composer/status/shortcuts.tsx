/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For} from 'solid-js';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {DialogFrame} from '../../../ui/dialog/dialog-layout';
import {KeyHint} from '../../../ui/input/key-hint';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {createKeybindings} from '../../../contexts/keymap';
import {buildShortcutListRows} from './helpers';

export function ShortcutList(props: {columns: readonly (readonly string[])[]; width: number}) {
  const terminal = useTerminalSize();
  const tr = useTranslateText();
  const [offset, setOffset] = createSignal(0);
  const padding = () => (props.width >= 6 ? 1 : 0);
  const width = () => Math.max(1, props.width - padding() * 4);
  const rows = createMemo(() => buildShortcutListRows(props.columns, props.width, width(), tr));
  const available = () => Math.max(2, terminal().rows - 7);
  const clipped = () => rows().length > available();
  const limit = () => available() - Number(clipped());
  const max = () => Math.max(0, rows().length - limit());
  const first = () => Math.min(offset(), max());
  const scroll = (delta: number) => void setOffset(Math.max(0, Math.min(max(), first() + delta)));
  createKeybindings(
    {},
    {
      rawFirst: true,
      onKey: (_input, key) => {
        if (!clipped() || key.eventType === 'release' || (!key.pageUp && !key.pageDown)) return;
        scroll((key.pageUp ? -1 : 1) * limit());
        return true;
      },
    },
  );
  const ui = useUiTheme();
  return (
    <Box
      width={props.width}
      paddingX={padding()}
      minWidth={0}
      flexDirection="column"
      onMouseScroll={event => {
        if (event.scroll) scroll(event.scroll.direction === 'up' ? -1 : 1);
      }}
    >
      <DialogFrame
        width={Math.max(1, props.width - padding() * 2)}
        ruleGlyph={false}
        header={{title: tr('Shortcuts · Esc close', 'Phím tắt · Esc để đóng')}}
        body={
          <For each={rows().slice(first(), first() + limit())}>
            {label => (
              <Text color={ui.color('dim')} wrap="truncate-end" minWidth={0}>
                {label}
              </Text>
            )}
          </For>
        }
        footer={
          clipped() ? (
            <Text wrap="truncate-end" minWidth={0}>
              <KeyHint
                keys="PgUp/PgDn"
                label={tr(`· +${rows().length - limit()} more lines`, `· còn ${rows().length - limit()} dòng`)}
              />
            </Text>
          ) : undefined
        }
      />
    </Box>
  );
}
