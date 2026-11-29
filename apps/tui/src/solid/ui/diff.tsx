/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Index, mergeProps, Show} from 'solid-js';
import {Box, Text} from './primitives';
import {WindowedRows} from './windowed-rows';
import {useTheme} from '../contexts/theme';
import {useKeymap} from '../contexts/keymap';
import {KeyHint} from './key-hint';
import {useUiTheme} from './ui-theme';
import {safeText, stringCells} from './text-line';
import {parseUnifiedDiff, wrapSource} from '../../core/ui/diff-logic';
import {HighlightedText, useHighlightedCode} from './highlight';
import type {DiffProps, DiffViewProps} from '../../core/ui/diff-types';
export type {DiffProps, DiffViewProps} from '../../core/ui/diff-types';
export * from '../../core/ui/diff-logic';
/** Folded diff disclosure; the shared keymap owns the expand shortcut. */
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
 * Claude Code style diff body (spec 3/8). Rows are `[pad][number][space][sign]content`, wrapped by cell width with a blank
 * gutter on continuation rows. The caller positions it (the transcript puts it under `  ⎿  `, the diff panel in its pane).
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
  // Only plain layout is cached for the file. Highlighting and colour work are viewport bounded.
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
  const renderRows = (first: number, end: number) =>
    physical()
      .slice(first, end)
      .map(({row, index, text}) => {
        if (row.kind === 'gap' || row.kind === 'hunk')
          return (
            <Text
              color={row.kind === 'hunk' ? hunkColor() : ui.color('dim')}
              dimColor={row.kind === 'hunk'}
              wrap="truncate-end"
            >
              {text}
            </Text>
          );
        const marked = props.variant === 'update' && row.kind !== 'context';
        const bg = marked ? tints()[row.kind === 'added' ? 'added' : 'removed'] : undefined;
        const sign = row.kind === 'added' ? '+' : row.kind === 'removed' ? '-' : ' ';
        const head = ` ${index === 0 ? String(row.number ?? '').padStart(digits()) : ' '.repeat(digits())} `;
        return (
          <Text wrap="truncate-end" backgroundColor={bg}>
            <Text color={color('foregroundSubtle')}>{head}</Text>
            {props.variant === 'update' ? (
              <Text color={marked ? color(row.kind === 'added' ? 'diffAdded' : 'diffRemoved') : color('diffContext')}>
                {index === 0 ? sign : ' '}
              </Text>
            ) : null}
            <DiffSource text={text} language={props.language} kind={row.kind} />
            {bg ? ' '.repeat(Math.max(0, body() - stringCells(text))) : ''}
          </Text>
        );
      });
  const visible = createMemo(() =>
    physical().slice(start(), props.viewportRows === undefined ? physical().length : start() + props.viewportRows),
  );
  return (
    <Box flexDirection="column" width={total()} minWidth={0}>
      {props.windowRows ? (
        <WindowedRows count={physical().length}>{renderRows}</WindowedRows>
      ) : (
        <Index each={visible()}>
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
                dimColor={kind() === 'hunk'}
                backgroundColor={bg()}
              >
                <Show when={!isMeta()} fallback={entry().text}>
                  <Text color={color('foregroundSubtle')}>{head()}</Text>
                  <Show when={props.variant === 'update'}>
                    <Text
                      color={marked() ? color(kind() === 'added' ? 'diffAdded' : 'diffRemoved') : color('diffContext')}
                    >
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
