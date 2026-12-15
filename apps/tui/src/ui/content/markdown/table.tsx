/** @jsxImportSource @opentui/solid */
import {createMemo, Index, Show} from 'solid-js';
import {Lexer, type Tokens} from 'marked';
import {Box, Text} from '../../primitives/primitives';
import {useTheme} from '../../../contexts/theme';
import {safeText, stringCells} from '../../primitives/text-line';
import {decode, inlineRuns} from './markdown-logic';
import {Inline} from './inline';

const MAX_TABLE_SAMPLE_ROWS = 50;
const NARROW_COLUMN_NATURAL_CAP = 10;
const MIN_FLEX_COLUMN_WIDTH = 4;

function cellNaturalWidth(cell: Tokens.TableCell | undefined): number {
  if (!cell) return 1;
  const runs = inlineRuns(cell.tokens ?? Lexer.lexInline(cell.text ?? ''));
  const text = runs.map(run => run.text).join('');
  return Math.max(1, ...text.split('\n').map(line => stringCells(line)));
}

function distributeExtra(widths: number[], targets: readonly number[], extra: number): void {
  let remaining = extra;
  while (remaining > 0) {
    const needs = widths.map((w, i) => Math.max(0, (targets[i] ?? w) - w));
    const totalNeed = needs.reduce((sum, n) => sum + n, 0);
    if (totalNeed <= 0) break;
    const allocations = needs.map(n => {
      const exact = (remaining * n) / totalNeed;
      const whole = Math.min(n, Math.floor(exact));
      return {whole, frac: exact - whole};
    });
    let used = 0;
    for (let i = 0; i < widths.length; i++) {
      const delta = allocations[i]!.whole;
      widths[i] = widths[i]! + delta;
      used += delta;
    }
    remaining -= used;
    if (remaining <= 0) break;
    const ranked = widths
      .map((w, i) => ({i, frac: allocations[i]!.frac, need: (targets[i] ?? w) - w}))
      .filter(entry => entry.need > 0)
      .sort((a, b) => b.frac - a.frac || b.need - a.need || a.i - b.i);
    if (!ranked.length) break;
    let progressed = false;
    for (const entry of ranked) {
      if (remaining <= 0) break;
      widths[entry.i] = widths[entry.i]! + 1;
      remaining--;
      progressed = true;
    }
    if (!progressed) break;
  }
}

/**
 * Allocate horizontal table column widths proportionally from measured cell
 * content (header + first 50 rows) so narrow columns do not starve wide ones.
 */
export function computeTableColumnWidths(
  header: readonly Tokens.TableCell[],
  rows: readonly Tokens.TableCell[][],
  totalWidth: number,
): number[] {
  const cols = header?.length ?? 0;
  if (cols === 0) return [];
  const gaps = Math.max(0, cols - 1);
  const available = Math.max(cols, Math.floor(totalWidth) - gaps);
  const sampleRows = (rows ?? []).slice(0, MAX_TABLE_SAMPLE_ROWS);
  const natural = header.map((cell, col) => {
    let maxCells = cellNaturalWidth(cell);
    for (const row of sampleRows) {
      const width = cellNaturalWidth(row[col]);
      if (width > maxCells) maxCells = width;
    }
    return maxCells;
  });
  const totalNatural = natural.reduce((sum, w) => sum + w, 0);
  if (totalNatural <= available) {
    const pad = Math.min(1, Math.floor((available - totalNatural) / cols));
    return natural.map(w => w + pad);
  }

  const desiredFloor = natural.map(w => Math.min(w, w <= NARROW_COLUMN_NATURAL_CAP ? w : MIN_FLEX_COLUMN_WIDTH));
  const floorSum = desiredFloor.reduce((sum, w) => sum + w, 0);
  if (floorSum <= available) {
    const widths = [...desiredFloor];
    distributeExtra(widths, natural, available - floorSum);
    return widths;
  }

  const hardFloor = natural.map(w => Math.min(w, MIN_FLEX_COLUMN_WIDTH));
  const hardSum = hardFloor.reduce((sum, w) => sum + w, 0);
  if (hardSum <= available) {
    const widths = [...hardFloor];
    distributeExtra(widths, desiredFloor, available - hardSum);
    return widths;
  }

  const widths = Array.from({length: cols}, () => 1);
  distributeExtra(widths, hardFloor, available - cols);
  return widths;
}

export function TableBlock(props: {table: Tokens.Table; width: number; prose: string | undefined}) {
  const {color} = useTheme();
  const widths = createMemo(() => computeTableColumnWidths(props.table.header, props.table.rows, props.width));
  const ruleWidth = () =>
    Math.max(1, Math.min(props.width, widths().reduce((sum, w) => sum + w, 0) + Math.max(0, widths().length - 1)));
  return (
    <Show
      when={props.width < props.table.header.length * 8}
      fallback={
        <Box flexDirection="column">
          <TableRow cells={props.table.header} widths={widths()} bold color={color('markdownHeading')} />
          <Text color={color('border')}>{'─'.repeat(ruleWidth())}</Text>
          <Index each={props.table.rows}>
            {cells => <TableRow cells={cells()} widths={widths()} color={props.prose} />}
          </Index>
        </Box>
      }
    >
      <Box flexDirection="column" width={props.width} minWidth={0}>
        <Index each={props.table.rows}>
          {cells => (
            <Box flexDirection="column" marginBottom={1} minWidth={0}>
              <Index each={cells()}>
                {(cell, col) => {
                  const header = () => safeText(decode(props.table.header[col]?.text ?? ''));
                  const labelWidth = () => stringCells(header()) + 2;
                  const inlineSameRow = () => props.width - labelWidth() >= 3;
                  const innerWidth = () => (inlineSameRow() ? Math.max(1, props.width - labelWidth()) : props.width);
                  return (
                    <Show
                      when={inlineSameRow()}
                      fallback={
                        <Box flexDirection="column" width={props.width} minWidth={0}>
                          <Text color={props.prose}>
                            <Text bold color={color('markdownHeading')}>
                              {header()}
                            </Text>
                            :
                          </Text>
                          <Box width={innerWidth()} minWidth={0}>
                            <Text color={props.prose}>
                              <Inline tokens={cell().tokens} width={innerWidth()} />
                            </Text>
                          </Box>
                        </Box>
                      }
                    >
                      <Box width={props.width} minWidth={0}>
                        <Box flexShrink={0}>
                          <Text color={props.prose}>
                            <Text bold color={color('markdownHeading')}>
                              {header()}
                            </Text>
                            {': '}
                          </Text>
                        </Box>
                        <Box flexGrow={1} flexShrink={1} minWidth={0}>
                          <Text color={props.prose}>
                            <Inline tokens={cell().tokens} width={innerWidth()} />
                          </Text>
                        </Box>
                      </Box>
                    </Show>
                  );
                }}
              </Index>
            </Box>
          )}
        </Index>
      </Box>
    </Show>
  );
}

function TableRow(props: {cells: Tokens.TableCell[]; widths: readonly number[]; bold?: boolean; color?: string}) {
  return (
    <Box>
      <Index each={props.cells}>
        {(cell, col) => {
          const cellWidth = () => Math.max(1, props.widths[col] ?? 1);
          return (
            <Box width={cellWidth()} marginRight={col < props.cells.length - 1 ? 1 : 0} minWidth={0}>
              <Text bold={props.bold} color={props.color}>
                <Inline tokens={cell().tokens} width={cellWidth()} />
              </Text>
            </Box>
          );
        }}
      </Index>
    </Box>
  );
}
