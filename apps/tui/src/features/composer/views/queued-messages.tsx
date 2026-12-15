/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {textWidth} from '../../../platform/input/text';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTranslateText} from '../../../contexts/ui-language';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {Box, Text} from '../../../ui/primitives/primitives';
import {KeyHint} from '../../../ui/input/key-hint';
import {SectionHeader} from '../../../ui/layout/section-header';
import {safeText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';

/** Keep a compact preview of queued messages so it cannot displace the active prompt. */
export function QueuedMessages(props: {messages: readonly string[]; width: number}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const send = useBindingLabel('Chat', 'chat:sendNow');
  const sendKey = () => send().split('/')[0] ?? '';
  const limit = () => Math.max(1, Math.min(5, Math.floor((terminal().rows - 8) / 4)));
  const title = () => `${tr('Queued', 'Đang chờ gửi')} · ${props.messages.length}`;
  return (
    <Show when={props.messages.length > 0}>
      <Box flexDirection="column" width={props.width} paddingLeft={2} minWidth={0}>
        <SectionHeader
          title={title()}
          extra={
            <Show
              when={
                sendKey() !== 'unbound' &&
                textWidth(`${title()}  ${sendKey()} ${tr('send now', 'gửi ngay')}`) <= props.width - 2
              }
            >
              <KeyHint keys={sendKey()} label={tr('send now', 'gửi ngay')} />
            </Show>
          }
        />
        <For each={props.messages.slice(-limit())}>
          {message => (
            <Text wrap="truncate-end" color={ui.color('dim')} backgroundColor={ui.color('userMessage')}>
              {`❯ ${safeText(message).replace(/\s*\n\s*/g, ' ')}`}
            </Text>
          )}
        </For>
      </Box>
    </Show>
  );
}
