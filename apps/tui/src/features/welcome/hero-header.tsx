/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {COSMEW_WORDMARK, fitCellWidth} from './hero-logic';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {Box, Text} from '../../ui/primitives/primitives';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {CosmewMascot} from '../../ui/feedback/cosmew-mascot';
import {HERO_HEADER_SHORTCUTS, MASCOT_HEIGHT, WORDMARK_WIDTH, type HeroMouseTrigger} from './hero-helpers';

export interface HeroHeaderSectionProps {
  full: boolean;
  panelWidth: number;
  innerWidth: number;
  mascotWidth: number;
  headerAsideWidth: number;
  workspaceName: string;
  versionLabel: string;
  latestUpdate: string;
  readiness: string;
  readyColor?: string;
  viewLabel: string;
  action: string;
  connected: boolean;
  wordmarkColors: readonly (string | undefined)[];
  animate?: boolean;
  animationTime?: number;
  onCommand?: (command: string) => void;
  triggerAction: HeroMouseTrigger;
}

export function HeroHeaderSection(props: HeroHeaderSectionProps) {
  const theme = useTheme();
  const tr = useTranslateText();
  const ui = useUiTheme();

  const mascot = () => (
    <Box width={props.mascotWidth} height={MASCOT_HEIGHT} flexShrink={0} marginRight={2} flexDirection="column">
      <CosmewMascot width={props.panelWidth} animate={props.animate} animationTime={props.animationTime} />
    </Box>
  );

  const actionLine = () => (
    <Show when={props.action}>
      {line => (
        <Text
          height={1}
          color={ui.color('command')}
          bold
          onMouseDown={event => props.triggerAction(event, props.connected ? '/model' : '/login', props.onCommand)}
        >
          {fitCellWidth(line(), props.innerWidth - (props.full ? 0 : props.mascotWidth + 2))}
        </Text>
      )}
    </Show>
  );

  return (
    <Show
      when={props.full}
      fallback={
        <Box height={MASCOT_HEIGHT} flexShrink={0}>
          {mascot()}
          <Box flexDirection="column" justifyContent="center" flexShrink={0}>
            <Box height={1} flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={0}>
              <Text flexShrink={0} color={theme.color('foreground')} bold>
                {props.versionLabel}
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
                      onMouseDown={
                        props.onCommand ? event => props.triggerAction(event, '/update', props.onCommand) : undefined
                      }
                    >
                      {`↑ v${latest()}`}
                    </Text>
                  </>
                )}
              </Show>
            </Box>
            <Text color={props.readyColor}>{props.readiness}</Text>
            {actionLine()}
          </Box>
        </Box>
      }
    >
      <Box height={MASCOT_HEIGHT} width={props.innerWidth} justifyContent="space-between" flexShrink={0}>
        <Box height={MASCOT_HEIGHT} flexShrink={0}>
          {mascot()}
          <Box width={WORDMARK_WIDTH} flexDirection="column" flexShrink={0}>
            <For each={COSMEW_WORDMARK}>
              {(row, index) => (
                <Text height={1} color={props.wordmarkColors[index()]}>
                  {row}
                </Text>
              )}
            </For>
          </Box>
        </Box>
        <Show when={props.headerAsideWidth > 0}>
          <Box width={props.headerAsideWidth} height={MASCOT_HEIGHT} flexDirection="column" flexShrink={0}>
            <Text height={1} bold color={ui.color('accent')} wrap="truncate-end">
              {fitCellWidth(`◈ ${props.workspaceName}`, props.headerAsideWidth)}
            </Text>
            <For each={HERO_HEADER_SHORTCUTS}>
              {([key, en, vi]) => (
                <Box
                  width={props.headerAsideWidth}
                  height={1}
                  flexShrink={0}
                  onMouseDown={event => props.triggerAction(event, key, props.onCommand)}
                >
                  <Text width={9} color={ui.color('command')}>
                    {key}
                  </Text>
                  <Text width={Math.max(1, props.headerAsideWidth - 9)} color={ui.color('dim')}>
                    {fitCellWidth(tr(en, vi), Math.max(1, props.headerAsideWidth - 9))}
                  </Text>
                </Box>
              )}
            </For>
          </Box>
        </Show>
      </Box>
      <Box flexDirection="column" flexShrink={0}>
        <Box
          height={1}
          width={props.innerWidth}
          flexDirection="row"
          flexWrap="no-wrap"
          overflow="hidden"
          flexShrink={0}
        >
          <Text flexShrink={0} color={theme.color('foreground')} bold>
            {props.versionLabel}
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
                  onMouseDown={
                    props.onCommand ? event => props.triggerAction(event, '/update', props.onCommand) : undefined
                  }
                >
                  {`↑ v${latest()} (/update)`}
                </Text>
              </>
            )}
          </Show>
          <Text flexShrink={0} color={ui.color('dim')}>
            {' · '}
          </Text>
          <Text flexShrink={0} color={props.readyColor}>
            {props.readiness}
          </Text>
          <Text flexShrink={0} color={ui.color('dim')}>
            {' · '}
          </Text>
          <Text
            flexShrink={0}
            color={ui.color('dim')}
            wrap="truncate-end"
            onMouseDown={props.onCommand ? event => props.triggerAction(event, '/view', props.onCommand) : undefined}
          >
            {props.viewLabel}
          </Text>
        </Box>
        {actionLine()}
      </Box>
    </Show>
  );
}
