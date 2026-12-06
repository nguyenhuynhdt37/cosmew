/** @jsxImportSource @opentui/solid */
import {Box, KeyHint, SectionHeader, Text, safeText, useUiTheme} from '../../ui';
import {Show} from 'solid-js';
import {useStatus} from '../../contexts/client';
import {version} from '../../../../package.json';
import {spacing} from '../../ui/design';
import {CosmewMascot} from '../../ui/cosmew-mascot';
import {cosmewMascotWidth} from '../../../theme/cosmew-mascot';
import {welcomePath} from './logic';
import type {WelcomeProps} from '../../../core/features/welcome/types';
export type {WelcomeProps} from '../../../core/features/welcome/types';
export {welcomePath} from './logic';
export const useWelcome = () => useStatus();
export function Welcome(props: WelcomeProps) {
  const ui = useUiTheme();
  const width = () => props.width ?? 80;
  const mascotWidth = () => cosmewMascotWidth(width());
  const gap = () => (width() <= 40 ? spacing.inset : spacing.section);
  const textWidth = () => Math.max(1, width() - mascotWidth() - gap());
  const model = () => props.status.selection?.modelId ?? 'No model selected';
  const connected = () => props.status.activeAccount && props.status.activeAccount.status !== 'logged-out';
  const account = () =>
    safeText(
      mascotWidth() === 3
        ? model()
        : `${model()}${props.status.reasoningEffort ? ` with ${props.status.reasoningEffort} effort` : ''} · ${props.status.activeAccount?.alias ?? 'no account'}`,
    ).replace(/\n/g, ' ');
  const resolvedVersion = () => props.version ?? process.env.COSMEW_TUI_VERSION_OVERRIDE ?? version;
  return (
    <Box width={width()} marginBottom={spacing.inset}>
      <Box width={mascotWidth()} flexShrink={0} flexDirection="column" marginRight={gap()}>
        <CosmewMascot width={width()} animate={props.animate} animationTime={props.animationTime} />
      </Box>
      <Box width={textWidth()} flexDirection="column">
        <SectionHeader title={`Cosmew v${resolvedVersion()}`} />
        <Text color={ui.color('dim')} wrap="truncate-end">
          {connected() ? account() : textWidth() < 20 ? 'No account' : 'No account connected'}
        </Text>
        <Text color={ui.color('dim')} wrap="truncate-end">
          {welcomePath(props.status.workspace, textWidth())}
        </Text>
        <Show when={!connected()}>
          <KeyHint keys="/login" label={textWidth() < 28 ? 'to connect' : 'to connect an account'} />
        </Show>
        <Show when={connected() && !props.status.selection}>
          <KeyHint keys="/model" label="to choose a model" />
        </Show>
      </Box>
    </Box>
  );
}

export {WelcomeHero} from './hero';
