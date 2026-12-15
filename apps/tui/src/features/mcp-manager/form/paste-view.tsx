/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {
  OpenDialogDetailStrip,
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
} from '../../../ui/dialog/open-dialog';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {wrapText} from '../../../ui/primitives/text-line';
import {DiscardForm} from '../views/setup-ui';
import {CandidateReview} from '../views/review-view';
import {usePasteSetup, type PasteSetupProps} from './use-paste-setup';

export function PasteSetup(props: PasteSetupProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const s = usePasteSetup(props);

  return (
    <Show
      when={!s.review()}
      fallback={
        <CandidateReview
          width={props.width}
          embedded={props.embedded}
          snapshot={props.snapshot}
          readClipboard={props.readClipboard}
          onSnapshot={props.onSnapshot}
          onAdded={props.onAdded}
          mode="paste"
          groups={[
            {
              items: s.candidates().map(candidate => ({
                candidate,
                alreadyConfigured:
                  props.snapshot?.servers.some(
                    server =>
                      server.name === candidate.name ||
                      (candidate.config.transport === 'http' && server.endpoint === candidate.config.url),
                  ) ?? false,
              })),
            },
          ]}
          problems={s.problems()}
          onBack={() => s.setReview(false)}
        />
      }
    >
      <Show
        when={!s.discard()}
        fallback={
          <DiscardForm
            width={props.width}
            embedded={props.embedded}
            title={s.tr('Discard pasted setup?', 'Bỏ cấu hình đã dán?')}
            keep={() => s.setDiscard(false)}
            discard={() => {
              s.setDiscard(false);
              s.updateText('');
              props.onBack();
            }}
          />
        }
      >
        <OpenDialogLayout
          width={props.width}
          embedded={props.embedded}
          header={
            <OpenDialogHeader
              title={s.tr('Paste MCP setup', 'Dán cấu hình MCP')}
              subtitle={s.tr('URL, command, or JSON', 'URL, lệnh hoặc JSON')}
              closeLabel={s.tr('esc back', 'esc quay lại')}
              width={props.width}
              isActive={!s.task.busy()}
              onClose={s.handleBack}
            />
          }
          detail={
            <OpenDialogDetailStrip
              lines={s.detailLines()}
              notice={s.detailNotice()}
              width={props.width}
              inset={s.inset()}
            />
          }
          footer={
            <OpenDialogFooter
              width={props.width}
              inset={s.inset()}
              isActive={!s.task.busy()}
              secondary={s.secondaryFooter()}
              primary={s.primaryFooter()}
            />
          }
        >
          <Box
            flexDirection="column"
            width="100%"
            minWidth={0}
            paddingTop={1}
            paddingLeft={s.inset()}
            paddingRight={s.inset()}
            gap={1}
          >
            <For
              each={wrapText(
                s.tr(
                  'Paste any MCP link, npx/uvx command, or mcpServers JSON snippet from a README:',
                  'Dán liên kết MCP, lệnh npx/uvx hoặc đoạn JSON mcpServers từ README:',
                ),
                s.contentWidth(),
              )}
            >
              {line => <Text color={theme.color('foregroundMuted')}>{line}</Text>}
            </For>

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
                when={s.text().length > 0}
                fallback={
                  <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                    <Text color={ui.color('accent')}>{'▏'}</Text>
                    {s.tr('Paste URL, command, or JSON here…', 'Dán URL, lệnh hoặc JSON vào đây…')}
                  </Text>
                }
              >
                <Show when={s.previewLines().hiddenAbove > 0}>
                  <Text color={theme.color('foregroundSubtle')}>
                    {s.tr(
                      `… ${s.previewLines().hiddenAbove} earlier ${s.previewLines().hiddenAbove === 1 ? 'line' : 'lines'}`,
                      `… còn ${s.previewLines().hiddenAbove} dòng phía trên`,
                    )}
                  </Text>
                </Show>
                <For each={s.previewLines().items}>
                  {(line, idx) => (
                    <Text color={theme.color('foreground')} wrap="truncate-end">
                      {line || ' '}
                      <Show when={idx() === s.previewLines().items.length - 1}>
                        <Text color={ui.color('accent')}>{'▏'}</Text>
                      </Show>
                    </Text>
                  )}
                </For>
              </Show>
            </Box>
          </Box>
        </OpenDialogLayout>
      </Show>
    </Show>
  );
}
