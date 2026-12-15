/** @jsxImportSource @opentui/solid */
import {useTheme} from '../../contexts/theme';
import type {JSX} from '@opentui/solid';
import {statusRoles, textRoles, type SectionHeaderSpec} from '../tokens/design';
import {Box, Text} from '../primitives/primitives';
import {safeText} from '../primitives/text-line';

export function SectionHeader(props: SectionHeaderSpec & {accent?: string; extra?: JSX.Element}) {
  const {color} = useTheme();
  return (
    <Box flexDirection="column" minWidth={0} flexShrink={0}>
      <Box minWidth={0} justifyContent="space-between">
        <Text wrap="truncate-end" bold={textRoles.title.bold} color={props.accent ?? color(textRoles.title.token)}>
          {safeText(props.title)}
        </Text>
        {props.extra}
      </Box>
      {props.subtitle ? (
        <Text wrap="truncate-end" bold={textRoles.subtitle.bold} color={color(textRoles.subtitle.token)}>
          {safeText(props.subtitle)}
        </Text>
      ) : null}
      {props.status ? (
        <Text bold color={color(statusRoles[props.status.role])}>
          {safeText(props.status.label)}
        </Text>
      ) : null}
    </Box>
  );
}
