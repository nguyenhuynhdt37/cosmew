/** @jsxImportSource @opentui/solid */
import {createMemo, Index} from 'solid-js';
import {Lexer, type Token, type Tokens} from 'marked';
import {Text} from '../../primitives/primitives';
import {WindowedRows} from '../../primitives/windowed-rows';
import {useTheme} from '../../../contexts/theme';
import {wrapRuns} from '../../primitives/text-line';
import {inlineRuns} from './markdown-logic';

export function Inline(props: {tokens: Token[]; width?: number}) {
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

export function LongParagraph(props: {
  token: Tokens.Paragraph | Tokens.Text;
  width: number;
  color: string | undefined;
}) {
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
