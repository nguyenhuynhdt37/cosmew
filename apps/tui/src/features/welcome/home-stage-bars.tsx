/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {Box, Text} from '../../ui/primitives/primitives';
import {KeyHint} from '../../ui/input/key-hint';
import {safeText} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {welcomePath} from './logic';

export type StageMouseTrigger = (event: MouseEvent, value: string, callback?: (val: string) => void) => void;

export interface HomeStageTopBarProps {
  width: number;
  pad: number;
  barWidth: number;
  resolvedVersion: string;
  latestUpdate: string;
  readyColor?: string;
  readiness: string;
  action: string;
  connected: boolean;
  workspace: string;
  viewLabel: string;
  onCommand?: (command: string) => void;
  trigger: StageMouseTrigger;
}

export function HomeStageTopBar(props: HomeStageTopBarProps) {
  const ui = useUiTheme();

  return (
    <Box
      width={props.width}
      height={1}
      paddingLeft={props.pad}
      paddingRight={props.pad}
      flexDirection="row"
      justifyContent="space-between"
      flexShrink={0}
      overflow="hidden"
    >
      <Box flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={1} minWidth={0}>
        <Text flexShrink={0} color={ui.color('accent')} bold>
          Cosmew
        </Text>
        <Text flexShrink={0} color={ui.color('dim')}>
          {` ${props.resolvedVersion}`}
        </Text>
        <Show when={props.latestUpdate}>
          {latest => (
            <>
              <Text flexShrink={0} color={ui.color('dim')}>
                {' · '}
              </Text>
              <Text
                flexShrink={0}
                color={ui.color('accent')}
                bold
                onMouseDown={props.onCommand ? event => props.trigger(event, '/update', props.onCommand) : undefined}
              >
                {`↑ v${latest()} (/update)`}
              </Text>
            </>
          )}
        </Show>
        <Text flexShrink={0} color={ui.color('dim')}>
          {' · '}
        </Text>
        <Text
          flexShrink={0}
          color={props.readyColor}
          onMouseDown={
            props.onCommand && props.action
              ? event => props.trigger(event, props.connected ? '/model' : '/login', props.onCommand)
              : undefined
          }
        >
          {props.readiness}
        </Text>
        <Show when={props.barWidth >= 68}>
          <Text flexShrink={0} color={ui.color('dim')}>
            {' · '}
          </Text>
          <Text flexShrink={1} wrap="truncate-end" color={ui.color('path')}>
            {`◈ ${welcomePath(props.workspace, Math.max(12, Math.floor(props.barWidth * 0.35)))}`}
          </Text>
        </Show>
      </Box>
      <Box flexDirection="row" flexWrap="no-wrap" flexShrink={0} marginLeft={2}>
        <Text
          flexShrink={0}
          color={ui.color('command')}
          onMouseDown={props.onCommand ? event => props.trigger(event, '/help', props.onCommand) : undefined}
        >
          /help
        </Text>
        <Text flexShrink={0} color={ui.color('dim')}>
          {' · '}
        </Text>
        <Text
          flexShrink={0}
          color={ui.color('command')}
          onMouseDown={props.onCommand ? event => props.trigger(event, '/config', props.onCommand) : undefined}
        >
          /config
        </Text>
        <Text flexShrink={0} color={ui.color('dim')}>
          {' · '}
        </Text>
        <Text
          flexShrink={0}
          color={ui.color('dim')}
          onMouseDown={props.onCommand ? event => props.trigger(event, '/view', props.onCommand) : undefined}
        >
          {props.viewLabel}
        </Text>
      </Box>
    </Box>
  );
}

export interface HomeStageBottomBarProps {
  width: number;
  pad: number;
  barWidth: number;
  exitKey?: string;
  textSelection?: boolean;
  selectionMessage?: string;
  modeColor?: string;
  modeLabel: string;
  model?: string;
  sandboxEnabled: boolean;
  sandboxBlockedOperations?: number;
  goalChip?: {label: string; active: boolean};
  onCommand?: (command: string) => void;
  onCycleMode?: () => void;
  onSandboxClick?: () => void;
  onGoalClick?: () => void;
  trigger: StageMouseTrigger;
}

