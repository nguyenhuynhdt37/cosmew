/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {historyScopeLabel} from '../logic';
import {HISTORY_SCOPES, type HistoryScope} from '../types';

export interface HistoryHeaderProps {
  title: string;
  scope: HistoryScope;
  counter: string;
  language: 'en' | 'vi';
  width: number;
  onScopeChange?: (scope: HistoryScope) => void;
}

/** Thanh tiêu đề bảng Ctrl+R: tên bảng, cụm pill chọn phạm vi bấm chuột được và bộ đếm kết quả. */
export function HistoryHeader(props: HistoryHeaderProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const compact = () => props.width < 58;

  return (
    <Box flexDirection="row" justifyContent="space-between" width={props.width} minWidth={0}>
      <Box flexDirection="row" flexShrink={1} minWidth={0} gap={1}>
        <Text bold color={theme.color('foreground')} wrap="truncate-end">
          {props.title}
        </Text>
        <Show
          when={!compact()}
          fallback={
            <Box
              paddingX={1}
              backgroundColor={theme.colors ? theme.color('selection') : undefined}
              onMouseDown={event => {
                if (event.button !== 0) return;
                event.stopPropagation();
                const next = HISTORY_SCOPES[(HISTORY_SCOPES.indexOf(props.scope) + 1) % HISTORY_SCOPES.length]!;
                props.onScopeChange?.(next);
              }}
            >
              <Text bold color={ui.color('selected')}>
                {historyScopeLabel(props.scope, props.language)}
              </Text>
            </Box>
          }
        >
          <Box flexDirection="row" flexShrink={0} gap={1} paddingLeft={1}>
            <For each={HISTORY_SCOPES}>
              {item => {
                const active = () => item === props.scope;
                return (
                  <Box
                    paddingX={1}
                    backgroundColor={active() && theme.colors ? theme.color('selection') : undefined}
                    onMouseDown={event => {
                      if (event.button !== 0) return;
                      event.stopPropagation();
                      props.onScopeChange?.(item);
                    }}
                  >
                    <Text bold={active()} color={active() ? ui.color('selected') : ui.color('dim')}>
                      {historyScopeLabel(item, props.language)}
                    </Text>
                  </Box>
                );
              }}
            </For>
          </Box>
        </Show>
      </Box>
      <Box flexShrink={0} paddingLeft={1}>
        <Text color={ui.color('dim')}>{props.counter}</Text>
      </Box>
    </Box>
  );
}

export interface HistoryFilterBoxProps {
  query: string;
  rendered: {before: string; after: string};
  placeholder: string;
  clearLabel: string;
  showClear: boolean;
  width: number;
  onClear?: () => void;
}

/** Ô lọc bo góc căn khít chiều rộng nội dung, hiển thị con trỏ đúng vị trí và nút xóa nhanh. */
export function HistoryFilterBox(props: HistoryFilterBoxProps) {
  const theme = useTheme();
  const ui = useUiTheme();

  return (
    <Box
      flexDirection="row"
      justifyContent="space-between"
      borderStyle="round"
      borderColor={props.query ? ui.color('selected') : ui.color('accent')}
      width={props.width}
      paddingX={1}
      minWidth={0}
    >
      <Box flexDirection="row" flexGrow={1} minWidth={0}>
        <Text color={props.query ? ui.color('selected') : ui.color('dim')}>{'⌕ '}</Text>
        <Show
          when={props.query}
          fallback={
            <Text color={ui.color('dim')} wrap="truncate-end">
              <Text color={ui.color('accent')}>{'▏'}</Text>
              {props.placeholder}
            </Text>
          }
        >
          <Text color={theme.color('foreground')} wrap="truncate-end" flexGrow={1} minWidth={0}>
            {props.rendered.before}
            <Text color={ui.color('accent')}>{'▏'}</Text>
            {props.rendered.after}
          </Text>
        </Show>
      </Box>
      <Show when={props.showClear}>
        <Box
          flexShrink={0}
          paddingLeft={1}
          onMouseDown={event => {
            if (event.button !== 0) return;
            event.stopPropagation();
            props.onClear?.();
          }}
        >
          <Text color={ui.color('dim')}>{props.clearLabel}</Text>
        </Box>
      </Show>
    </Box>
  );
}
