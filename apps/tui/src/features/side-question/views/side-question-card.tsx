/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {useUiLanguage} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {
  computeSideQuestionLayout,
  formatSideQuestionBody,
  sideQuestionHeaderParts,
  sideQuestionShortcutHint,
} from '../logic';
import type {SideQuestionState} from '../types';

export interface SideQuestionCardProps {
  state: SideQuestionState;
  width: number;
  terminalRows: number;
  submissionBusy: boolean;
}

export function SideQuestionCard(props: SideQuestionCardProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const {language} = useUiLanguage();

  const layout = createMemo(() => computeSideQuestionLayout(props.width, props.terminalRows));
  const body = createMemo(() =>
    formatSideQuestionBody({
      phase: props.state.phase,
      answer: props.state.answer,
      error: props.state.error,
      width: layout().innerWidth,
      maxBodyRows: layout().maxBodyRows,
      language: language(),
    }),
  );
  const header = createMemo(() =>
    sideQuestionHeaderParts({
      question: props.state.question,
      phase: props.state.phase,
      copied: props.state.copied,
      truncatedTop: body().truncatedTop,
      width: layout().innerWidth,
      language: language(),
    }),
  );
  const hint = createMemo(() =>
    sideQuestionShortcutHint({
      phase: props.state.phase,
      hasAnswer: Boolean(props.state.answer.trim()),
      submissionBusy: props.submissionBusy,
      language: language(),
      maxWidth: layout().innerWidth,
    }),
  );

  const panelBg = () => theme.color('backgroundPanel');
  const borderColor = () => {
    if (props.state.phase === 'error') return theme.color('error');
    if (props.state.phase === 'streaming') return theme.color('accent');
    return ui.readableRule() ?? theme.color('border');
  };
  const badgeColor = () => {
    if (props.state.copied) return theme.color('success');
    if (props.state.phase === 'error') return theme.color('error');
    if (props.state.phase === 'streaming') return theme.color('accent');
    return theme.color('foregroundMuted');
  };

  return (
    <Show when={props.state.phase !== 'idle'}>
      <Box
        width={layout().outerWidth}
        flexDirection="column"
        flexShrink={0}
        overflow="hidden"
        backgroundColor={panelBg()}
        borderStyle={layout().compact ? undefined : 'round'}
        borderColor={layout().compact ? undefined : borderColor()}
        paddingX={layout().compact ? 0 : 1}
      >
        <Box
          width={layout().innerWidth}
          height={1}
          flexDirection="row"
          justifyContent="space-between"
          flexShrink={0}
          overflow="hidden"
          backgroundColor={panelBg()}
        >
          <Text
            flexShrink={1}
            minWidth={0}
            wrap="truncate-end"
            backgroundColor={panelBg()}
            color={theme.color('foreground')}
          >
            <Text bold color={theme.color('accent')} backgroundColor={panelBg()}>
              {header().prefix}
            </Text>
            <Show when={header().question}>
              <Text color={theme.color('foreground')} backgroundColor={panelBg()}>
                {` ${header().question}`}
              </Text>
            </Show>
          </Text>
          <Show when={header().badge}>
            <Text
              flexShrink={0}
              bold={props.state.copied}
              color={badgeColor()}
              backgroundColor={panelBg()}
              wrap="truncate-end"
            >
              {header().badge}
            </Text>
          </Show>
        </Box>
        <For each={body().lines}>
          {(line, index) => {
            const isNoticeLine = () =>
              body().isPlaceholder || (body().truncatedBottom > 0 && index() === body().lines.length - 1);
            return (
              <Text
                width={layout().innerWidth}
                height={1}
                wrap="truncate-end"
                backgroundColor={panelBg()}
                color={
                  body().isError
                    ? theme.color('error')
                    : isNoticeLine()
                      ? theme.color('foregroundMuted')
                      : theme.color('foreground')
                }
                italic={body().isPlaceholder}
              >
                {line || ' '}
              </Text>
            );
          }}
        </For>
        <Text
          width={layout().innerWidth}
          height={1}
          wrap="truncate-end"
          backgroundColor={panelBg()}
          color={theme.color('foregroundMuted')}
        >
          {hint()}
        </Text>
      </Box>
    </Show>
  );
}
