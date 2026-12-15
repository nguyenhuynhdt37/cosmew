/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {Box, Text} from '../../primitives/primitives';
import {WindowedRows} from '../../primitives/windowed-rows';
import {Blocks} from './blocks';
import type {MarkdownProps, TailSource} from './types';
import {useMarkdownProjection} from './use-markdown-projection';

export function Markdown(props: MarkdownProps & {tailSource?: TailSource}) {
  const proj = useMarkdownProjection(props);

  return (
    <Box width={proj.columns()} flexDirection="column" minWidth={0}>
      <Show
        when={proj.packed()}
        fallback={
          <>
            <Show
              when={!!proj.rows()}
              fallback={
                <Blocks
                  tokens={proj.tokens()}
                  sourceKeys={proj.sourceKeys()}
                  width={proj.columns()}
                  tone={props.tone}
                />
              }
            >
              <WindowedRows
                count={proj.rows()!.length}
                render={(first, end) => (
                  <Blocks
                    tokens={proj.rows()!.slice(first(), end())}
                    sourceKeys={proj.sourceKeys()}
                    width={proj.columns()}
                    explicitSpacing
                    tone={props.tone}
                  />
                )}
              />
            </Show>
            <Show when={proj.hasTail()}>
              <cosmew_markdown_tail
                ref={proj.attachFallbackTail}
                width={proj.columns()}
                minHeight={1}
                flexShrink={0}
                marginTop={proj.fallbackTailGap()}
                wrapMode="none"
                fg={proj.foreground()}
              />
            </Show>
            {proj.truncated() ? <Text>… Markdown truncated at 262144 characters</Text> : null}
          </>
        }
      >
        <box width="100%" flexShrink={0} ref={proj.attachWindowRoot}>
          <cosmew_markdown_window width="100%" position="absolute" wrapMode="none" ref={proj.attachWindowText} />
        </box>
        <cosmew_markdown_tail
          ref={proj.attachPackedTail}
          width={proj.columns()}
          minHeight={1}
          flexShrink={0}
          wrapMode="none"
          fg={proj.foreground()}
        />
      </Show>
    </Box>
  );
}
