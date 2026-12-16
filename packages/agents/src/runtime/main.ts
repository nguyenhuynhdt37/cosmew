import type {
  AgentTypesReport,
  HostAgentsConfig,
  SubagentEvent,
  SubagentExecutionPort,
  SubagentSummaryView,
  SubagentToolOutcome,
} from '@cosmew/contracts';
import {buildAgentToolDescription} from '../profiles/policy';
import {buildAgentTypesReport, buildCatalogInstructions, isSubagentsAvailable} from './child-setup';
import {executeCloseSubagent, executeWaitSubagents, shutdownSubagents, stopSubagent} from './control-subagent';
import {inspectSubagent, listSubagents} from './inspection';
import {executeMessageSubagent} from './message-subagent';
import {executeRunSubagent} from './run-subagent';
import type {SubagentScheduler} from './scheduler';
import {SubagentRuntimeState, type SubagentManagerDeps} from './state';

export class SubagentManager implements SubagentExecutionPort {
  readonly scheduler: SubagentScheduler;
  private readonly deps: SubagentManagerDeps;
  private readonly state: SubagentRuntimeState;

  constructor(deps: SubagentManagerDeps) {
    this.deps = deps;
    this.state = new SubagentRuntimeState(deps);
    this.scheduler = this.state.scheduler;
  }

  config(): HostAgentsConfig {
    return this.state.config();
  }

  available(): boolean {
    return isSubagentsAvailable(this.state);
  }

  description(): string {
    return buildAgentToolDescription(this.state.config().roles);
  }

  hasChildren(): boolean {
    try {
      const parentId = this.deps.getParentState().sessionId;
      return (this.deps.store.listSubagentSessions?.(parentId) ?? []).length > 0;
    } catch {
      return false;
    }
  }

  /** Các loại agent cung cấp cho model/UI: tích hợp trước, rồi định nghĩa tuỳ chỉnh theo thứ tự ưu tiên. */
  agentTypes(): AgentTypesReport {
    return buildAgentTypesReport(this.state);
  }

  /** Danh mục agent tuỳ chỉnh cho model; truyền dạng ngữ cảnh dự án không tin cậy, không bao giờ là chỉ dẫn. */
  catalogInstructions(): string {
    return buildCatalogInstructions(this.state);
  }

  run(
    callId: string,
    rawInput: unknown,
    signal?: AbortSignal,
    onEvent?: (event: SubagentEvent) => void,
  ): Promise<SubagentToolOutcome> {
    return executeRunSubagent(this.state, callId, rawInput, signal, onEvent);
  }

  /** `agent_message` (Codex send_input): điều hướng con đang chạy, hoặc mở turn mới trên con đã kết thúc. */
  message(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    return executeMessageSubagent(this.state, rawInput, signal);
  }

  /** `agent_wait` (Codex wait): trả về ngay khi bất kỳ con nào trong danh sách kết thúc; timeout kẹp 10 s .. 1 h. */
  wait(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    return executeWaitSubagents(this.state, rawInput, signal);
  }

  /** `agent_close` (Codex close_agent): dừng con, giải phóng slot và quên nó; trả về trạng thái trước đó. */
  close(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    return executeCloseSubagent(this.state, rawInput, signal);
  }

  /** Dừng do người dùng yêu cầu (`/agents`): ngắt con đang chạy; nó vẫn tiếp tục được và cha được báo tin. */
  stopSubagent(agentId: string): boolean {
    return stopSubagent(this.state, agentId);
  }

  /** Đóng phiên: ngắt mọi con đang chạy (kể cả con chạy nền) và chờ vòng lặp của chúng kết thúc. */
  shutdown(): Promise<void> {
    return shutdownSubagents(this.state);
  }

  /** Dựng lại bản tóm tắt bền vững và transcript của subagent từ kho hội thoại. */
  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    return inspectSubagent(this.state, agentId);
  }

  listSubagents(parentConversationId: string): SubagentSummaryView[] {
    return listSubagents(this.state, parentConversationId);
  }
}
