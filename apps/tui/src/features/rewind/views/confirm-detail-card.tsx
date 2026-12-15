/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {Box, Text} from '../../../ui/primitives/primitives';
import {TextLine, safeText, wrapText} from '../../../ui/primitives/text-line';
import type {RewindController} from '../use-rewind';

export function RewindConfirmDetailCard(props: {controller: RewindController; width: number}) {
  const c = () => props.controller;
  const cp = () => c().checkpoint();
  const row = () => c().currentRow();
  const wrapWidth = () => Math.max(16, props.width - 2);
  const fullPrompt = () => safeText(cp()?.text || cp()?.prompt || '(checkpoint)');
  const fileLines = () => row()?.fileLines ?? [];
  const muted = () => c().muted();

  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      <Text bold color={c().theme.color('accent')} wrap="truncate-end">
        {c().tr('Checkpoint details', 'Chi tiết mốc')}
      </Text>
      <Show when={row()?.meta}>{meta => <TextLine color={muted()}>{safeText(meta())}</TextLine>}</Show>
      <Box marginTop={1} flexDirection="column" minWidth={0}>
        <For each={wrapText(fullPrompt(), wrapWidth())}>{line => <TextLine>{line}</TextLine>}</For>
      </Box>
      <Box marginTop={1} flexDirection="column" minWidth={0}>
        <Show
          when={cp()?.restorable}
          fallback={
            <>
              <TextLine color={c().theme.color('warning')}>
                {c().tr('⚠ Code restore is unavailable for this checkpoint.', '⚠ Không thể khôi phục mã từ mốc này.')}
              </TextLine>
              <TextLine color={muted()}>
                {c().tr(
                  'Conversation restore and summarize remain available.',
                  'Vẫn có thể khôi phục hoặc tóm tắt cuộc trò chuyện.',
                )}
              </TextLine>
            </>
          }
        >
          <TextLine color={muted()}>
            {`Affected files: ${cp()?.files ?? 0}${cp()?.files ? '' : ' (no workspace file changes recorded)'}`}
          </TextLine>
          <Show when={fileLines().length > 0}>
            <For each={fileLines()}>
              {line => (
                <TextLine color={muted()} wrap="truncate-end">
                  {safeText(line)}
                </TextLine>
              )}
            </For>
          </Show>
        </Show>
      </Box>
      <Box marginTop={1} flexDirection="column" minWidth={0}>
        <TextLine color={muted()}>
          {c().tr(
            'Shell, MCP and subagent changes are not restored.',
            'Thao tác của shell, MCP và tác nhân phụ không được khôi phục.',
          )}
        </TextLine>
      </Box>
    </Box>
  );
}
