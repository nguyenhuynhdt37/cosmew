import type {SubagentSummaryView} from '@cosmew/contracts';
import type {AgentPresentation} from '../conversation-logic';
import type {VisibleTask} from '../tasks';

export interface AgentConversationProps {
  task: VisibleTask;
  fallbackChild?: SubagentSummaryView;
  width: number;
  onBack(): void;
  onStop(): void;
  message?: string;
  backLabel?: string;
  onSwitch?(delta: number): void;
  agentPosition?: string;
  presentation?: AgentPresentation;
  onPresentation?(value: AgentPresentation): void;
}
