/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Index, mergeProps, Show} from 'solid-js';
import {Box, Text} from '../primitives/primitives';
import {WindowedRows} from '../primitives/windowed-rows';
import {useTheme} from '../../contexts/theme';
import {useKeymap} from '../../contexts/keymap';
import {KeyHint} from '../input/key-hint';
import {useUiTheme} from '../tokens/ui-theme';
import {safeText, stringCells} from '../primitives/text-line';
import {parseUnifiedDiff, wrapSource} from './diff-logic';
import {HighlightedText, useHighlightedCode} from './highlight';
import type {DiffProps, DiffViewProps} from './diff-types';
export type {DiffProps, DiffViewProps} from './diff-types';
export {
  diffStats,
  diffSummary,
  parseUnifiedDiff,
  plural,
  wrapSource,
  type DiffLine,
  type DiffStats,
} from './diff-logic';
/** Hiển thị mục mở rộng diff gập gọn; keymap dùng chung quản lý phím tắt mở rộng. */
export function Diff(props: DiffProps) {
  const [local, setLocal] = createSignal(false);
  const open = () => props.expanded ?? local();
  const rows = createMemo(() => parseUnifiedDiff(props.diff));
  const limit = () => Math.max(1, Math.floor(props.maxLines ?? 20));
  useKeymap(
    {
      expand: () => {
        if (props.expanded === undefined) setLocal(value => !value);
        props.onToggle?.();
      },
    },
    {isActive: () => props.isActive ?? false},
  );
  return (
    <Box width={props.width} flexDirection="column" minWidth={0}>
      <DiffView
        lines={rows()}
        width={props.width ?? 80}
        maxLines={open() ? undefined : limit()}
        showHunks
        foldHint={false}
      />
      <Show when={rows().length > limit()}>
        <KeyHint keys="Ctrl+O" label={open() ? 'collapse diff' : `expand diff · +${rows().length - limit()} lines`} />
      </Show>
      <Show when={props.diff.length > 262144}>
        <Text>… diff truncated at 262144 characters</Text>
      </Show>
    </Box>
  );
}

interface ViewRow {
  kind: 'added' | 'removed' | 'context' | 'gap' | 'hunk';
  number?: number;
  text: string;
}
/**
 * Thân diff kiểu Claude Code (spec 3/8). Mỗi hàng có dạng `[pad][number][space][sign]content`, ngắt theo độ rộng ô với lề trống
 * trên các hàng nối tiếp. Bên gọi tự định vị (transcript đặt dưới `  ⎿  `, panel diff đặt trong khung của nó).
 */