export function HomeStageBottomBar(props: HomeStageBottomBarProps) {
  const theme = useTheme();
  const tr = useTranslateText();
  const ui = useUiTheme();

  return (
    <Box
      width={props.width}
      height={1}
      paddingLeft={props.pad}
      paddingRight={props.pad}
      flexDirection="row"
      justifyContent="space-between"
      flexShrink={0}
      overflow="hidden"
    >
      <Show
        when={!props.exitKey}
        fallback={
          <Text wrap="truncate-end">
            <KeyHint keys={props.exitKey!} label={tr('again to exit', 'lần nữa để thoát')} essential />
          </Text>
        }
      >
        <Show
          when={!props.textSelection}
          fallback={
            <Text wrap="truncate-end" color={theme.color('info')}>
              {`ℹ ${safeText(props.selectionMessage ?? '')}`}
            </Text>
          }
        >
          <Box flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={1} minWidth={0}>
            <Text
              flexShrink={0}
              color={props.modeColor}
              onMouseDown={
                props.onCycleMode
                  ? event => props.trigger(event, 'mode', () => props.onCycleMode?.())
                  : props.onCommand
                    ? event => props.trigger(event, '/permissions', props.onCommand)
                    : undefined
              }
            >
              {props.modeLabel}
            </Text>
            <Show when={props.model}>
              {activeModel => (
                <>
                  <Text flexShrink={0} color={ui.color('dim')}>
                    {' · '}
                  </Text>
                  <Text
                    flexShrink={1}
                    wrap="truncate-end"
                    color={ui.color('dim')}
                    onMouseDown={props.onCommand ? event => props.trigger(event, '/model', props.onCommand) : undefined}
                  >
                    {safeText(activeModel())}
                  </Text>
                </>
              )}
            </Show>
            <Show when={props.sandboxEnabled && (props.sandboxBlockedOperations ?? 0) > 0}>
              <Text flexShrink={0} color={ui.color('dim')}>
                {' · '}
              </Text>
              <Text
                flexShrink={0}
                color={ui.color('dim')}
                onMouseDown={
                  props.onSandboxClick
                    ? event => props.trigger(event, 'sandbox', () => props.onSandboxClick?.())
                    : undefined
                }
              >
                {`⧈ ${tr('Sandbox blocked', 'Sandbox đã chặn')} ${props.sandboxBlockedOperations}`}
              </Text>
            </Show>
            <Show when={props.goalChip}>
              {goal => (
                <>
                  <Text flexShrink={0} color={ui.color('dim')}>
                    {' · '}
                  </Text>
                  <Text
                    flexShrink={0}
                    color={goal().active ? ui.color('accent') : ui.color('dim')}
                    onMouseDown={
                      props.onGoalClick ? event => props.trigger(event, 'goal', () => props.onGoalClick?.()) : undefined
                    }
                  >
                    {safeText(goal().label)}
                  </Text>
                </>
              )}
            </Show>
          </Box>
        </Show>
      </Show>
      <Box flexDirection="row" flexWrap="no-wrap" flexShrink={0} marginLeft={2}>
        <Text
          flexShrink={0}
          color={ui.color('dim')}
          onMouseDown={props.onCommand ? event => props.trigger(event, '/help', props.onCommand) : undefined}
        >
          <KeyHint keys="?" label={tr('help', 'trợ giúp')} />
        </Text>
        <Show when={props.barWidth >= 76}>
          <Text flexShrink={0} color={ui.color('dim')}>
            {' · '}
          </Text>
          <Text
            flexShrink={0}
            color={ui.color('dim')}
            onMouseDown={props.onCommand ? event => props.trigger(event, '/resume', props.onCommand) : undefined}
          >
            <KeyHint keys="Ctrl+R" label={tr('history', 'lịch sử')} />
          </Text>
        </Show>
        <Show when={props.barWidth >= 88}>
          <Text flexShrink={0} color={ui.color('dim')}>
            {' · '}
          </Text>
          <Text
            flexShrink={0}
            color={ui.color('dim')}
            onMouseDown={props.onCommand ? event => props.trigger(event, '/view', props.onCommand) : undefined}
          >
            <KeyHint keys="Alt+V" label={tr('inline', 'trong terminal')} />
          </Text>
        </Show>
      </Box>
    </Box>
  );
}
