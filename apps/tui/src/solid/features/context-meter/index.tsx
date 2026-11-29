/** @jsxImportSource @opentui/solid */
import {createMemo, type Accessor} from 'solid-js';
import {TextLine} from '../../ui';
import {useClientState} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {CONTEXT_COMPACTION_FRACTION} from '@cosmew/contracts';
import {contextPercent} from './logic';
import type {ContextMeterProps} from '../../../core/features/context-meter/types';
export type {ContextMeterProps} from '../../../core/features/context-meter/types';
export {contextPercent} from './logic';
export function useContextMeter(draft: string | Accessor<string> = '') {
  const state = useClientState();
  return createMemo(() => {
    state.revision();
    return state.client.context(typeof draft === 'function' ? draft() : draft);
  });
}
export function ContextMeter(props: ContextMeterProps) {
  const theme = useTheme();
  const percent = () => contextPercent(props.context.estimatedPercent);
  const filled = () => Math.round((percent() ?? 0) / 10);
  const threshold = CONTEXT_COMPACTION_FRACTION * 100;
  return (
    <TextLine
      width={props.width}
      color={theme.color(
        percent() != null && percent()! >= 90
          ? 'error'
          : percent() != null && percent()! >= 75
            ? 'warning'
            : 'foregroundMuted',
      )}
    >
      {`Context ~${props.context.estimateTokens} / ${props.context.limitTokens ?? 'not reported'} tokens · ${percent() == null ? 'local estimate; window unknown' : `[${'='.repeat(filled())}${'-'.repeat(10 - filled())}] ~${percent()}%`}${percent() != null && percent()! >= threshold ? (props.context.autoCompact === false ? ' · /compact available' : ` · Near automatic compaction (${threshold}%); /compact`) : ''}`}
    </TextLine>
  );
}
