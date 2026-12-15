/** @jsxImportSource @opentui/solid */
import {Box, Text} from '../../ui/primitives/primitives';
import {KeyHint} from '../../ui/input/key-hint';
import {SectionHeader} from '../../ui/layout/section-header';
import {safeText} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {For, Show} from 'solid-js';
import {useStatus} from '../../contexts/client';
import {useTranslateText} from '../../contexts/ui-language';
import {version} from '../../../package.json';
import {spacing} from '../../ui/tokens/design';
import {CosmewMascot} from '../../ui/feedback/cosmew-mascot';
import {cosmewMascotWidth} from '../../theme/cosmew-mascot';
import {activateHeroAction, welcomePath} from './logic';
import type {WelcomeProps} from './types';
export type {WelcomeProps} from './types';
export {welcomePath} from './logic';
export const useWelcome = () => useStatus();
export function Welcome(props: WelcomeProps) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const width = () => props.width ?? 80;
  const mascotWidth = () => cosmewMascotWidth(width());
  const gap = () => (width() <= 40 ? spacing.inset : spacing.section);
  const textWidth = () => Math.max(1, width() - mascotWidth() - gap());
  const model = () => props.status.selection?.modelId ?? tr('No model selected', 'Chưa chọn mô hình');
  const connected = () => props.status.activeAccount && props.status.activeAccount.status !== 'logged-out';
  const account = () =>
    safeText(
      mascotWidth() === 3
        ? model()
        : `${model()}${props.status.reasoningEffort ? tr(` with ${props.status.reasoningEffort} effort`, ` · mức suy luận ${props.status.reasoningEffort}`) : ''} · ${props.status.activeAccount?.alias ?? tr('no account', 'chưa có tài khoản')}`,
    ).replace(/\n/g, ' ');
  const quickCommands = () => {
    const room = textWidth();
    if (room >= 31) return ['/model', '/resume', '/view', '/help'] as const;
    if (room >= 23) return ['/model', '/resume', '/help'] as const;
    if (room >= 15) return ['/resume', '/help'] as const;
    return ['/help'] as const;
  };
  const resolvedVersion = () => props.version ?? process.env.COSMEW_TUI_VERSION_OVERRIDE ?? version;
  const latestUpdate = () =>
    safeText(props.updateAvailable?.latestVersion ?? '')
      .replace(/^v/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  return (
    <Box width={width()} marginBottom={spacing.inset}>
      <Box width={mascotWidth()} flexShrink={0} flexDirection="column" marginRight={gap()}>
        <CosmewMascot width={width()} animate={props.animate} animationTime={props.animationTime} />
      </Box>
      <Box width={textWidth()} flexDirection="column">
        <SectionHeader
          title={`Cosmew v${resolvedVersion()}`}
          extra={
            latestUpdate() ? (
              <Text
                color={ui.color('accent')}
                bold
                wrap="truncate-end"
                onMouseDown={
                  props.onCommand ? event => activateHeroAction(event, '/update', props.onCommand) : undefined
                }
              >
                {`↑ v${latestUpdate()}`}
              </Text>
            ) : undefined
          }
        />
        <Text color={ui.color('dim')} wrap="truncate-end">
          {connected()
            ? account()
            : textWidth() < 20
              ? tr('No account', 'Chưa kết nối')
              : tr('No account connected', 'Chưa kết nối tài khoản')}
        </Text>
        <Text color={ui.color('dim')} wrap="truncate-end">
          {welcomePath(props.status.workspace, textWidth())}
        </Text>
        <Show when={!connected()}>
          <Box onMouseDown={event => activateHeroAction(event, '/login', props.onCommand)}>
            <KeyHint
              keys="/login"
              label={
                textWidth() < 28 ? tr('to connect', 'để kết nối') : tr('to connect an account', 'để kết nối tài khoản')
              }
            />
          </Box>
        </Show>
        <Show when={connected() && !props.status.selection}>
          <Box onMouseDown={event => activateHeroAction(event, '/model', props.onCommand)}>
            <KeyHint keys="/model" label={tr('to choose a model', 'để chọn mô hình')} />
          </Box>
        </Show>
        <Show when={connected() && props.status.selection}>
          <Box height={1} width={textWidth()} flexDirection="row" overflow="hidden" flexShrink={0}>
            <For each={quickCommands()}>
              {(cmd, index) => (
                <>
                  <Show when={index() > 0}>
                    <Text flexShrink={0} color={ui.color('dim')}>
                      {' · '}
                    </Text>
                  </Show>
                  <Text
                    flexShrink={0}
                    color={ui.color('command')}
                    onMouseDown={event => activateHeroAction(event, cmd, props.onCommand)}
                  >
                    {cmd}
                  </Text>
                </>
              )}
            </For>
          </Box>
        </Show>
      </Box>
    </Box>
  );
}
