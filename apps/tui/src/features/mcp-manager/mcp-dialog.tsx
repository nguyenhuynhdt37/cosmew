/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {createMemo, createSignal, For, Show} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, Text} from '../../ui/primitives/primitives';
import {Panel} from '../../ui/layout/panel';
import {TextLine} from '../../ui/primitives/text-line';
import {useDialogRows} from '../../ui/dialog/dialog-layout';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {OptionList} from '../../ui/input/option-list';
import {useDialogRefresh, useDialogSize, type DialogProps} from '../../ui/dialog/picker-dialog';
import {McpManagerDialog} from './main';
import type {McpStudioTab} from './mcp-studio-tabs';
import {mcpRowText} from '../../shell/commands/result-lines';

export function McpDialog(
  props: DialogProps & {
    initialTab?: McpStudioTab;
    initialAdd?: boolean;
    embedded?: boolean;
    onClose?: () => void;
    onSubflowChange?: (locked: boolean) => void;
    onFullscreenChange?: (fullscreen: boolean) => void;
  },
) {
  return <McpManagerDialog {...props} fallback={<LegacyMcpDialog {...props} />} />;
}

/** Read-only metadata: no endpoint, environment or header values cross the snapshot. */
function LegacyMcpDialog(props: DialogProps & {embedded?: boolean}) {
  const tr = useTranslateText();
  const client = useClient();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();

  const report = createMemo(() => {
    revision();
    return client.mcpServers();
  });
  const servers = createMemo(() => [...report().servers].sort((a, b) => a.source.localeCompare(b.source)));
  const listRows = () => Math.max(1, Math.min(size.visibleRows, Math.floor(((availableRows() ?? 24) - 8) / 2)));
  const [cursor, setCursor] = createSignal(0);
  const [detail, setDetail] = createSignal(false);

  useKeymap({
    previous: () => {
      setCursor(n => Math.max(0, n - 1));
      setDetail(false);
    },
    next: () => {
      setCursor(n => Math.max(0, Math.min(report().servers.length - 1, n + 1)));
      setDetail(false);
    },
    submit: () => setDetail(v => !v),
  });

  const muted = () => theme.color('foregroundMuted');
  const first = () => Math.max(0, cursor() - listRows() + 1);
  const selected = () => servers()[cursor()];
  const visible = createMemo(() => servers().slice(first(), first() + listRows()));

  const content = () => (
    <>
      <Show when={!props.embedded}>
        <Text bold color={ui.color('rule')}>
          {tr('MCP servers', 'Máy chủ MCP')}
        </Text>
      </Show>
      <TextLine>{tr(`${report().servers.length} servers`, `${report().servers.length} máy chủ`)}</TextLine>
      <Show when={report().servers.length === 0}>
        <TextLine>{tr('No servers configured.', 'Chưa cấu hình máy chủ nào.')}</TextLine>
      </Show>
      <Box
        flexDirection="column"
        onMouseScroll={event => {
          if (servers().length > 0 && event.scroll) {
            const delta = event.scroll.direction === 'up' ? -1 : 1;
            setCursor(n => Math.max(0, Math.min(servers().length - 1, n + delta)));
            setDetail(false);
          }
        }}
      >
        <For each={visible()}>
          {(server, index) => (
            <Box
              flexDirection="column"
              onMouseDown={() => {
                setCursor(first() + index());
                setDetail(false);
              }}
            >
              <Show when={index() === 0 || servers()[first() + index() - 1]?.source !== server.source}>
                <TextLine color={muted()}>{server.source || tr('Unknown source', 'Chưa rõ nguồn')}</TextLine>
              </Show>
              <OptionList
                width={size.width - 4}
                cursor={cursor() === first() + index() ? 0 : -1}
                items={[
                  {
                    id: server.name,
                    label: mcpRowText({name: server.name, state: server.status, tools: server.toolCount}),
                    numbered: false,
                  },
                ]}
              />
            </Box>
          )}
        </For>
      </Box>
      <Show when={detail() && selected() ? selected() : undefined}>
        {sel => <TextLine color={muted()}>{tr(`Source: ${sel().source}`, `Nguồn: ${sel().source}`)}</TextLine>}
      </Show>
      <TextLine color={muted()}>
        {tr('Project files are not started.', 'Cosmew không khởi chạy máy chủ từ cấu hình dự án.')}
      </TextLine>
      <Show when={!report().supported.stdioManagement}>
        <TextLine color={muted()}>{tr('Stdio management: Not implemented', 'Quản lý stdio: chưa hỗ trợ')}</TextLine>
      </Show>
      <Show when={!report().supported.oauthManagement}>
        <TextLine color={muted()}>{tr('OAuth management: Not implemented', 'Quản lý OAuth: chưa hỗ trợ')}</TextLine>
      </Show>
      <TextLine color={muted()}>
        {tr('↑/↓ to navigate · Enter to view · Esc to close', '↑/↓ di chuyển · Enter xem · Esc đóng')}
      </TextLine>
    </>
  );

  return (
    <Show
      when={!props.embedded}
      fallback={
        <Box flexDirection="column" width="100%" minWidth={0}>
          {content()}
        </Box>
      }
    >
      <Panel width={size.width}>{content()}</Panel>
    </Show>
  );
}
