/** @jsxImportSource @opentui/solid */
import type {MouseEvent} from '@opentui/core';
import type {WorkspaceDiffFile} from '@cosmew/sdk';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {DIFF_FILE_STATUS_LABELS, diffFileStatusStyles} from '../logic';

export function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

export function DiffFileHeader(props: {
  file: WorkspaceDiffFile;
  selectedIndex: number;
  totalFiles: number;
  onToggle?: (event: MouseEvent) => void;
}) {
  const {color} = useTheme();
  return (
    <Box flexShrink={0} minWidth={0} onMouseDown={props.onToggle}>
      <Text wrap="truncate-end">
        <Text bold>{`${props.selectedIndex + 1}/${props.totalFiles} ${props.file.path}`}</Text>
        {props.file.oldPath ? <Text color={color('foregroundMuted')}>{` ← ${props.file.oldPath}`}</Text> : null}
        <Text color={color(diffFileStatusStyles[props.file.status].token)}>
          {` · ${DIFF_FILE_STATUS_LABELS[props.file.status]}`}
        </Text>
        {props.file.layer ? <Text color={color('foregroundMuted')}>{` · ${props.file.layer}`}</Text> : null}
        {props.file.binary ? <Text color={color('foregroundMuted')}> · binary</Text> : null}
        {props.file.truncated ? <Text color={color('foregroundMuted')}> · bounded</Text> : null}
      </Text>
    </Box>
  );
}
