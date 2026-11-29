/** @jsxImportSource @opentui/solid */
import {createMemo, mergeProps} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Lexer, type Token, type Tokens} from 'marked';
import {Box, Text} from './primitives';
import {WindowedRows} from './windowed-rows';
import {useTheme} from '../contexts/theme';
import {DiffView} from './diff';
import {CodeBlock} from './code-block';
import {safeText, stringCells, TextLine, wrapRuns} from './text-line';
import {decode, inlineRuns, parseMarkdown, singleLineBlocks} from '../../core/ui/markdown-logic';
export type {MarkdownProps} from '../../core/ui/markdown-types';
import type {MarkdownProps} from '../../core/ui/markdown-types';
function Inline(props: {tokens: Token[]; width?: number}) {
  const {color} = useTheme();
  const lines = createMemo(() => {
    const runs = inlineRuns(props.tokens);
    return props.width === undefined ? [runs] : wrapRuns(runs, props.width);
  });
  return lines().map((line, row) => (
    <>
      {row ? '\n' : null}
      {line.map(({text, style}) => {
        const {colorToken, ...modifiers} = style ?? {};
        return (
          <Text {...modifiers} color={colorToken ? color(colorToken) : undefined}>
            {text}
          </Text>
        );
      })}
    </>
  ));
}
/** Long paragraphs need row windowing too, even when they contain no newline. */
function LongParagraph(props: {token: Tokens.Paragraph | Tokens.Text; width: number; color: string | undefined}) {
  const theme = useTheme();
  const lines = createMemo(() =>
    wrapRuns(inlineRuns(props.token.tokens ?? Lexer.lexInline(props.token.text)), props.width),
  );
  return (
    <WindowedRows count={lines().length}>
      {(first, end) => (
        <Text color={props.color}>
          {lines()
            .slice(first, end)
            .map((line, row) => (
              <>
                {row ? '\n' : null}
                {line.length
                  ? line.map(({text, style}) => {
                      const {colorToken, ...modifiers} = style ?? {};
                      return (
                        <Text {...modifiers} color={colorToken ? theme.color(colorToken) : undefined}>
                          {text}
                        </Text>
                      );
                    })
                  : ' '}
              </>
            ))}
        </Text>
      )}
    </WindowedRows>
  );
}
function Blocks(input: {
  tokens: (Token | null)[];
  width: number;
  depth?: number;
  explicitSpacing?: boolean;
  tone?: MarkdownProps['tone'];
}) {
  const props = mergeProps({depth: 0, explicitSpacing: false}, input);
  const {color} = useTheme();
  const prose = () => color(props.tone === 'thinking' ? 'foregroundMuted' : 'foreground');
  if (props.depth > 24) return <Text>…</Text>;
  const inline = (token: Tokens.Paragraph | Tokens.Heading | Tokens.Text): JSX.Element => (
    <Inline tokens={token.tokens ?? Lexer.lexInline(token.text)} width={props.width} />
  );
  const last = () => props.tokens.findLastIndex(token => token !== null && token.type !== 'space');
  return (
    <Box flexDirection="column" minWidth={0}>
      {props.tokens.map((token, index) => {
        if (token === null) return <Box height={1} flexShrink={0} />;
        let content: JSX.Element;
        switch (token.type) {
          case 'space':
            return null;
          case 'heading':
            content = (
              <Text minHeight={1} bold color={color('markdownHeading')}>
                {inline(token as Tokens.Heading)}
              </Text>
            );
            break;
          case 'paragraph':
          case 'text':
            content =
              token.raw.length > 4096 ? (
                <LongParagraph token={token as Tokens.Paragraph} width={props.width} color={prose()} />
              ) : (
                <Text color={prose()}>{inline(token as Tokens.Paragraph)}</Text>
              );
            break;
          case 'code':
            content =
              token.lang === 'diff' || token.lang === 'patch' ? (
                <DiffView diff={token.text} width={props.width ?? 80} showHunks windowRows />
              ) : (
                <CodeBlock
                  code={token.text}
                  language={token.lang}
                  width={props.width}
                  label={false}
                  foreground={prose()}
                />
              );
            break;
          case 'blockquote':
            content = (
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
                  tokens={token.tokens ?? []}
                  width={Math.max(1, props.width - 2)}
                  depth={props.depth + 1}
                  tone={props.tone}
                />
              </Box>
            );
            break;
          case 'list': {
            const list = token as Tokens.List;
            const start = Number(list.start || 1);
            const markerWidth = String(start + list.items.length - 1).length;
            content = (
              <Box flexDirection="column">
                {list.items.map((item, at) => {
                  const marker = list.ordered ? `${String(start + at).padStart(markerWidth)}. ` : '- ';
                  const prefix = item.task ? `${marker}[${item.checked ? 'x' : ' '}] ` : marker;
                  return (
                    <Box>
                      <Box flexShrink={0}>
                        <Text color={color(item.task && item.checked ? 'success' : 'info')}>{prefix}</Text>
                      </Box>
                      <Box flexGrow={1} flexShrink={1} minWidth={0}>
                        <Blocks
                          tokens={item.tokens}
                          width={Math.max(1, props.width - stringCells(prefix))}
                          depth={props.depth + 1}
                          tone={props.tone}
                        />
                      </Box>
                    </Box>
                  );
                })}
              </Box>
            );
            break;
          }
          case 'table': {
            const table = token as Tokens.Table;
            if (props.width < table.header.length * 8) {
              content = (
                <Box flexDirection="column">
                  {table.rows.map(cells => (
                    <Box flexDirection="column" marginBottom={1}>
                      {cells.map((cell, col) => (
                        <Text color={prose()}>
                          <Text bold color={color('markdownHeading')}>
                            {safeText(decode(table.header[col]?.text ?? ''))}
                          </Text>
                          : <Inline tokens={cell.tokens} />
                        </Text>
                      ))}
                    </Box>
                  ))}
                </Box>
              );
              break;
            }
            const cellWidth = Math.max(1, Math.floor(props.width / table.header.length) - 1);
            const row = (cells: Tokens.TableCell[], bold: boolean) => (
              <Box>
                {cells.map(cell => (
                  <Box width={cellWidth} marginRight={1} minWidth={0}>
                    <Text bold={bold} color={bold ? color('markdownHeading') : prose()}>
                      <Inline tokens={cell.tokens} width={cellWidth} />
                    </Text>
                  </Box>
                ))}
              </Box>
            );
            content = (
              <Box flexDirection="column">
                {row(table.header, true)}
                <Text color={color('border')}>
                  {'─'.repeat(Math.max(1, Math.min(props.width, (cellWidth + 1) * table.header.length - 1)))}
                </Text>
                {table.rows.map(cells => row(cells, false))}
              </Box>
            );
            break;
          }
          case 'hr':
            content = <Text color={color('border')}>{'─'.repeat(props.width)}</Text>;
            break;
          default:
            content = <TextLine color={prose()}>{decode(token.raw)}</TextLine>;
        }
        return (
          <Box
            flexDirection="column"
            marginBottom={props.explicitSpacing || token.type === 'text' || index === last() ? 0 : 1}
            minWidth={0}
          >
            {content}
          </Box>
        );
      })}
    </Box>
  );
}
export function Markdown(props: MarkdownProps) {
  const tokens = createMemo(() => parseMarkdown(props.text));
  const columns = () => Math.max(1, Math.floor(props.width ?? 80));
  const rows = createMemo(() => singleLineBlocks(tokens(), columns()));
  return (
    <Box width={columns()} flexDirection="column" minWidth={0}>
      {rows() ? (
        <WindowedRows count={rows()!.length}>
          {(first, end) => (
            <Blocks tokens={rows()!.slice(first, end)} width={columns()} explicitSpacing tone={props.tone} />
          )}
        </WindowedRows>
      ) : (
        <Blocks tokens={tokens()} width={columns()} tone={props.tone} />
      )}
      {props.text.length > 262144 ? <Text>… Markdown truncated at 262144 characters</Text> : null}
    </Box>
  );
}
