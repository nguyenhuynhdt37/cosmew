/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {SubagentSummaryView} from '@cosmew/contracts';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {formatElapsed} from '../logic';
import {buildRunActionDetailLines, buildRunActionOptions} from '../presentation';
import type {RunActionValue} from '../types';

export interface AgentRunActionsViewProps {
  run: SubagentSummaryView;
  now: number;
  childrenCount: number;
  siblingIndex: number;
  message: string;
  width: number;
  embedded?: boolean;
  onSwitchSibling: (delta: number) => void;
  onOpenTranscript: () => void;
  onOpenSummary: () => void;
  onStop: (run: SubagentSummaryView) => void;
  onBack: () => void;
}

export function AgentRunActionsView(props: AgentRunActionsViewProps) {
  const elapsed = () =>
    formatElapsed(props.run.createdAt, props.run.finishedAt, props.run.status === 'running' ? props.now : undefined);

  const actionOptions = createMemo<OpenDialogSelectOption<RunActionValue>[]>(() => buildRunActionOptions(props.run));

  const actionKeybinds = createMemo<readonly OpenDialogSelectKeybind<RunActionValue>[]>(() => {
    const list: OpenDialogSelectKeybind<RunActionValue>[] = [];
    if (props.childrenCount > 1 && props.siblingIndex >= 0) {
      list.push({
        id: 'sibling-next',
        chord: 'ctrl+]',
        title: `sibling (${props.siblingIndex + 1}/${props.childrenCount})`,
        keybindLabel: '←/→',
        placement: 'secondary',
        onTrigger: () => props.onSwitchSibling(1),
      });
    }
    if (props.run.status === 'running') {
      list.push({
        id: 'stop-now',
        chord: 'ctrl+x',
        title: 'stop',
        keybindLabel: 'ctrl+x',
        tone: 'error',
        placement: 'secondary',
        onTrigger: () => props.onStop(props.run),
      });
    }
    return list;
  });

  const actionNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (props.message) return {text: props.message, tone: 'info'};
    if (props.run.errorCode) return {text: `Error: ${props.run.errorCode}`, tone: 'error'};
    return undefined;
  });

  const actionDetailLines = (): readonly string[] => buildRunActionDetailLines(props.run, elapsed());

  const subtitle = () => {
    const pos =
      props.childrenCount > 1 && props.siblingIndex >= 0 ? ` · ${props.siblingIndex + 1}/${props.childrenCount}` : '';
    return `${props.run.description}${pos}`;
  };

  return (
    <OpenDialogSelect
      title={`Agent · ${props.run.id}`}
      subtitle={subtitle()}
      filterable={false}
      options={actionOptions()}
      notice={actionNotice()}
      detailLines={actionDetailLines}
      selectLabel="select"
      closeLabel="esc back"
      keybinds={actionKeybinds()}
      onSelect={opt => {
        if (opt.value === 'back') props.onBack();
        else if (opt.value === 'transcript') props.onOpenTranscript();
        else if (opt.value === 'summary') props.onOpenSummary();
        else props.onStop(props.run);
      }}
      onClose={props.onBack}
      width={props.width}
      embedded={props.embedded}
    />
  );
}
