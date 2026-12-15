/** @jsxImportSource @opentui/solid */
import {Box, Text} from '../../ui/primitives/primitives';
import {safeText} from '../../ui/primitives/text-line';
import {useStatus} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {cosmewMascotWidth} from '../../theme/cosmew-mascot';
import {CosmewMascot} from '../../ui/feedback/cosmew-mascot';
import {spacing} from '../../ui/tokens/design';
import type {HeaderProps} from './types';
export type {HeaderProps} from './types';
export const useHeader = () => useStatus();
export function Header(props: HeaderProps) {
  const theme = useTheme();
  const phase = () =>
    safeText(props.stateLabel ?? (props.reactiveEffectsEnabled !== false ? props.status.phase : 'ready')).replace(
      /\n/g,
      ' ',
    );
  const mascotWidth = () => cosmewMascotWidth(props.width ?? 80);
  const compact = () => mascotWidth() === 3;
  const model = () => props.status.selection?.modelId ?? 'No model selected';
  const title = () => `✻ COSMEW${props.version ? ` ${props.version}` : ''}`;
  const context = () => safeText(compact() ? model() : `${props.status.workspace} · ${model()}`).replace(/\n/g, ' ');
  return (
    <Box
      width={props.width}
      flexDirection="row"
      columnGap={(props.width ?? 80) <= 40 ? spacing.inset : spacing.section}
      minWidth={0}
    >
      <Box width={mascotWidth()} flexShrink={0}>
        <CosmewMascot width={props.width} animate={props.reactiveEffectsEnabled} />
      </Box>
      <Box flexDirection="column" flexGrow={1} minWidth={0}>
        <Text wrap="truncate-end" color={theme.color('foregroundMuted')}>
          <Text bold color={theme.color('accent')}>
            {title()}
          </Text>
          {compact() ? null : ` · ${phase()}`}
          {!compact() && props.preview ? <Text color={theme.color('info')}> · preview</Text> : null}
        </Text>
        {compact() ? (
          <Text wrap="truncate-end" color={theme.color('foregroundMuted')}>
            {phase()}
            {props.preview ? <Text color={theme.color('info')}> · preview</Text> : null}
          </Text>
        ) : null}
        <Text wrap="truncate-end" color={theme.color('foregroundMuted')}>
          {context()}
        </Text>
      </Box>
    </Box>
  );
}