export function DiffView(input: DiffViewProps) {
  const props = mergeProps(
    {
      variant: 'update' as const,
      offset: 0,
      language: '',
      showHunks: false,
      foldHint: true,
      tailLines: 0,
      windowRows: false,
    },
    input,
  );
  const {color} = useTheme();
  const ui = useUiTheme();
  const all = createMemo(() => {
    const rows: ViewRow[] = [];
    let hunks = 0;
    for (const row of props.lines ?? parseUnifiedDiff(props.diff ?? '')) {
      if (row.kind === 'hunk') {
        if (props.showHunks) rows.push({kind: 'hunk', text: safeText(row.text).replace(/\n/g, ' ')});
        else if (hunks++ > 0 && props.variant === 'update') rows.push({kind: 'gap', text: '…'});
      } else if (row.kind !== 'meta')
        rows.push({
          kind: row.kind,
          number: row.kind === 'removed' ? row.oldLine : row.newLine,
          text: safeText(row.text.slice(1)).replace(/\n/g, ' '),
        });
      else if (props.showHunks) rows.push({kind: 'gap', text: safeText(row.text).replace(/\n/g, ' ')});
    }
    return rows;
  });
  const limit = () => (props.maxLines === undefined ? all().length : Math.max(1, Math.floor(props.maxLines)));
  const digits = createMemo(() => all().reduce((n, row) => Math.max(n, String(row.number ?? '').length), 1));
  const gutter = () => 1 + digits() + 1 + (props.variant === 'update' ? 1 : 0);
  const total = () => Math.max(gutter() + 2, Math.floor(props.width));
  const body = () => Math.max(1, total() - gutter());
  // Chỉ cache bố cục thuần cho file. Việc tô sáng cú pháp và màu sắc bị giới hạn theo viewport.
  const physical = createMemo(() => {
    const tail = Math.min(props.tailLines, limit() - 1);
    const folded = all().length > limit() && tail > 0;
    const rows = folded
      ? [
          ...all().slice(0, limit() - tail),
          {kind: 'gap', text: `… +${all().length - limit()} lines`} as const,
          ...all().slice(-tail),
        ]
      : all().slice(0, limit());
    return rows.flatMap((row, at) =>
      wrapSource(row.text, row.kind === 'gap' || row.kind === 'hunk' ? total() : body()).map((text, index) => ({
        row,
        at,
        index,
        text,
      })),
    );
  });
  createEffect(() => props.onRowCount?.(physical().length));
  const start = () =>
    Math.max(0, Math.min(props.offset, Math.max(0, physical().length - (props.viewportRows ?? physical().length))));
  const tints = createMemo(() => ({added: ui.diffTint('diffAdded'), removed: ui.diffTint('diffRemoved')}));
  const hunkColor = () => (props.showHunks ? ui.diffHunk() : undefined);
  const visible = createMemo(() =>
    physical().slice(start(), props.viewportRows === undefined ? physical().length : start() + props.viewportRows),
  );
  const paintRows = (values: () => ReturnType<typeof physical>) => (
    <Index each={values()}>
      {entry => {
        const kind = () => entry().row.kind;
        const isMeta = () => kind() === 'gap' || kind() === 'hunk';
        const marked = () => !isMeta() && props.variant === 'update' && kind() !== 'context';
        const bg = () => (marked() ? tints()[kind() === 'added' ? 'added' : 'removed'] : undefined);
        const sign = () => (kind() === 'added' ? '+' : kind() === 'removed' ? '-' : ' ');
        const head = () => {
          const row = entry().row;
          const num = 'number' in row ? row.number : undefined;
          return ` ${entry().index === 0 ? String(num ?? '').padStart(digits()) : ' '.repeat(digits())} `;
        };
        return (
          <Text
            wrap="truncate-end"
            color={kind() === 'hunk' ? hunkColor() : kind() === 'gap' ? ui.color('dim') : undefined}
            bold={kind() === 'hunk'}
            backgroundColor={bg()}
          >
            <Show when={!isMeta()} fallback={entry().text}>
              <Text color={color('foregroundSubtle')}>{head()}</Text>
              <Show when={props.variant === 'update'}>
                <Text color={marked() ? color(kind() === 'added' ? 'diffAdded' : 'diffRemoved') : color('diffContext')}>
                  {entry().index === 0 ? sign() : ' '}
                </Text>
              </Show>
              <DiffSource text={entry().text} language={props.language} kind={kind()} />
              {bg() ? ' '.repeat(Math.max(0, body() - stringCells(entry().text))) : ''}
            </Show>
          </Text>
        );
      }}
    </Index>
  );
  return (
    <Box flexDirection="column" width={total()} minWidth={0}>
      {props.windowRows ? (
        <WindowedRows
          count={physical().length}
          render={(first, end) => paintRows(() => physical().slice(first(), end()))}
        />
      ) : (
        paintRows(visible)
      )}
      {props.foldHint && !props.tailLines && all().length > limit() ? (
        <Text color={ui.color('dim')}>{`… +${all().length - limit()} lines`}</Text>
      ) : null}
    </Box>
  );
}

function DiffSource(props: {text: string; language: string; kind: ViewRow['kind']}) {
  const theme = useTheme();
  const highlighted = useHighlightedCode(
    () => props.text,
    () => props.language,
  );
  return (
    <Text color={theme.color(props.kind === 'context' ? 'diffContext' : 'foreground')}>
      <HighlightedText text={highlighted()} />
    </Text>
  );
}
