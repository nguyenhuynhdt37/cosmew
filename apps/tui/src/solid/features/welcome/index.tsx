/** @jsxImportSource @opentui/solid */
import {Box, Text, safeText, useUiTheme} from '../../ui';
import {useStatus} from '../../contexts/client';
import {version} from '../../../../package.json';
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
  const textWidth = () => Math.max(1, width() - mascotWidth() - 2);
  const model = () => props.status.selection?.modelId ?? 'No model selected';
  const account = () =>
    safeText(
      mascotWidth() === 3
        ? model()
        : `${model()}${props.status.reasoningEffort ? ` with ${props.status.reasoningEffort} effort` : ''} · ${props.status.activeAccount?.alias ?? 'no account'}`,
    ).replace(/\n/g, ' ');
  return (
    <Box width={width()} marginBottom={1}>
      <Box width={mascotWidth()} flexShrink={0} flexDirection="column" marginRight={2}>
        <CosmewMascot width={width()} animate={props.animate} animationTime={props.animationTime} />
      </Box>
      <Box width={textWidth()} flexDirection="column">
        <Text bold wrap="truncate-end">{`Cosmew v${version}`}</Text>
        <Text color={ui.color('dim')} wrap="truncate-end">
          {account()}
        </Text>
        <Text color={ui.color('dim')} wrap="truncate-end">
          {welcomePath(props.status.workspace, textWidth())}
        </Text>
      </Box>
    </Box>
  );
}
