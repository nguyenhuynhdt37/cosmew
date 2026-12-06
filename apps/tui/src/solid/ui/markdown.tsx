/** @jsxImportSource @opentui/solid */
import {
  batch,
  createContext,
  createMemo,
  createComputed,
  createSignal,
  Index,
  onCleanup,
  For,
  Show,
  Switch,
  Match,
  untrack,
  useContext,
} from 'solid-js';
import type {Renderable} from '@opentui/core';
import {Lexer, type Token, type Tokens} from 'marked';
import {Box, Text} from './primitives';
import {rowWithin, ScrollCoordinates, WindowedRows} from './windowed-rows';
import {createMarkdownRows, createMarkdownWindow} from './markdown-window';
import {useTheme} from '../contexts/theme';
import {DiffView} from './diff';
import {CodeBlock} from './code-block';
import {safeText, stringCells, TextLine, wrapRuns} from './text-line';
import {type MarkdownTailRenderable, markdownTailText, openMarkdownBlock} from './markdown-tail';
import {decode, inlineRuns, createMarkdownParser, singleLineBlocks} from '../../core/ui/markdown-logic';
export type {MarkdownProps} from '../../core/ui/markdown-types';
import type {MarkdownProps} from '../../core/ui/markdown-types';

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

export const MarkdownComputations = createContext<((key: string) => void) | undefined>(undefined);

function Inline(props: {tokens: Token[]; width?: number}) {
  const {color} = useTheme();
  const lines = createMemo(() => {
    const runs = inlineRuns(props.tokens);
    return props.width === undefined ? [runs] : wrapRuns(runs, props.width);
  });
  return (
    <Index each={lines()}>
      {(line, row) => (
        <>
          {row ? '\n' : null}
          <Index each={line()}>
            {run => (
              <Text
                {...(run().style ?? {})}
                color={run().style?.colorToken ? color(run().style!.colorToken!) : undefined}
              >
                {run().text}
              </Text>
            )}
          </Index>
        </>
      )}
    </Index>
  );
}
function LongParagraph(props: {token: Tokens.Paragraph | Tokens.Text; width: number; color: string | undefined}) {
  const theme = useTheme();
  const lines = createMemo(() =>
    wrapRuns(inlineRuns(props.token.tokens ?? Lexer.lexInline(props.token.text)), props.width),
  );
  return (
    <WindowedRows
      count={lines().length}
      render={(first, end) => (
        <Text color={props.color}>
          <Index each={lines().slice(first(), end())}>
            {(line, row) => (
              <>
                {row ? '\n' : null}
                <Index each={line()} fallback=" ">
                  {run => (
                    <Text
                      {...(run().style ?? {})}
                      color={run().style?.colorToken ? theme.color(run().style!.colorToken!) : undefined}
                    >
                      {run().text}
                    </Text>
                  )}
                </Index>
              </>
            )}
          </Index>
        </Text>
      )}
    />
  );
}

