import type {AgentTypeView, SubagentSummaryView} from '@cosmew/contracts';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const AGENT_STUDIO_TABS = ['all', 'runs', 'types'] as const;
export type AgentStudioTab = (typeof AGENT_STUDIO_TABS)[number];

export type AgentsDialogProps = DialogProps & {
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (active: boolean) => void;
};

export type ExtendedSubagentView = SubagentSummaryView & {
  isolation?: string;
  worktree?: string | {path?: string; branch?: string};
};

export type RootOptionValue = {kind: 'run'; run: SubagentSummaryView} | {kind: 'type'; type: AgentTypeView};
export type RunActionValue = 'transcript' | 'summary' | 'stop' | 'back';
