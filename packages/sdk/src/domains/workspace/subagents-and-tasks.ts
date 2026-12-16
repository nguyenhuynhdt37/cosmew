import {
  CosmewError,
  agentMessageInputSchema,
  type AgentTypesReport,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type BackgroundTaskStopOptions,
  type SubagentEvent,
  type SubagentNotice,
  type SubagentSummaryView,
  type ToolResult,
} from '@cosmew/contracts';
import type {WorkspaceResourcesHost} from './types';

/** Quản lý kiểm tra/nhắn tin subagent và giám sát/điều khiển tác vụ nền. */
export class SubagentsAndTasksManager {
  private readonly backgroundTaskListeners = new Set<(event: BackgroundTaskEvent) => void>();
  private readonly subagentMessages = new Map<AbortController, string>();
  private readonly subagentNoticeListeners = new Set<(notice: SubagentNotice) => void>();

  constructor(private readonly host: WorkspaceResourcesHost) {}

  subagents(sessionId = this.host.currentSessionId()): SubagentSummaryView[] {
    if (!sessionId) return [];
    return structuredClone(this.host.ports.subagents?.(sessionId) ?? []);
  }

  backgroundTasks(sessionId = this.host.currentSessionId()): BackgroundTask[] {
    if (!sessionId || !this.host.toolsEnabled()) return [];
    const shell = this.host.ports.backgroundTasks?.(sessionId) ?? [];
    const agents: BackgroundTask[] = this.subagents(sessionId)
      .filter(agent => agent.background)
      .map(agent => ({
        id: agent.id,
        kind: 'agent',
        description: agent.description,
        status:
          agent.status === 'completed'
            ? 'done'
            : agent.status === 'failed'
              ? 'failed'
              : ['cancelled', 'closed', 'interrupted'].includes(agent.status)
                ? 'stopped'
                : 'running',
        startedAt: agent.createdAt,
        outputTail: (agent.summary || agent.steps.map(step => step.text ?? step.output ?? '').join('\n')).slice(-8192),
      }));
    return structuredClone(
      [...shell, ...agents].map(task => ({
        ...task,
        description: this.host.ports.sanitizeText(task.description),
        outputTail: this.host.ports.sanitizeText(task.outputTail),
      })),
    );
  }

  async stopBackgroundTask(id: string, options?: BackgroundTaskStopOptions): Promise<boolean> {
    const sessionId = this.host.currentSessionId();
    const task = this.backgroundTasks(sessionId).find(task => task.id === id);
    if (!sessionId || !task || task.status !== 'running') return false;
    return task.kind === 'agent'
      ? this.stopSubagent(id)
      : (this.host.ports.stopBackgroundTask?.(id, sessionId, options) ?? false);
  }

  backgroundCurrentTask(): BackgroundTask | undefined {
    const sessionId = this.host.currentSessionId();
    if (!sessionId || !this.host.toolsEnabled()) return undefined;
    const task = this.host.ports.backgroundCurrentTask?.(sessionId);
    return task
      ? structuredClone({
          ...task,
          description: this.host.ports.sanitizeText(task.description),
          outputTail: this.host.ports.sanitizeText(task.outputTail),
        })
      : undefined;
  }

  handleSubagentEvent(parentSessionId: string, event: SubagentEvent): void {
    // Thông tin quy thuộc agent cha bất biến lấy từ metadata đã lưu của tác vụ con, không phải session UI hiện tại.
    this.host.notify(event.type, `${event.agentType}: ${event.description}`);
    if (!event.background) return;
    const task = this.backgroundTasks(parentSessionId).find(task => task.id === event.agentId);
    if (!task) return;
    this.handleBackgroundTaskEvent({
      type:
        event.type === 'subagent.started'
          ? 'task.started'
          : event.type === 'subagent.finished'
            ? 'task.finished'
            : 'task.updated',
      task,
      parentSessionId,
    });
  }

  onBackgroundTaskEvent(listener: (event: BackgroundTaskEvent) => void): () => void {
    this.backgroundTaskListeners.add(listener);
    return () => this.backgroundTaskListeners.delete(listener);
  }

