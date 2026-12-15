/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {SectionHeader} from '../../../ui/layout/section-header';
import {Box, Text} from '../../../ui/primitives/primitives';
import {textRoles} from '../../../ui/tokens/design';
import {
  CONTEXT_GLYPH,
  contextTokens,
  formatTokenOptimizationSummary,
  type ContextBlock,
  type ContextCellKind,
} from '../logic';

export interface ContextBlockViewProps {
  block: ContextBlock;
  width?: number;
  showHint?: boolean;
}

/** The `/context` grid and legend; also drawn inside the transcript, as Claude Code does. */
export function ContextBlockView(props: ContextBlockViewProps) {
  const theme = useTheme();
  const tr = useTranslateText();
  const {language} = useUiLanguage();
  const muted = () => theme.color('foregroundMuted');
  const cellColor = (kind: ContextCellKind) =>
    kind === 'free' || kind === 'buffer'
      ? muted()
      : kind === 'instructions'
        ? theme.color('info')
        : theme.color('accent');

  const terminal = useTerminalSize();
  const width = () => props.width ?? terminal().columns;
  const narrow = () => width() < 76;
  const compactLegend = () => width() < 92;
  const used = () =>
    props.block.categories
      .filter(item => item.kind === 'messages' || item.kind === 'instructions')
      .reduce((sum, item) => sum + item.tokens, 0);
  const usedPercent = () =>
    props.block.limitTokens ? Math.round((used() / props.block.limitTokens) * 1000) / 10 : null;
  const summaryLine = () => {
    const usedText = `${tr('Used', 'Đã dùng')} ~${contextTokens(used())}`;
    const window = tr('Context window', 'Cửa sổ ngữ cảnh');
    if (!props.block.limitTokens) {
      return narrow()
        ? `${usedText} · ${tr('Window: not reported', 'Chưa có dung lượng tối đa')}`
        : `${window}: ${usedText} · ${tr('Not reported', 'Chưa có dung lượng tối đa')}`;
    }
    const ratio = `${usedText} / ${contextTokens(props.block.limitTokens)} tokens (${usedPercent()}%)`;
    return narrow() ? ratio : `${window}: ${ratio}`;
  };
  const labels = () => ({
    instructions: tr('Instructions', 'Chỉ dẫn'),
    messages:
      props.block.categories.find(item => item.kind === 'messages')?.label === 'Messages'
        ? tr('Messages', 'Tin nhắn')
        : tr('Messages / tools', 'Tin nhắn và công cụ'),
    free: tr('Free space', 'Dung lượng còn trống'),
    buffer: tr('Autocompact buffer', 'Dự phòng tự động rút gọn'),
  });
  const sources = () =>
    `MCP: ${props.block.mcpNote.replace(/^└ (?:User )?/, '').replace(/^(\d+) servers? · (\d+) tools?$/, tr('$&', '$1 máy chủ · $2 công cụ'))} · ${props.block.agents} ${tr('agents', 'tác nhân')} · ${props.block.skills} ${tr(props.block.skills === 1 ? 'skill' : 'skills', 'kỹ năng')}`;

  return (
    <Box flexDirection="column" paddingLeft={2} width={props.width}>
      <SectionHeader title={tr('Context · estimated usage', 'Ngữ cảnh · mức dùng ước tính')} />
      <Text bold={textRoles.subtitle.bold} color={theme.color(textRoles.body.token)} wrap="truncate-end">
        {summaryLine()}
      </Text>
      <Show
        when={!narrow()}
        fallback={
          <For each={props.block.categories}>
            {item => (
              <Text wrap="truncate-end">
                <Text color={cellColor(item.kind)}>{CONTEXT_GLYPH[item.kind]}</Text>
                {` ${labels()[item.kind]}: ${contextTokens(item.tokens)} (${item.percent}%)`}
              </Text>
            )}
          </For>
        }
      >
        <For each={props.block.rows}>
          {(row, at) => {
            const side = () => (at() === 0 ? undefined : at() === 1 ? 'header' : props.block.categories[at() - 2]);
            const runs = () =>
              row.reduce<{kind: ContextCellKind; text: string}[]>((acc, kind, i) => {
                const glyph = `${CONTEXT_GLYPH[kind]}${i < row.length - 1 ? ' ' : ''}`;
                const last = acc.at(-1);
                if (last?.kind === kind) last.text += glyph;
                else acc.push({kind, text: glyph});
                return acc;
              }, []);
            const gap = () => (compactLegend() ? '  ' : '   ');
            return (
              <Text wrap="truncate-end">
                <For each={runs()}>{run => <Text color={cellColor(run.kind)}>{run.text}</Text>}</For>
                <Show when={side() === 'header'}>
                  <Text
                    color={theme.color(textRoles.meta.token)}
                  >{`${gap()}${tr('Estimated usage by category', 'Mức dùng ước tính theo nhóm')}`}</Text>
                </Show>
                <Show when={side() && side() !== 'header' ? (side() as ContextBlock['categories'][number]) : undefined}>
                  {item => {
                    const name = () => (compactLegend() || language() === 'vi' ? labels()[item().kind] : item().label);
                    const unit = compactLegend() ? '' : ' tokens';
                    return (
                      <Text>
                        {gap()}
                        <Text color={cellColor(item().kind)}>{CONTEXT_GLYPH[item().kind]}</Text>
                        {` ${name()}: ${contextTokens(item().tokens)}${unit} (${item().percent}%)`}
                      </Text>
                    );
                  }}
                </Show>
              </Text>
            );
          }}
        </For>
      </Show>
      <Text color={muted()} wrap="truncate-end">
        {sources()}
      </Text>
      <Show when={props.block.tokenOptimization}>
        {opt => (
          <Text
            color={
              opt().verdict === 'over-optimized'
                ? theme.color('warning')
                : opt().verdict === 'watch'
                  ? theme.color('info')
                  : muted()
            }
            wrap="truncate-end"
          >
            {`${tr('Optimization', 'Tối ưu token')}: ${formatTokenOptimizationSummary(opt())}`}
          </Text>
        )}
      </Show>
      <Text color={muted()} wrap="truncate-end">
        {props.block.note.startsWith('System prompt')
          ? tr(
              narrow() ? 'System/tools excluded from estimate' : props.block.note,
              'Ước tính chưa tính chỉ dẫn hệ thống và công cụ.',
            )
          : tr(
              narrow() ? 'Provider framing excluded from estimate' : props.block.note,
              'Ước tính chưa tính nội dung do nhà cung cấp bổ sung.',
            )}
      </Text>
      <Show when={props.showHint}>
        <Text color={muted()} wrap="truncate-end">
          {tr('d toggle details · Esc close', 'd xem chi tiết · Esc đóng')}
        </Text>
      </Show>
    </Box>
  );
}
