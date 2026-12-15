/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {CosmewMascot} from '../../../ui/feedback/cosmew-mascot';
import {NoticeLine, Notices, type TranscriptNotice} from '../../../ui/feedback/notices';
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {COSMEW_WORDMARK, fitCellWidth, formatRelativeAge} from '../hero/logic';
import type {
  HomeStageBrandProps,
  HomeStageEnvironmentStripProps,
  HomeStageQuickActionsProps,
  HomeStageSessionSectionProps,
  StageMouseTrigger,
} from '../types';
import {MASCOT_HEIGHT, STARTER_PROMPTS, WORDMARK_WIDTH} from './helpers';

export function HomeStageBrand(props: HomeStageBrandProps) {
  return (
    <Box width={props.stageWidth} height={MASCOT_HEIGHT} justifyContent="center" flexShrink={0}>
      <Box flexDirection="row" flexShrink={0}>
        <Box width={props.mascotWidth} height={MASCOT_HEIGHT} marginRight={2} flexShrink={0} flexDirection="column">
          <CosmewMascot width={props.stageWidth} animate={props.animateMascot} />
        </Box>
        <Box width={WORDMARK_WIDTH} height={MASCOT_HEIGHT} flexDirection="column" flexShrink={0}>
          <For each={COSMEW_WORDMARK}>
            {(row, index) => (
              <Text height={1} color={props.wordmarkColors[index()]}>
                {row}
              </Text>
            )}
          </For>
        </Box>
      </Box>
    </Box>
  );
}

export function HomeStageActionCta(props: {
  stageWidth: number;
  action: string;
  connected: boolean;
  onCommand?: (command: string) => void;
  trigger: StageMouseTrigger;
}) {
  const ui = useUiTheme();
  return (
    <Show when={props.action}>
      {cta => (
        <Box width={props.stageWidth} height={1} justifyContent="center" flexShrink={0}>
          <Text
            color={ui.color('command')}
            bold
            onMouseDown={
              props.onCommand
                ? event => props.trigger(event, props.connected ? '/model' : '/login', props.onCommand)
                : undefined
            }
          >
            {fitCellWidth(cta(), props.stageWidth)}
          </Text>
        </Box>
      )}
    </Show>
  );
}

export function HomeStageWarning(props: {
  stageWidth: number;
  exitKey?: string;
  warning?: string;
  onWarningClick?: () => void;
  trigger: StageMouseTrigger;
}) {
  const theme = useTheme();
  return (
    <Show when={!props.exitKey && props.warning}>
      {warn => (
        <Box width={props.stageWidth} marginTop={1} flexDirection="column" flexShrink={0}>
          <For each={safeText(warn()).split('\n')}>
            {line => (
              <Text
                wrap="wrap"
                color={theme.color('warning')}
                onMouseDown={
                  props.onWarningClick
                    ? event => props.trigger(event, 'warning', () => props.onWarningClick?.())
                    : undefined
                }
              >
                {`⚠ ${line}`}
              </Text>
            )}
          </For>
        </Box>
      )}
    </Show>
  );
}

export function HomeStageNotices(props: {stageWidth: number; notices?: readonly TranscriptNotice[]; toast?: string}) {
  return (
    <Show when={(props.notices?.length ?? 0) > 0 || Boolean(props.toast)}>
      <Box width={props.stageWidth} marginTop={1} flexDirection="column" flexShrink={0}>
        <Show when={(props.notices?.length ?? 0) > 0}>
          <Notices notices={props.notices!} width={props.stageWidth} />
        </Show>
        <Show when={props.toast}>{message => <NoticeLine text={message()} width={props.stageWidth} />}</Show>
      </Box>
    </Show>
  );
}

export function HomeStageEnvironmentStrip(props: HomeStageEnvironmentStripProps) {
  const theme = useTheme();
  const tr = useTranslateText();
  const ui = useUiTheme();

  return (
    <Box
      width={props.stageWidth}
      height={1}
      marginTop={1}
      justifyContent="center"
      flexDirection="row"
      flexWrap="no-wrap"
      overflow="hidden"
      flexShrink={0}
    >
      <Text
        flexShrink={1}
        wrap="truncate-end"
        bold={Boolean(props.model)}
        color={props.model ? theme.color('foreground') : ui.color('warning')}
        onMouseDown={props.onCommand ? event => props.trigger(event, '/model', props.onCommand) : undefined}
      >
        {safeText(props.model ?? tr('No model selected', 'Chưa chọn mô hình'))}
      </Text>
      <Show when={props.connected && props.accountAlias}>
        {alias => (
          <>
            <Text flexShrink={0} color={ui.color('dim')}>
              {' · '}
            </Text>
            <Text
              flexShrink={1}
              wrap="truncate-end"
              color={ui.color('dim')}
              onMouseDown={props.onCommand ? event => props.trigger(event, '/login', props.onCommand) : undefined}
            >
              {safeText(alias())}
            </Text>
          </>
        )}
      </Show>
      <Text flexShrink={0} color={ui.color('dim')}>
        {' · '}
      </Text>
      <Text
        flexShrink={0}
        color={ui.color(props.permissions.role)}
        onMouseDown={
          props.onCycleMode
            ? event => props.trigger(event, 'mode', () => props.onCycleMode?.())
            : props.onCommand
              ? event => props.trigger(event, '/permissions', props.onCommand)
              : undefined
        }
      >
        {props.permissions.label}
      </Text>
      <Text flexShrink={0} color={ui.color('dim')}>
        {' · '}
      </Text>
      <Text
        flexShrink={0}
        color={ui.color(props.permissions.sandbox.role)}
        onMouseDown={props.onCommand ? event => props.trigger(event, '/sandbox', props.onCommand) : undefined}
      >
        {props.permissions.sandbox.label}
      </Text>
      <Show when={props.stageWidth >= 76}>
        <Text flexShrink={0} color={ui.color('dim')}>
          {' · '}
        </Text>
        <Text
          flexShrink={0}
          color={ui.color('dim')}
          onMouseDown={
            props.onCommand
              ? event => props.trigger(event, (props.mcpTotal ?? 0) > 0 ? '/mcp' : '/skills', props.onCommand)
              : undefined
          }
        >
          {props.extensionsText}
        </Text>
      </Show>
    </Box>
  );
}

