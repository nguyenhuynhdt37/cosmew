/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {Box, Text} from '../primitives/primitives';
import {safeText, TextLine, truncateText} from '../primitives/text-line';
import {useUiTheme} from '../tokens/ui-theme';
import {
  computeStudioMetaLabelCols,
  formatStudioMetaLabel,
  formatStudioQuickFix,
  isPrimaryClick,
  normalizeStudioMetaRows,
  wrapStudioLines,
  type StudioMetaGridProps,
  type StudioOverviewTone,
  type StudioProblemCardProps,
} from './studio-chrome-helpers';

/** Khối chẩn đoán có thể thao tác kèm nút sửa nhanh bấm được tuỳ chọn. */
export function StudioProblemCard(props: StudioProblemCardProps) {
  const theme = useTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const wrappedExplanation = createMemo(() => {
    if (!props.explanation || props.width === undefined) return '';
    return wrapStudioLines(safeText(props.explanation), props.width);
  });
  const quickFixText = () => formatStudioQuickFix(props.quickFixLabel, props.quickFixKey);

  return (
    <Box flexDirection="column" minWidth={0}>
      <Text bold color={theme.color(props.tone ?? 'warning')} minWidth={0} wrap="wrap">
        {`⚠ ${safeText(props.title)}`}
      </Text>
      <Show when={props.explanation}>
        {explanation => (
          <Show when={props.width !== undefined} fallback={<TextLine>{explanation()}</TextLine>}>
            <Show when={wrappedExplanation()}>
              {text => (
                <Text minWidth={0} wrap="wrap">
                  {text()}
                </Text>
              )}
            </Show>
          </Show>
        )}
      </Show>
      <Show when={quickFixText()}>
        {text => (
          <Text
            color={props.onQuickFix ? theme.color('accent') : theme.color('foregroundMuted')}
            minWidth={0}
            wrap="wrap"
            onMouseDown={
              props.onQuickFix
                ? event => {
                    if (!isPrimaryClick(event)) return;
                    event.stopPropagation();
                    if (enabled()) props.onQuickFix?.();
                  }
                : undefined
            }
          >
            {text()}
          </Text>
        )}
      </Show>
    </Box>
  );
}

export interface StudioSectionProps {
  title: string;
  width?: number;
  divider?: boolean;
  marginTop?: number;
  tone?: StudioOverviewTone;
  children?: JSX.Element;
}

/** Mục có tiêu đề gọn nhẹ kèm đường kẻ mảnh tuỳ chọn cho các khung Studio. */
export function StudioSection(props: StudioSectionProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const dividerWidth = () =>
    props.divider && props.width !== undefined && props.width > 0 ? Math.floor(props.width) : 0;

  return (
    <Box flexDirection="column" minWidth={0} marginTop={props.marginTop}>
      <Text bold color={theme.color(props.tone ?? 'foregroundMuted')} minWidth={0} wrap="truncate-end">
        {safeText(props.title)}
      </Text>
      <Show when={dividerWidth() > 0}>
        <Text color={ui.color('dim')}>{'─'.repeat(dividerWidth())}</Text>
      </Show>
      {props.children}
    </Box>
  );
}

/** Khối metadata hai cột thẳng hàng dùng một node văn bản Yoga duy nhất cho mỗi hàng hiển thị. */
export function StudioMetaGrid(props: StudioMetaGridProps) {
  const theme = useTheme();
  const visibleRows = createMemo(() => normalizeStudioMetaRows(props.rows));
  const labelCols = createMemo(() => computeStudioMetaLabelCols(visibleRows(), props.labelWidth));
  const valueBudget = () => Math.max(8, Math.floor(props.width) - labelCols() - 2);

  return (
    <Show when={visibleRows().length > 0}>
      <Box flexDirection="column" minWidth={0} marginTop={props.marginTop}>
        <For each={visibleRows()}>
          {row => {
            const fittedLabel = () => formatStudioMetaLabel(row.label, labelCols());
            const fittedValue = () => truncateText(row.value, valueBudget());
            return (
              <Text minWidth={0} wrap="truncate-end">
                <Text color={theme.color('foregroundMuted')}>{fittedLabel()}</Text>
                <Text color={row.tone ? theme.color(row.tone) : undefined}>{fittedValue()}</Text>
              </Text>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}
