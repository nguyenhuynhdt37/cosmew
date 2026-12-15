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

  /** Agent types offered to the model/UI: built-ins first, then custom definitions in precedence order. */
  agentTypes(): AgentTypesReport {
    return buildAgentTypesReport(this.state);
  }

  /** Model-facing catalog of custom agents; delivered as untrusted project context, never instructions. */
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

  /** `agent_message` (Codex send_input): steer a running child, or start a new turn on a finished one. */
  message(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    return executeMessageSubagent(this.state, rawInput, signal);
  }

  /** `agent_wait` (Codex wait): return as soon as any listed child is final; timeout is clamped 10 s .. 1 h. */
  wait(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    return executeWaitSubagents(this.state, rawInput, signal);
  }

  /** `agent_close` (Codex close_agent): stop the child, release its slot and forget it; returns the previous status. */
  close(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    return executeCloseSubagent(this.state, rawInput, signal);
  }

  /** User-initiated stop (`/agents`): abort a running child; it stays resumable and the parent is told. */
  stopSubagent(agentId: string): boolean {
    return stopSubagent(this.state, agentId);
  }

  /** Session close: abort every running child (including background ones) and wait for their loops. */
  shutdown(): Promise<void> {
    return shutdownSubagents(this.state);
  }

  /** Reconstruct a subagent's durable summary and transcript from the conversation store. */
  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    return inspectSubagent(this.state, agentId);
  }

  listSubagents(parentConversationId: string): SubagentSummaryView[] {
    return listSubagents(this.state, parentConversationId);
  }
}
