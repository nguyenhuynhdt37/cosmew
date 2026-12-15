/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {WorkspaceDiffBase} from '@cosmew/sdk';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {PillBar, type ActionPill} from '../../../ui/layout/action-bar';
import {DIFF_BASE_LABELS, type DiffLayer} from '../logic';
import {isPrimaryClick} from './diff-header';

export function DiffDialogSubject(props: {
  innerWidth: number;
  layer: DiffLayer;
  effectiveBase: WorkspaceDiffBase;
  layerPills: readonly ActionPill[];
  actionPills: readonly ActionPill[];
  noticeLines: readonly string[];
  inputEnabled: boolean;
  onCycleLayer: () => void;
  onChangeBase: () => void;
}) {
  const {color} = useTheme();
  return (
    <>
      <Box
        width={props.innerWidth}
        height={1}
        overflow="hidden"
        justifyContent="space-between"
        columnGap={1}
        flexShrink={0}
        minWidth={0}
      >
        <Show
          when={props.innerWidth >= 88}
          fallback={
            <Box
              flexShrink={0}
              onMouseDown={event => {
                if (!isPrimaryClick(event)) return;
                event.stopPropagation();
                if (props.inputEnabled) props.onCycleLayer();
              }}
            >
              <Text color={color('foregroundMuted')} wrap="truncate-end">
                {`layer: ${props.layer}`}
              </Text>
            </Box>
          }
        >
          <Box flexDirection="row" flexShrink={0} minWidth={0}>
            <Box
              flexShrink={0}
              onMouseDown={event => {
                if (!isPrimaryClick(event)) return;
                event.stopPropagation();
                if (props.inputEnabled) props.onCycleLayer();
              }}
            >
              <Text color={color('foregroundMuted')}>{`layer: ${props.layer} · `}</Text>
            </Box>
            <PillBar compact wrap={false} items={props.layerPills} />
          </Box>
        </Show>
        <Show when={props.innerWidth >= 64}>
          <Box flexShrink={0}>
            <PillBar wrap={false} items={props.actionPills} />
          </Box>
        </Show>
        <Box
          flexShrink={0}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            event.stopPropagation();
            if (props.inputEnabled) props.onChangeBase();
          }}
        >
          <Text color={color('foregroundMuted')} wrap="truncate-end">
            {`source: ${DIFF_BASE_LABELS[props.effectiveBase]} ▾`}
          </Text>
        </Box>
      </Box>
      {props.noticeLines.map(line => (
        <Text wrap="truncate-end" color={color('warning')}>
          {line}
        </Text>
      ))}
    </>
  );
}
