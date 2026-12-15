/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, For, onCleanup, Show} from 'solid-js';
import {useRenderer} from '@opentui/solid';
import {nextGrapheme, textWidth} from '../../../platform/input/text';
import {visualRows} from '../logic';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {leadingSlashCommand, safeText, truncateText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {ComposerController} from '../use-composer';

export interface ComposerInputProps {
  controller: ComposerController;
  outerWidth: number;
  innerWidth: number;
  gutterCells: number;
  maxRows: number;
  isActive: boolean;
  inputEnabled: boolean;
  heroStage: boolean;
  mode: 'bash' | 'prompt';
  displayValue: string;
  displayCursor: number;
  marker: string;
  promptColor?: string;
  accentBarColor?: string;
  hint: string;
}

export function ComposerInput(props: ComposerInputProps) {
  const theme = useTheme();
  const ui = useUiTheme();

  const slashCommand = createMemo(() => (props.mode === 'prompt' ? leadingSlashCommand(props.displayValue) : null));
  const commandStart = () => slashCommand()?.[1]?.length ?? 0;
  const commandEnd = () => slashCommand()?.[0].length ?? 0;
  const placeholder = createMemo(() => {
    const text = safeText(props.hint);
    if (!text) return {first: ' ', rest: ''};
    const end = nextGrapheme(text, 0);
    return {first: text.slice(0, end), rest: text.slice(end)};
  });
  // Reserve a cell at the wrap edge for the caret.
  const rows = createMemo(() => visualRows(props.displayValue, props.innerWidth - 1));
  const cursorRow = createMemo(() =>
    Math.max(
      0,
      rows().findLastIndex(row => row.start <= props.displayCursor),
    ),
  );
  const first = () => Math.max(0, cursorRow() - props.maxRows + 1);
  const visibleRows = () => rows().slice(first(), first() + props.maxRows);
  const selectionRange = createMemo(() => {
    const draft = props.controller.draft;
    const prefixLength = props.mode === 'prompt' ? 0 : 1;
    const anchor = Math.max(0, (draft.selectionAnchor ?? draft.cursor) - prefixLength);
    const vimRange = props.controller.vimRange;
    return {
      from: vimRange ? Math.max(0, vimRange[0] - prefixLength) : Math.min(anchor, props.displayCursor),
      to: vimRange ? Math.max(0, vimRange[1] - prefixLength) : Math.max(anchor, props.displayCursor),
    };
  });

  let renderer: ReturnType<typeof useRenderer> | undefined;
  try {
    renderer = useRenderer();
  } catch {
    renderer = undefined;
  }
  const imeActive = () =>
    props.outerWidth >= 6 && props.inputEnabled && !props.controller.search && !props.controller.shortcuts;
  const imeCaret = createMemo(() => {
    if (!imeActive()) return null;
    const prefixCells = textWidth(props.heroStage ? `┃ ${props.marker}` : props.marker);
    if (!props.displayValue) {
      return {row: 0, col: Math.min(Math.max(0, props.outerWidth - 1), prefixCells)};
    }
    const visRow = Math.max(0, cursorRow() - first());
    const currentRow = visibleRows()[visRow];
    const offset = currentRow
      ? Math.max(0, Math.min(currentRow.text.length, props.displayCursor - currentRow.start))
      : 0;
    const beforeWidth = currentRow ? textWidth(safeText(currentRow.text.slice(0, offset))) : 0;
    return {row: visRow, col: Math.min(Math.max(0, props.outerWidth - 1), prefixCells + beforeWidth)};
  });
  let inputBox: {screenX: number; screenY: number; isDestroyed?: boolean} | undefined;
  let ownedCursor = false;
  let lastCursorKey = '';
  const syncImeCursor = () => {
    if (typeof renderer?.setCursorPosition !== 'function') return;
    const caretPos = imeCaret();
    if (!caretPos) {
      if (ownedCursor) {
        renderer.setCursorPosition(0, 0, false);
        ownedCursor = false;
        lastCursorKey = '';
      }
      return;
    }
    if (!inputBox || inputBox.isDestroyed) return;
    const x = Math.trunc(inputBox.screenX) + caretPos.col + 1;
    const y = Math.trunc(inputBox.screenY) + caretPos.row + 1;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || y <= 0) return;
    const key = `${x}:${y}`;
    if (ownedCursor && lastCursorKey === key) return;
    renderer.setCursorPosition(x, y, true);
    ownedCursor = true;
    lastCursorKey = key;
  };
  createEffect(() => {
    const caretPos = imeCaret();
    if (!caretPos) {
      if (ownedCursor && typeof renderer?.setCursorPosition === 'function') {
        renderer.setCursorPosition(0, 0, false);
        ownedCursor = false;
        lastCursorKey = '';
      }
      return;
    }
    syncImeCursor();
  });
  onCleanup(() => {
    if (ownedCursor && typeof renderer?.setCursorPosition === 'function') {
      renderer.setCursorPosition(0, 0, false);
    }
  });

  return (
    <Box
      ref={node => {
        inputBox = node;
      }}
      renderAfter={syncImeCursor}
      flexDirection="column"
      width={props.outerWidth}
      minWidth={0}
    >
      <Show
        when={props.displayValue}
        fallback={
          <Text wrap="truncate-end">
            <Show when={props.heroStage}>
              <Text color={props.accentBarColor}>{'┃ '}</Text>
            </Show>
            <Text color={props.promptColor}>{props.marker}</Text>
            <Text color={theme.color('foregroundSubtle')}>
              <Text inverse={props.isActive}>{placeholder().first}</Text>
              {truncateText(
                placeholder().rest,
                Math.max(1, props.outerWidth - props.gutterCells - textWidth(placeholder().first)),
              )}
            </Text>
          </Text>
        }
      >
        <For each={visibleRows()}>
          {(row, index) => {
            const rowIndex = () => first() + index();
            const caret = () => props.isActive && cursorRow() === rowIndex();
            const caretOffset = () => props.displayCursor - row.start;
            const segments = createMemo(() => {
              const {from, to} = selectionRange();
              const boundaries = new Set([
                0,
                row.text.length,
                Math.max(0, Math.min(row.text.length, from - row.start)),
                Math.max(0, Math.min(row.text.length, to - row.start)),
              ]);
              for (const boundary of [commandStart(), commandEnd()]) {
                if (boundary > row.start && boundary < row.start + row.text.length)
                  boundaries.add(boundary - row.start);
              }
              if (caret()) {
                boundaries.add(caretOffset());
                boundaries.add(nextGrapheme(row.text, caretOffset()));
              }
              const points = [...boundaries].sort((a, b) => a - b);
              return points.slice(0, -1).map((start, part) => {
                const end = points[part + 1]!;
                const selected = row.start + start >= from && row.start + start < to;
                const isCaret = caret() && start === caretOffset();
                const command = row.start + start >= commandStart() && row.start + start < commandEnd();
                const selectionBg = selected && !isCaret ? theme.color('selection') : undefined;
                const selectionFg = selected && !isCaret && !command ? theme.color('selectionForeground') : undefined;
                return {
                  start,
                  text: safeText(row.text.slice(start, end)),
                  tint: command ? ui.color('command') : selectionFg,
                  backgroundColor: selectionBg,
                  inverse: isCaret,
                  underline: selected && !isCaret && !theme.colors,
                };
              });
            });
            return (
              <Box minWidth={0}>
                <Show when={props.heroStage}>
                  <Text color={props.accentBarColor}>{'┃ '}</Text>
                </Show>
                <Text color={props.promptColor}>{rowIndex() === 0 ? props.marker : '  '}</Text>
                <Text wrap="truncate-end" color={theme.color('foreground')}>
                  <For each={segments()}>
                    {segment => (
                      <Text
                        color={segment.tint}
                        backgroundColor={segment.backgroundColor}
                        inverse={segment.inverse}
                        underline={segment.underline}
                      >
                        {segment.text}
                      </Text>
                    )}
                  </For>
                  <Show when={caret() && caretOffset() === row.text.length}>
                    <Text inverse> </Text>
                  </Show>
                </Text>
              </Box>
            );
          }}
        </For>
      </Show>
    </Box>
  );
}