  handleBackgroundTaskEvent(event: BackgroundTaskEvent): void {
    const clean = {
      ...event,
      task: {
        ...event.task,
        description: this.host.ports.sanitizeText(event.task.description),
        outputTail: this.host.ports.sanitizeText(event.task.outputTail),
      },
    };
    const detail =
      clean.type === 'task.finished' && clean.task.kind === 'shell'
        ? `Background command "${clean.task.description}" ${clean.task.status === 'done' ? 'completed' : clean.task.status}${clean.task.exitCode === undefined ? '' : ` (exit code ${clean.task.exitCode})`}`
        : clean.task.description;
    this.host.notify(clean.type, detail);
    for (const listener of [...this.backgroundTaskListeners]) {
      try {
        listener(structuredClone(clean));
      } catch {
        /* bên quan sát không thể làm gián đoạn thực thi */
      }
    }
  }

  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    const found = this.host.ports.inspectSubagent?.(agentId);
    return found ? structuredClone(found) : undefined;
  }

  agentTypes(): AgentTypesReport {
    if (!this.host.toolsEnabled() || !this.host.ports.agentTypes) return {types: [], errors: [], warnings: []};
    return structuredClone(this.host.ports.agentTypes());
  }

  stopSubagent(agentId: string): boolean {
    if (!this.host.toolsEnabled() || !this.host.ports.stopSubagent) throw new CosmewError('UNSUPPORTED');
    return this.host.ports.stopSubagent(agentId);
  }

  abortSubagentMessages(): void {
    for (const controller of this.subagentMessages.keys()) controller.abort();
  }

  abortStaleSubagentMessages(): void {
    const currentId = this.host.currentSessionId();
    const enabled = this.host.toolsEnabled();
    for (const [controller, sessionId] of this.subagentMessages) {
      if (currentId !== sessionId || !enabled) controller.abort();
    }
  }

  async sendSubagentMessage(agentId: string, message: string, signal?: AbortSignal): Promise<ToolResult> {
    const sessionId = this.host.currentSessionId();
    if (!this.host.toolsEnabled() || !this.host.ports.sendSubagentMessage) throw new CosmewError('UNSUPPORTED');
    const input = agentMessageInputSchema.safeParse({id: agentId, message});
    if (!input.success || !message.trim()) throw new CosmewError('INVALID_INPUT');
    if (
      !sessionId ||
      !this.subagents(sessionId).some(child => child.id === agentId && child.parentConversationId === sessionId)
    )
      throw new CosmewError('NOT_FOUND');
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, {once: true});
    this.subagentMessages.set(controller, sessionId);
    try {
      return await this.host.ports.sendSubagentMessage(sessionId, agentId, message, controller.signal);
    } finally {
      signal?.removeEventListener('abort', abort);
      this.subagentMessages.delete(controller);
      this.host.notifyStateChange();
    }
  }

  onSubagentNotice(listener: (notice: SubagentNotice) => void): () => void {
    this.subagentNoticeListeners.add(listener);
    return () => this.subagentNoticeListeners.delete(listener);
  }

  handleSubagentNotice(notice: SubagentNotice): void {
    const clean: SubagentNotice = {
      ...notice,
      agentType: this.host.ports.sanitizeText(notice.agentType),
      description: this.host.ports.sanitizeText(notice.description),
    };
    this.host.notify('subagent.finished', `${clean.agentType}: ${clean.description}`);
    const agentTask = this.backgroundTasks(clean.parentSessionId).find(task => task.id === clean.agentId);
    if (agentTask)
      this.handleBackgroundTaskEvent({
        type: 'task.finished',
        task: agentTask,
        parentSessionId: clean.parentSessionId,
        ...(clean.delivery === 'steered' || clean.delivery === 'queued' ? {delivery: clean.delivery} : {}),
      });
    for (const listener of [...this.subagentNoticeListeners]) {
      try {
        listener(clean);
      } catch {
        /* bên quan sát không thể làm hỏng agent */
      }
    }
  }
}