function Blocks(props: {
  tokens: (Token | null)[];
  width: number;
  depth?: number;
  explicitSpacing?: boolean;
  tone?: MarkdownProps['tone'];
  sourceKeys?: ReadonlyMap<Token, string>;
}) {
  const {color} = useTheme();
  const countComputation = useContext(MarkdownComputations);
  const prose = () => color(props.tone === 'thinking' ? 'foregroundMuted' : 'foreground');
  const last = createMemo(() => props.tokens.findLastIndex(token => token !== null && token.type !== 'space'));
  type BlockSource = {key: string; read: () => Token | null; write: (token: Token | null) => void};
  const [entries, setEntries] = createSignal<BlockSource[]>([]);
  // Completed blocks own their signals. A tail delta updates its signal without
  // recreating entry objects, key arrays or recursive store proxies for history.
  createComputed(() => {
    const tokens = props.tokens;
    const sourceKeys = props.sourceKeys;
    untrack(() =>
      batch(() => {
        const previous = entries();
        let first = 0;
        while (
          first < tokens.length &&
          first < previous.length &&
          previous[first]!.read() === tokens[first] &&
          (tokens[first] === null || !sourceKeys || sourceKeys.get(tokens[first]!) === previous[first]!.key)
        )
          first++;
        if (first === tokens.length && first === previous.length) return;
        let byKey: Map<string, BlockSource> | undefined;
        let next: BlockSource[] | undefined;
        let priorKey = previous[first - 1]?.key ?? 'start';
        for (let at = first; at < tokens.length; at++) {
          const token = tokens[at]!;
          const key = token === null ? `gap:${priorKey}` : (sourceKeys?.get(token) ?? `position:${at}:${token.type}`);
          priorKey = key;
          let entry = previous[at];
          if (entry?.key !== key) {
            byKey ??= new Map(previous.slice(first).map(source => [source.key, source]));
            entry = byKey.get(key);
          }
          if (entry) entry.write(token);
          else {
            const [read, write] = createSignal<Token | null>(token);
            entry = {key, read, write};
          }
          if (!next && previous[at] !== entry) next = previous.slice(0, at);
          next?.push(entry);
        }
        if (next) setEntries(next);
        else if (previous.length !== tokens.length) setEntries(previous.slice(0, tokens.length));
      }),
    );
  });
  return (
    <Show when={(props.depth ?? 0) <= 24} fallback={<Text>…</Text>}>
      <Box flexDirection="column" minWidth={0}>
        <For each={entries()}>
          {(entry, index) => {
            const key = entry.key;
            const source = createMemo<Token | null>(() => {
              countComputation?.(key);
              return entry.read();
            }, entry.read());
            const token = () => source()!;
            const inlineToken = () => token() as Tokens.Paragraph;
            const heading = () => token() as Tokens.Heading;
            const headingDepth = () => heading().depth;
            const headingColor = () =>
              headingDepth() >= 3 ? (props.tone === 'thinking' ? prose() : color('info')) : color('markdownHeading');
            const code = () => token() as Tokens.Code;
            const inlines = createMemo(() => inlineToken()?.tokens ?? Lexer.lexInline(inlineToken()?.text ?? ''));
            const list = () => token() as Tokens.List;
            const start = () => Number(list().start || 1);
            const markerWidth = () => String(start() + list().items.length - 1).length;
            const table = () => token() as Tokens.Table;
            return (
              <Switch>
                <Match when={source() === null}>
                  <Box height={1} flexShrink={0} />
                </Match>
                <Match when={source() !== null && token().type !== 'space'}>
                  <Box
                    flexDirection="column"
                    marginBottom={props.explicitSpacing || token().type === 'text' || index() === last() ? 0 : 1}
                    minWidth={0}
                  >
                    <Switch fallback={<TextLine color={prose()}>{decode(token().raw)}</TextLine>}>
                      <Match when={token().type === 'heading'}>
                        <Text minHeight={1} bold underline={headingDepth() === 1} color={headingColor()}>
                          <Inline tokens={inlines()} width={props.width} />
                        </Text>
                      </Match>
                      <Match when={token().type === 'paragraph' || token().type === 'text'}>
                        <Show
                          when={token().raw.length > 4096}
                          fallback={
                            <Text color={prose()}>
                              <Inline tokens={inlines()} width={props.width} />
                            </Text>
                          }
                        >
                          <LongParagraph token={token() as Tokens.Paragraph} width={props.width} color={prose()} />
                        </Show>
                      </Match>
                      <Match when={token().type === 'code'}>
                        <Show
                          when={code().lang === 'diff' || code().lang === 'patch'}
                          fallback={
                            <CodeBlock
                              code={code().text}
                              language={code().lang}
                              width={props.width}
                              label={false}
                              foreground={prose()}
                            />
                          }
                        >
                          <DiffView diff={code().text} width={props.width} showHunks windowRows />
                        </Show>
                      </Match>
                      <Match when={token().type === 'blockquote'}>
                        <Box
                          borderStyle="single"
                          borderLeft
                          borderTop={false}
                          borderRight={false}
                          borderBottom={false}
                          borderColor={color('border')}
                          paddingLeft={1}
                        >
                          <Blocks
                            tokens={(token() as Tokens.Blockquote).tokens ?? []}
                            width={Math.max(1, props.width - 2)}
                            depth={(props.depth ?? 0) + 1}
                            tone={props.tone}
                          />
                        </Box>
                      </Match>
                      <Match when={token().type === 'list'}>
                        <Box flexDirection="column">
                          <Index each={list().items}>
                            {(item, at) => {
                              const marker = () =>
                                list().ordered ? `${String(start() + at).padStart(markerWidth())}. ` : '- ';
                              const prefix = () =>
                                item().task ? `${marker()}[${item().checked ? 'x' : ' '}] ` : marker();
                              return (
                                <Box>
                                  <Box flexShrink={0}>
                                    <Text color={color(item().task && item().checked ? 'success' : 'info')}>
                                      {prefix()}
                                    </Text>
                                  </Box>
                                  <Box flexGrow={1} flexShrink={1} minWidth={0}>
                                    <Blocks
                                      tokens={item().tokens}
                                      width={Math.max(1, props.width - stringCells(prefix()))}
                                      depth={(props.depth ?? 0) + 1}
                                      tone={props.tone}
                                    />
                                  </Box>
                                </Box>
                              );
                            }}
                          </Index>
                        </Box>
                      </Match>
                      <Match when={token().type === 'table'}>
                        <TableBlock table={table()} width={props.width} prose={prose()} />
                      </Match>
                      <Match when={token().type === 'hr'}>
                        <Text color={color('border')}>{'─'.repeat(props.width)}</Text>
                      </Match>
                    </Switch>
                  </Box>
                </Match>
              </Switch>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}
function TableBlock(props: {table: Tokens.Table; width: number; prose: string | undefined}) {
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
interface TailSource {
  subscribe(update: (source: string, offset: number) => boolean): () => void;
}

export function Markdown(props: MarkdownProps & {tailSource?: TailSource}) {
  const theme = useTheme();
  const {color} = theme;
  const scroll = useContext(ScrollCoordinates);
  const window = scroll && props.tailSource ? createMarkdownWindow() : undefined;
  const projectRows = window && createMarkdownRows();
  const [packed, setPacked] = createSignal(!!window);
  let packedActive = !!window;
  let windowRoot: Renderable | undefined;
  let windowOrigin = 0;
  const updateWindow = (top: number, rows: number, measure: boolean, composing = measure) => {
    if (!window || !windowRoot || windowRoot.isDestroyed) return;
    if (measure) {
      const root = scroll?.content();
      if (root) windowOrigin = rowWithin(windowRoot, root);
    }
    window.viewport(top, rows, windowOrigin, composing);
  };
  if (window && scroll) {
    if (scroll.observe) onCleanup(scroll.observe(updateWindow));
    else
      createComputed(() => {
        scroll.layoutRevision?.();
        updateWindow(scroll.topRow(), scroll.viewRows(), true, false);
      });
  }
  const count = useContext(MarkdownComputations);
  const parse = createMarkdownParser();
  const columns = () => Math.max(1, Math.floor(props.width ?? 80));
  const [sourceOffset, setSourceOffset] = createSignal(0);
  const [tokens, setTokens] = createSignal<Token[]>([], {
    equals: (a, b) => a.length === b.length && a.every((token, index) => token === b[index]),
  });
  const [hasTail, setHasTail] = createSignal(false);
  const [truncated, setTruncated] = createSignal(false);
  let tail: MarkdownTailRenderable | undefined;
  let text = '';
  let source = '';
  let lastOffset = -1;
  let lastWidth = 0;
  let lastStreaming = false;
  let settled: Token[] = [];
  let hadTail = false;
  let tailVisible: boolean | undefined;
  let tailGapRows: number | undefined;
  const paintTail = (visible: boolean, gap: number) => {
    if (!tail || tail.isDestroyed) return;
    if (tailVisible !== visible) {
      tailVisible = visible;
      tail.visible = visible;
    }
    if (tailGapRows !== gap) {
      tailGapRows = gap;
      tail.marginTop = gap;
    }
    if (visible) tail.write(text);
  };
  let packedRows: ReturnType<ReturnType<typeof createMarkdownRows>>;
  let lastTheme = theme.tokens;
  let lastHighlighting = theme.syntaxHighlighting;
  let lastForeground: string | undefined;
  let lastTone: MarkdownProps['tone'];
  const project = (
    next: string,
    offset: number,
    streaming: boolean,
    width: number,
    foreground: string | undefined,
    tone: MarkdownProps['tone'],
  ) => {
    const tokensForTheme = theme.tokens;
    const highlighting = theme.syntaxHighlighting;
    const geometryChanged = lastWidth !== width || lastOffset !== offset;
    const styleChanged =
      lastTheme !== tokensForTheme ||
      lastHighlighting !== highlighting ||
      lastForeground !== foreground ||
      lastTone !== tone;
    if (source === next && !geometryChanged && !styleChanged && lastStreaming === streaming) return true;
    lastTheme = tokensForTheme;
    lastHighlighting = highlighting;
    lastForeground = foreground;
    lastTone = tone;
    source = next;
    lastOffset = offset;
    lastWidth = width;
    lastStreaming = streaming;
    const parsed = parse(source, streaming);
    const open = streaming ? openMarkdownBlock(parsed) : -1;
    const stable =
      open >= 0 &&
      hadTail &&
      open === settled.length &&
      settled.every((token, index) => parsed[index] === token) &&
      source.length <= 262144;
    text = open < 0 ? '' : markdownTailText(parsed[open]!, width);
    let leavingPacked = false;
    if (window && projectRows) {
      const current = stable ? settled : open < 0 ? parsed : parsed.slice(0, open);
      const updateRows = !stable || geometryChanged || styleChanged || !packedRows;
      if (updateRows)
        packedRows = source.length <= 262144 ? projectRows(current, width, theme, foreground, tone) : undefined;
      if (packedRows) {
        settled = current;
        hadTail = open >= 0;
        if (updateRows) window.update(packedRows);
        if (!packedActive) setPacked((packedActive = true));
        const last = settled.findLast(token => token.type !== 'space');
        paintTail(hadTail, hadTail && last && last.type !== 'text' ? 1 : 0);
        return true;
      }
      leavingPacked = packedActive;
    }
    if (!leavingPacked && tail && !tail.isDestroyed && open >= 0) tail.write(text);
    if (leavingPacked || !stable || untrack(sourceOffset) !== offset) {
      settled = open < 0 ? parsed : parsed.slice(0, open);
      hadTail = open >= 0;
      batch(() => {
        setTokens(settled);
        setSourceOffset(offset);
        setHasTail(hadTail);
        setTruncated(source.length > 262144);
        if (leavingPacked) setPacked((packedActive = false));
      });
      return false;
    }
    return true;
  };
  const foreground = () => color(props.tone === 'thinking' ? 'foregroundMuted' : 'foreground');
  let live: {source: string; offset: number} | undefined;
  createComputed(() => {
    count?.('projection');
    const text = props.text;
    const offset = props.sourceOffset ?? 0;
    const streaming = !!props.streaming;
    const width = columns();
    if (!streaming || (live && (live.source === text || live.offset !== offset || !live.source.startsWith(text))))
      live = undefined;
    const prose = foreground();
    const tone = props.tone;
    theme.tokens;
    theme.syntaxHighlighting;
    untrack(() => project(live?.source ?? text, live?.offset ?? offset, streaming, width, prose, tone));
  });
  const stop = props.tailSource?.subscribe((next, offset) => {
    live = {source: next, offset};
    return untrack(() => project(next, offset, true, columns(), foreground(), props.tone));
  });
  if (stop) onCleanup(stop);
  // Token identities from the incremental parser retain their source keys.
  // Locate only the replaced suffix instead of rebuilding a full Map per delta.
  let keyed: Token[] = [];
  let ends: number[] = [];
  let keyOffset: number | undefined;
  let keys = new Map<Token, string>();
  const sourceKeys = createMemo(
    () => {
      const current = tokens();
      const offset = sourceOffset();
      const rawSource = safeText(source.slice(0, 262144));
      if (keyOffset !== offset) {
        keyed = [];
        ends = [];
        keys = new Map();
        keyOffset = offset;
      }
      let first = 0;
      while (first < keyed.length && first < current.length && keyed[first] === current[first]) first++;
      let cursor = ends[first - 1] ?? 0;
      for (let at = first; at < keyed.length; at++) keys.delete(keyed[at]!);
      ends.length = first;
      for (let index = first; index < current.length; index++) {
        const token = current[index]!;
        const at = Math.max(cursor, rawSource.indexOf(token.raw, cursor));
        keys.set(token, `${cursor === 0 ? 'leading' : offset + at}:${token.type}`);
        cursor = at + token.raw.length;
        ends.push(cursor);
      }
      keyed = current;
      return keys;
    },
    undefined,
    {equals: false},
  );
  const rows = createMemo(() => singleLineBlocks(tokens(), columns()));
  const fallbackTailGap = createMemo(() => {
    const previous = tokens().findLast(token => token.type !== 'space');
    return previous && previous.type !== 'text' ? 1 : 0;
  });
  return (
    <Box width={columns()} flexDirection="column" minWidth={0}>
      <Show
        when={packed()}
        fallback={
          <>
            <Show
              when={!!rows()}
              fallback={<Blocks tokens={tokens()} sourceKeys={sourceKeys()} width={columns()} tone={props.tone} />}
            >
              <WindowedRows
                count={rows()!.length}
                render={(first, end) => (
                  <Blocks
                    tokens={rows()!.slice(first(), end())}
                    sourceKeys={sourceKeys()}
                    width={columns()}
                    explicitSpacing
                    tone={props.tone}
                  />
                )}
              />
            </Show>
            <Show when={hasTail()}>
              <cosmew_markdown_tail
                ref={node => {
                  tail = node;
                  node.write(text);
                }}
                width={columns()}
                minHeight={1}
                flexShrink={0}
                marginTop={fallbackTailGap()}
                wrapMode="none"
                fg={color(props.tone === 'thinking' ? 'foregroundMuted' : 'foreground')}
              />
            </Show>
            {truncated() ? <Text>… Markdown truncated at 262144 characters</Text> : null}
          </>
        }
      >
        <box
          width="100%"
          flexShrink={0}
          ref={node => {
            windowRoot = node;
            window!.attachRoot(node);
            node.onSizeChange = () => updateWindow(scroll!.topRow(), scroll!.viewRows(), true);
            updateWindow(scroll!.topRow(), scroll!.viewRows(), true, false);
          }}
        >
          <cosmew_markdown_window
            width="100%"
            position="absolute"
            wrapMode="none"
            ref={node => window!.attachText(node)}
          />
        </box>
        <cosmew_markdown_tail
          ref={node => {
            tail = node;
            tailVisible = tailGapRows = undefined;
            const last = settled.findLast(token => token.type !== 'space');
            paintTail(hadTail, hadTail && last && last.type !== 'text' ? 1 : 0);
          }}
          width={columns()}
          minHeight={1}
          flexShrink={0}
          wrapMode="none"
          fg={foreground()}
        />
      </Show>
    </Box>
  );
}
