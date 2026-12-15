import type {SubagentTranscriptStep, SubagentType} from '../core/primitives';
import type {Usage} from '../telemetry/usage';

/**
 * Public lifecycle and progress events for a subagent run (contract 1.32).
 * Emitted in order: `subagent.started` -> zero or more `subagent.progress` -> `subagent.finished`.
 */
export type SubagentEvent =
  | {
      type: 'subagent.started';
      callId: string;
      agentId: string;
      agentType: SubagentType;
      description: string;
      modelId: string;
      reasoningEffort?: string;
      forkContext?: boolean;
      background?: boolean;
    }
  | {
      type: 'subagent.progress';
      callId: string;
      agentId: string;
      agentType: SubagentType;
      description: string;
      /** Currently running tool of the subagent (e.g. `read src/index.ts`), when active. */
      currentTool?: string;
      /** Total tool calls dispatched by the subagent so far. */
      toolCount: number;
      /** Cumulative token usage of this subagent so far. */
      usage: Usage | null;
      /** Redacted, bounded transcript steps for UI disclosure. */
      steps?: SubagentTranscriptStep[];
      background?: boolean;
    }
  | {
      type: 'subagent.finished';
      callId: string;
      agentId: string;
      agentType: SubagentType;
      description: string;
      status: 'completed' | 'failed' | 'cancelled';
      toolCount: number;
      usage: Usage | null;
      durationMs: number;
      summary?: string;
      errorCode?: string;
      steps?: SubagentTranscriptStep[];
      background?: boolean;
    };
