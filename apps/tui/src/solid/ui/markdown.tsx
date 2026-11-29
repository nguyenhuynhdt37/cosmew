/** @jsxImportSource @opentui/solid */
import {
  batch,
  createContext,
  createMemo,
  createComputed,
  createSignal,
  Index,
  For,
  Show,
  Switch,
  Match,
  untrack,
  useContext,
} from 'solid-js';
import {createStore} from 'solid-js/store';
import {Lexer, type Token, type Tokens} from 'marked';
import {Box, Text} from './primitives';
import {WindowedRows} from './windowed-rows';
import {useTheme} from '../contexts/theme';
import {DiffView} from './diff';
import {CodeBlock} from './code-block';
import {safeText, stringCells, TextLine, wrapRuns} from './text-line';
import {
  decode,
  inlineRuns,
  createMarkdownParser,
  markdownFenceOpen,
  singleLineBlocks,
} from '../../core/ui/markdown-logic';
export type {MarkdownProps} from '../../core/ui/markdown-types';
import type {MarkdownProps} from '../../core/ui/markdown-types';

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
  streaming?: boolean;
  sourceKeys?: ReadonlyMap<Token, string>;
}) {
  const {color} = useTheme();
  const countComputation = useContext(MarkdownComputations);
  const prose = () => color(props.tone === 'thinking' ? 'foregroundMuted' : 'foreground');
  const last = createMemo(() => props.tokens.findLastIndex(token => token !== null && token.type !== 'space'));
  const entries = createMemo(() => {
    let previous = 'start';
    return props.tokens.map((token, at) => {
      const key = token === null ? `gap:${previous}` : (props.sourceKeys?.get(token) ?? `position:${at}:${token.type}`);
      previous = key;
      return {key, token};
    });
  });
  // Publish only changed token identities. A single map memo would invalidate
  // every completed block source on each delta, even though parsing retained it.
  // Function boxes keep Marked tokens opaque to Solid's recursive store proxy.
  const [byKey, setByKey] = createStore<Record<string, {read: () => Token | null}>>({});
  const [keys, setKeys] = createSignal<string[]>([], {
    equals: (a, b) => a.length === b.length && a.every((key, at) => key === b[at]),
  });
  createComputed(() => {
    const next = entries();
    untrack(() =>
      batch(() => {
        const present = new Set(next.map(entry => entry.key));
        for (const entry of next) {
          if (!byKey[entry.key] || byKey[entry.key]!.read() !== entry.token)
            setByKey(entry.key, {read: () => entry.token});
        }
        for (const key of Object.keys(byKey)) if (!present.has(key)) setByKey(key, undefined!);
        setKeys(next.map(entry => entry.key));
      }),
    );
  });
  return (
    <Show when={(props.depth ?? 0) <= 24} fallback={<Text>…</Text>}>
      <Box flexDirection="column" minWidth={0}>
        <For each={keys()}>
          {(key, index) => {
            const source = createMemo<Token | null>(previous => {
              countComputation?.(key);
              return byKey[key] ? byKey[key]!.read() : previous;
            }, byKey[key]!.read());
            const token = () => source()!;
            const inlineToken = () => token() as Tokens.Paragraph;
            const code = () => token() as Tokens.Code;
            const inlines = createMemo(() => inlineToken()?.tokens ?? Lexer.lexInline(inlineToken()?.text ?? ''));
            const list = () => token() as Tokens.List;
            const start = () => Number(list().start || 1);
            const markerWidth = () => String(start() + list().items.length - 1).length;
            const table = () => token() as Tokens.Table;
            const cellWidth = () => Math.max(1, Math.floor(props.width / table().header.length) - 1);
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
                        <Text minHeight={1} bold color={color('markdownHeading')}>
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
                              provisional={!!props.streaming && markdownFenceOpen(code().raw)}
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
                            streaming={props.streaming}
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
                                      streaming={props.streaming}
                                    />
                                  </Box>
                                </Box>
                              );
                            }}
                          </Index>
                        </Box>
                      </Match>
                      <Match when={token().type === 'table'}>
                        <Show
                          when={props.width < table().header.length * 8}
                          fallback={
                            <Box flexDirection="column">
                              <TableRow
                                cells={table().header}
                                width={cellWidth()}
                                bold
                                color={color('markdownHeading')}
                              />
                              <Text color={color('border')}>
                                {'─'.repeat(
                                  Math.max(1, Math.min(props.width, (cellWidth() + 1) * table().header.length - 1)),
                                )}
                              </Text>
                              <Index each={table().rows}>
                                {cells => <TableRow cells={cells()} width={cellWidth()} color={prose()} />}
                              </Index>
                            </Box>
                          }
                        >
                          <Box flexDirection="column">
                            <Index each={table().rows}>
                              {cells => (
                                <Box flexDirection="column" marginBottom={1}>
                                  <Index each={cells()}>
                                    {(cell, col) => (
                                      <Text color={prose()}>
                                        <Text bold color={color('markdownHeading')}>
                                          {safeText(decode(table().header[col]?.text ?? ''))}
                                        </Text>
                                        : <Inline tokens={cell().tokens} />
                                      </Text>
                                    )}
                                  </Index>
                                </Box>
                              )}
                            </Index>
                          </Box>
                        </Show>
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
function TableRow(props: {cells: Tokens.TableCell[]; width: number; bold?: boolean; color?: string}) {
  return (
    <Box>
      <Index each={props.cells}>
        {cell => (
          <Box width={props.width} marginRight={1} minWidth={0}>
            <Text bold={props.bold} color={props.color}>
              <Inline tokens={cell().tokens} width={props.width} />
            </Text>
          </Box>
        )}
      </Index>
    </Box>
  );
}
export function Markdown(props: MarkdownProps) {
  const parse = createMarkdownParser();
  const tokens = createMemo(() => parse(props.text, props.streaming));
  const sourceKeys = createMemo(() => {
    let cursor = 0;
    const source = safeText(props.text.slice(0, 262144));
    const keys = new Map<Token, string>();
    for (const token of tokens()) {
      const at = Math.max(cursor, source.indexOf(token.raw, cursor));
      keys.set(token, `${cursor === 0 ? 'leading' : (props.sourceOffset ?? 0) + at}:${token.type}`);
      cursor = at + token.raw.length;
    }
    return keys;
  });
  const columns = () => Math.max(1, Math.floor(props.width ?? 80));
  const rows = createMemo(() => singleLineBlocks(tokens(), columns()));
  return (
    <Box width={columns()} flexDirection="column" minWidth={0}>
      <Show
        when={!!rows()}
        fallback={
          <Blocks
            tokens={tokens()}
            sourceKeys={sourceKeys()}
            width={columns()}
            tone={props.tone}
            streaming={props.streaming}
          />
        }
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
              streaming={props.streaming}
            />
          )}
        />
      </Show>
      {props.text.length > 262144 ? <Text>… Markdown truncated at 262144 characters</Text> : null}
    </Box>
  );
}
