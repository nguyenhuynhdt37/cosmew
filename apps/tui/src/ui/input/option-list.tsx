/** @jsxImportSource @opentui/solid */
import {For, mergeProps} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box, Text} from '../primitives/primitives';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useUiTheme} from '../tokens/ui-theme';
import {safeText} from '../primitives/text-line';
import {markPanelControl} from '../primitives/panel-controls';
export interface OptionItem {
  id: string;
  label: string;
  content?: JSX.Element | (() => JSX.Element);
  description?: string;
  prefix?: string;
  numbered?: boolean;
  muted?: boolean;
}
export interface OptionListProps {
  items: readonly OptionItem[];
  cursor: number;
  onCursorChange?: (index: number) => void;
  isActive?: boolean;
  onWheel?: (direction: -1 | 1) => void;
  indent?: number;
  width?: number;
  start?: number;
  singleLine?: boolean;
}
/** Thao tác con trỏ chỉ làm nổi bật; xác nhận bằng bàn phím vẫn phải tường minh. */
export function OptionList(input: OptionListProps) {
  const props = mergeProps({indent: 0, start: 1, isActive: true}, input);
  const enabled = useInputEnabled(() => props.isActive);
  const theme = useTheme(),
    ui = useUiTheme();
  const shown = (at: number) =>
    props.items[at]?.numbered === false
      ? ''
      : `${props.start + props.items.slice(0, at).filter(i => i.numbered !== false).length}. `;
  return (
    <Box
      ref={markPanelControl}
      flexDirection="column"
      width={props.width}
      minWidth={0}
      onMouseScroll={event => {
        if (!enabled() || !event.scroll || !props.items.length) return;
        const direction = event.scroll.direction === 'up' ? -1 : 1;
        if (props.onWheel) props.onWheel(direction);
        else props.onCursorChange?.(Math.max(0, Math.min(props.items.length - 1, props.cursor + direction)));
      }}
    >
      <For each={props.items}>
        {(item, index) => (
          <Box
            flexDirection="column"
            minWidth={0}
            paddingLeft={props.indent}
            onMouseDown={() => {
              if (enabled()) props.onCursorChange?.(index());
            }}
          >
            <Box minWidth={0}>
              <Box flexShrink={0}>
                <Text color={index() === props.cursor ? ui.color('selected') : undefined}>
                  {index() === props.cursor ? '❯ ' : '  '}
                </Text>
                {shown(index()) ? <Text color={theme.color('foregroundMuted')}>{shown(index())}</Text> : null}
              </Box>
              <Box flexShrink={1} minWidth={0}>
                <Text
                  color={
                    index() === props.cursor
                      ? ui.color('selected')
                      : item.muted
                        ? theme.color('foregroundMuted')
                        : undefined
                  }
                  preserveWhitespace
                  wrap={props.singleLine ? 'truncate-end' : 'wrap'}
                >
                  {item.prefix ?? ''}
                  {typeof item.content === 'function' ? item.content() : (item.content ?? safeText(item.label))}
                </Text>
              </Box>
            </Box>
            {item.description ? (
              <Box paddingLeft={2 + shown(index()).length} minWidth={0}>
                <Text color={theme.color('foregroundMuted')} preserveWhitespace wrap="wrap">
                  {safeText(item.description)}
                </Text>
              </Box>
            ) : null}
          </Box>
        )}
      </For>
    </Box>
  );
}
