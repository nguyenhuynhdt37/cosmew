/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {AgentTypeView, SubagentSummaryView} from '@cosmew/contracts';
import {OpenDialogErrorDetails, type OpenDialogErrorAction} from '../../../ui/dialog/open-dialog-error';
import {formatElapsed} from '../logic';
import {buildAgentTypeDetailLines, buildRunDetailLines, sourceDisplayLabel} from '../presentation';

export interface AgentTranscriptUnavailableViewProps {
  toolsEnabled: boolean;
  width: number;
  embedded?: boolean;
  onBack: () => void;
}

export function AgentTranscriptUnavailableView(props: AgentTranscriptUnavailableViewProps) {
  return (
    <OpenDialogErrorDetails
      title="Agent transcript"
      summary={
        !props.toolsEnabled
          ? 'Transcript unavailable: tools are disabled for the current model.'
          : 'Transcript unavailable: this child agent run is no longer available.'
      }
      summaryTone="warning"
      lines={['Return to agent details or refresh the agents list.']}
      actions={[
        {
          id: 'back',
          title: 'back to agent details',
          keybind: 'enter',
          onTrigger: props.onBack,
        },
      ]}
      width={props.width}
      embedded={props.embedded}
      onClose={props.onBack}
    />
  );
}

export interface AgentTypeDetailViewProps {
  type: AgentTypeView;
  errors: readonly {code: string; path?: string}[];
  warnings: readonly {code: string; path?: string}[];
  width: number;
  embedded?: boolean;
  onClose: () => void;
}

export function AgentTypeDetailView(props: AgentTypeDetailViewProps) {
  return (
    <OpenDialogErrorDetails
      title={`Agent type · ${props.type.name}`}
      subtitle={`${sourceDisplayLabel(props.type.source)}${props.type.model ? ` · ${props.type.model}` : ''}`}
      lines={buildAgentTypeDetailLines(props.type, props.errors, props.warnings)}
      actions={[
        {
          id: 'back',
          title: 'back to agents',
          keybind: 'enter',
          onTrigger: props.onClose,
        },
      ]}
      width={props.width}
      embedded={props.embedded}
      onClose={props.onClose}
    />
  );
}

export interface AgentRunSummaryViewProps {
  run: SubagentSummaryView;
  now: number;
  width: number;
  embedded?: boolean;
  onOpenTranscript: () => void;
  onStop: (run: SubagentSummaryView) => void;
  onClose: () => void;
}

export function AgentRunSummaryView(props: AgentRunSummaryViewProps) {
  const elapsed = () =>
    formatElapsed(props.run.createdAt, props.run.finishedAt, props.run.status === 'running' ? props.now : undefined);

  const actions = createMemo<OpenDialogErrorAction[]>(() => {
    const list: OpenDialogErrorAction[] = [
      {
        id: 'transcript',
        title: 'transcript',
        keybind: 'ctrl+t',
        chord: 'ctrl+t',
        tone: 'accent',
        onTrigger: props.onOpenTranscript,
      },
    ];
    if (props.run.status === 'running') {
      list.push({
        id: 'stop',
        title: 'stop',
        keybind: 'ctrl+x',
        chord: 'ctrl+x',
        tone: 'error',
        onTrigger: () => props.onStop(props.run),
      });
    }
    return list;
  });

  return (
    <OpenDialogErrorDetails
      title={`Run details · ${props.run.id}`}
      subtitle={`${props.run.agentType} · ${props.run.description}`}
      lines={buildRunDetailLines(props.run, elapsed())}
      actions={actions()}
      width={props.width}
      embedded={props.embedded}
      onClose={props.onClose}
    />
  );
}
