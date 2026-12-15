/** @jsxImportSource @opentui/solid */
import {For} from 'solid-js';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {SectionHeader} from '../../../ui/layout/section-header';
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText, wrapText} from '../../../ui/primitives/text-line';
import type {ContextDetailsViewProps} from '../types';

export function ContextDetailsView(props: ContextDetailsViewProps) {
  const theme = useTheme();
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const muted = () => theme.color('foregroundMuted');
  const width = () => props.width ?? terminal().columns;
  const limit = () => Math.max(4, props.visibleRows ?? Math.max(6, (terminal().rows || 24) - 6));
  const lines = () => {
    const maxWidth = Math.max(10, width() - 4);
    return props.rows.flatMap(row => {
      const clean = safeText(row);
      return clean ? wrapText(clean, maxWidth) : [''];
    });
  };
  const maxOffset = () => Math.max(0, lines().length - limit());
  const start = () => Math.min(props.offset, maxOffset());
  const end = () => Math.min(lines().length, start() + limit());

  return (
    <Box flexDirection="column" paddingLeft={2} width={props.width}>
      <SectionHeader title={tr('Context · details', 'Ngữ cảnh · chi tiết')} />
      <For each={lines().slice(start(), end())}>{line => <Text wrap="truncate-end">{line || ' '}</Text>}</For>
      <Text color={muted()} wrap="truncate-end">
        {`${lines().length ? start() + 1 : 0}–${end()}/${lines().length} · ${tr('d summary · ↑/↓ scroll · Enter/Esc close', 'd tóm tắt · ↑/↓ cuộn · Enter/Esc đóng')}`}
      </Text>
    </Box>
  );
}
