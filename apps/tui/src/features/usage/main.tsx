/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useClient} from '../../contexts/client';
import {SettingsDialog} from '../settings/main';
import {contextBlock} from './logic';
import type {UsageProps} from './types';
import {ContextBlockView} from './views/context-block-view';
import {ContextDetailsView} from './views/context-details-view';

export {reportRows, compactTokens, contextDisplay, limitRows, contextBlock, contextText} from './logic';
export {useUsage} from './use-usage';
export {ContextBlockView} from './views/context-block-view';
export type {ReportKind, UsageProps, UsageState, UseUsageOptions} from './types';

export function Usage(props: UsageProps) {
  const client = useClient();
  return (
    <Show
      when={props.state.kind === 'context'}
      fallback={<SettingsDialog width={props.width} initialTab={props.state.kind === 'status' ? 'Status' : 'Usage'} />}
    >
      <Show
        when={props.state.details}
        fallback={<ContextBlockView block={contextBlock(client)} width={props.width} showHint />}
      >
        <ContextDetailsView
          rows={props.state.rows}
          offset={props.state.offset}
          width={props.width}
          visibleRows={props.visibleRows}
        />
      </Show>
    </Show>
  );
}
