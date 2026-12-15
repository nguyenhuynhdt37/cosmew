/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {KeyHint} from '../../../ui/input/key-hint';
import {safeText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {isPrimaryClick} from '../status/helpers';
import type {ComposerFooterAction} from '../status/types';
import type {ComposerController} from '../use-composer';

export interface HeroFooterProps {
  controller: ComposerController;
  outerWidth: number;
  accentBarColor?: string;
  effort: string;
  displayValue: string;
  mode: 'bash' | 'prompt';
  inputEnabled: boolean;
  onFooterAction?: (action: ComposerFooterAction) => void;
}

export function HeroFooter(props: HeroFooterProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const tr = useTranslateText();
  const trigger = (action: ComposerFooterAction) =>
    props.onFooterAction
      ? (event: MouseEvent) => {
          if (!props.inputEnabled || !isPrimaryClick(event)) return;
          event.stopPropagation();
          props.onFooterAction?.(action);
        }
      : undefined;

  return (
    <>
      <Box width={props.outerWidth} height={1} flexShrink={0}>
        <Text color={props.accentBarColor}>{'┃'}</Text>
      </Box>
      <Box width={props.outerWidth} height={1} flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <Box flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={1} minWidth={0}>
          <Text flexShrink={0} color={props.accentBarColor}>
            {'┃ '}
          </Text>
          <Show
            when={props.controller.vimMode}
            fallback={
              <>
                <Text
                  flexShrink={1}
                  wrap="truncate-end"
                  color={props.controller.status.selection?.modelId ? theme.color('foreground') : ui.color('warning')}
                  onMouseDown={trigger('model')}
                >
                  {safeText(props.controller.status.selection?.modelId ?? tr('No model selected', 'Chưa chọn mô hình'))}
                </Text>
                <Show when={props.effort}>
                  {level => (
                    <>
                      <Text flexShrink={0} color={ui.color('dim')}>
                        {' · '}
                      </Text>
                      <Text flexShrink={0} color={ui.color('thinking')} onMouseDown={trigger('effort')}>
                        {`◐ ${level()}`}
                      </Text>
                    </>
                  )}
                </Show>
                <Show when={props.controller.status.fastMode}>
                  <Text flexShrink={0} color={ui.color('dim')}>
                    {' · '}
                  </Text>
                  <Text flexShrink={0} color={theme.color('warning')} onMouseDown={trigger('fast')}>
                    {tr('⚡ fast', '⚡ nhanh')}
                  </Text>
                </Show>
              </>
            }
          >
            {vim => (
              <Text flexShrink={0} color={ui.color('dim')}>
                {`-- ${vim()} --${props.controller.vimPending ? ` ${props.controller.vimPending}` : ''}`}
              </Text>
            )}
          </Show>
        </Box>
        <Box flexDirection="row" flexWrap="no-wrap" flexShrink={0} marginLeft={2}>
          <Show
            when={props.controller.items.length > 0}
            fallback={
              <>
                <Show when={props.controller.startupSuggestion && !props.displayValue}>
                  <Text flexShrink={0} color={ui.color('dim')}>
                    <KeyHint keys="Tab" label={tr('accept', 'chấp nhận')} />
                    {' · '}
                  </Text>
                </Show>
                <Text flexShrink={0} color={ui.color('dim')}>
                  <KeyHint keys="Enter" label={props.mode === 'bash' ? tr('run', 'chạy') : tr('send', 'gửi')} />
                  {' · '}
                </Text>
                <Text flexShrink={0} color={ui.color('dim')} onMouseDown={trigger('cycleMode')}>
                  <KeyHint keys="Shift+Tab" label={tr('mode', 'chế độ')} />
                </Text>
              </>
            }
          >
            <Text flexShrink={0} color={ui.color('dim')}>
              <KeyHint
                keys="enter"
                label={
                  props.controller.selected < 0
                    ? tr('send as typed', 'gửi nội dung đã nhập')
                    : props.controller.completionRunsCommand
                      ? tr('run', 'chạy')
                      : tr('insert', 'chèn')
                }
              />
              {' · '}
              <KeyHint keys="tab" label={tr('complete', 'hoàn thành')} />
              {' · '}
              <KeyHint keys="↑/↓" label={tr('select', 'chọn')} />
              {' · '}
              <KeyHint keys="esc" label={tr('dismiss', 'đóng')} />
            </Text>
          </Show>
        </Box>
      </Box>
    </>
  );
}
