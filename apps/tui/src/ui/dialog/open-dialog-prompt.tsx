/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../contexts/theme';
import {OpenDialogFooter, OpenDialogHeader, OpenDialogLayout} from './open-dialog';
import {Box, Text} from '../primitives/primitives';
import {safeText, wrapText} from '../primitives/text-line';
import {useUiTheme} from '../tokens/ui-theme';
import {useOpenDialogPrompt, type OpenDialogPromptProps} from './use-open-dialog-prompt';

export type {OpenDialogPromptAction} from './open-dialog-prompt-helpers';
export type {OpenDialogPromptProps} from './use-open-dialog-prompt';

/** Full-viewport prompt dialog modeled after OpenCode's DialogPrompt with immediate typing, paste, masking, and inline validation. */
export function OpenDialogPrompt(props: OpenDialogPromptProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const ctrl = useOpenDialogPrompt(props);

  return (
    <OpenDialogLayout
      width={props.width}
      embedded={props.embedded}
      header={
        <OpenDialogHeader
          title={props.title}
          subtitle={props.subtitle}
          closeLabel={ctrl.tr('esc back', 'esc quay lại')}
          width={props.width}
          isActive={!props.busy}
          onClose={props.onCancel}
        />
      }
      footer={
        <OpenDialogFooter
          width={props.width}
          inset={ctrl.inset()}
          isActive={!props.busy}
          secondary={ctrl.secondaryFooter()}
          primary={ctrl.primaryFooter()}
        />
      }
    >
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        paddingTop={1}
        paddingLeft={ctrl.inset()}
        paddingRight={ctrl.inset()}
        gap={1}
      >
        <Show when={ctrl.descriptionLines().length > 0}>
          <Box flexDirection="column" width="100%" minWidth={0}>
            <For each={ctrl.descriptionLines()}>
              {line => <Text color={theme.color('foregroundMuted')}>{line}</Text>}
            </For>
          </Box>
        </Show>

        {props.children}

        <Box
          flexDirection="column"
          width="100%"
          minWidth={0}
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
          backgroundColor={theme.colors ? theme.color('backgroundPanel') : undefined}
        >
          <Show
            when={props.multiline && ctrl.edit().text.includes('\n')}
            fallback={
              <Show
                when={ctrl.edit().text.length > 0}
                fallback={
                  <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                    <Text color={ui.color('accent')}>{'▏'}</Text>
                    {safeText(props.placeholder ?? ctrl.tr('Type or paste value…', 'Nhập hoặc dán giá trị…'))}
                  </Text>
                }
              >
                <Text color={theme.color('foreground')} wrap="truncate-end">
                  {ctrl.renderedSingleLine()}
                </Text>
              </Show>
            }
          >
            <Show when={ctrl.renderedMultiline().hiddenAbove > 0}>
              <Text color={theme.color('foregroundMuted')}>
                {ctrl.tr(
                  `… ${ctrl.renderedMultiline().hiddenAbove} line${ctrl.renderedMultiline().hiddenAbove === 1 ? '' : 's'} above`,
                  `… còn ${ctrl.renderedMultiline().hiddenAbove} dòng phía trên`,
                )}
              </Text>
            </Show>
            <For each={ctrl.renderedMultiline().preview}>
              {line => (
                <Text color={theme.color('foreground')} wrap="truncate-end">
                  {line}
                </Text>
              )}
            </For>
            <Show when={ctrl.renderedMultiline().hiddenBelow > 0}>
              <Text color={theme.color('foregroundMuted')}>
                {ctrl.tr(
                  `… +${ctrl.renderedMultiline().hiddenBelow} more lines`,
                  `… còn ${ctrl.renderedMultiline().hiddenBelow} dòng phía dưới`,
                )}
              </Text>
            </Show>
          </Show>
        </Box>

        <Show when={props.error}>
          {err => (
            <For each={wrapText(safeText(err()), Math.max(16, props.width - ctrl.inset() * 2))}>
              {line => <Text color={ui.color('error')}>{line}</Text>}
            </For>
          )}
        </Show>

        <Show when={props.busy}>
          <Text color={ui.color('accent')}>{`… ${safeText(ctrl.busyText())}`}</Text>
        </Show>
      </Box>
    </OpenDialogLayout>
  );
}