export function HomeStageQuickActions(props: HomeStageQuickActionsProps) {
  const ui = useUiTheme();

  return (
    <Show when={props.actions.length > 0}>
      <Box
        width={props.stageWidth}
        height={1}
        marginTop={1}
        justifyContent="center"
        flexDirection="row"
        flexWrap="no-wrap"
        overflow="hidden"
        flexShrink={0}
      >
        <For each={props.actions}>
          {([key, label], index) => (
            <>
              <Show when={index() > 0}>
                <Text flexShrink={0} color={ui.color('dim')}>
                  {' · '}
                </Text>
              </Show>
              <Text flexShrink={0} onMouseDown={event => props.onTriggerQuick(event, key)}>
                <Text color={ui.color('command')}>{key}</Text>
                <Show when={label}>
                  <Text color={ui.color('dim')}>{` ${label}`}</Text>
                </Show>
              </Text>
            </>
          )}
        </For>
      </Box>
    </Show>
  );
}

export function HomeStageSessionSection(props: HomeStageSessionSectionProps) {
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const ui = useUiTheme();

  return (
    <>
      <Show when={props.recent.length > 0}>
        <Box width={props.stageWidth} marginTop={1} flexDirection="column" flexShrink={0}>
          <Text width={props.stageWidth} height={1} color={ui.color('rule')}>
            {'─'.repeat(props.stageWidth)}
          </Text>
          <Box width={props.stageWidth} height={1} justifyContent="space-between" flexShrink={0}>
            <Text bold color={ui.color('dim')}>
              {tr('RECENT SESSIONS', 'PHIÊN GẦN ĐÂY')}
            </Text>
            <Text
              color={ui.color('command')}
              onMouseDown={props.onCommand ? event => props.trigger(event, '/resume', props.onCommand) : undefined}
            >
              /resume
            </Text>
          </Box>
          <For each={props.recent}>
            {session => {
              const age = () => formatRelativeAge(session.updatedAt ?? '', undefined, language());
              const detail = () =>
                fitCellWidth([age(), `${session.messageCount}${tr('m', 'tn')}`].filter(Boolean).join(' · '), 24);
              const titleWidth = () => Math.max(1, props.stageWidth - 3 - Bun.stringWidth(detail()));
              return (
                <Box
                  width={props.stageWidth}
                  height={1}
                  flexShrink={0}
                  onMouseDown={event => props.trigger(event, session.id, props.onResumeSession)}
                >
                  <Text width={2} color={ui.color('accent')}>
                    {'› '}
                  </Text>
                  <Text width={titleWidth()} color={theme.color('foreground')}>
                    {fitCellWidth(session.title || session.id, titleWidth())}
                  </Text>
                  <Text marginLeft={1} color={ui.color('dim')}>
                    {detail()}
                  </Text>
                </Box>
              );
            }}
          </For>
        </Box>
      </Show>

      <Show when={props.showStarters}>
        <Box width={props.stageWidth} marginTop={1} flexDirection="column" flexShrink={0}>
          <Text width={props.stageWidth} height={1} color={ui.color('rule')}>
            {'─'.repeat(props.stageWidth)}
          </Text>
          <Text height={1} bold color={ui.color('dim')}>
            {tr('TRY ASKING', 'GỢI Ý CÂU HỎI')}
          </Text>
          <For each={STARTER_PROMPTS[language()]}>
            {prompt => (
              <Box
                width={props.stageWidth}
                height={1}
                flexShrink={0}
                onMouseDown={event => props.trigger(event, prompt, props.onPrefill)}
              >
                <Text width={2} color={ui.color('accent')}>
                  {'› '}
                </Text>
                <Text color={theme.color('foreground')} wrap="truncate-end">
                  {fitCellWidth(prompt, Math.max(1, props.stageWidth - 2))}
                </Text>
              </Box>
            )}
          </For>
        </Box>
      </Show>
    </>
  );
}
