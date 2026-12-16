import type {SubagentTranscriptStep, SubagentType} from '../core/primitives';
import type {Usage} from '../telemetry/usage';

/**
 * Sự kiện vòng đời và tiến độ công khai cho một lượt chạy subagent (contract 1.32).
 * Phát theo thứ tự: `subagent.started` -> không hoặc nhiều `subagent.progress` -> `subagent.finished`.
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
      /** Tool hiện đang chạy của subagent (vd `read src/index.ts`), khi đang hoạt động. */
      currentTool?: string;
      /** Tổng số tool call mà subagent đã điều phối tính tới hiện tại. */
      toolCount: number;
      /** Tổng lượng token đã tiêu thụ cộng dồn của subagent này tính tới hiện tại. */
      usage: Usage | null;
      /** Các bước bản ghi đã redact và giới hạn để hiển thị trên UI. */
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
