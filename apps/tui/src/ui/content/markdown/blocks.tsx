/** @jsxImportSource @opentui/solid */
import {
  batch,
  createComputed,
  createMemo,
  createSignal,
  For,
  Index,
  Match,
  Show,
  Switch,
  untrack,
  useContext,
} from 'solid-js';
import {Lexer, type Token, type Tokens} from 'marked';
import {Box, Text} from '../../primitives/primitives';
import {useTheme} from '../../../contexts/theme';
import {DiffView} from '../diff';
import {CodeBlock} from '../code-block';
import {stringCells, TextLine} from '../../primitives/text-line';
import {decode} from './markdown-logic';
import {Inline, LongParagraph} from './inline';
import {TableBlock} from './table';
import {MarkdownComputations, type BlockSource, type MarkdownProps} from './types';

export function Blocks(props: {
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
  const [entries, setEntries] = createSignal<BlockSource[]>([]);
  // Các block đã hoàn tất tự giữ signal riêng. Delta ở đuôi cập nhật signal của nó mà
  // không tạo lại đối tượng mục, mảng khoá hay proxy store đệ quy cho lịch sử.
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
