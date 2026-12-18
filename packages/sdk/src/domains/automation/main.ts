import {
  CosmewError,
  type BatchRunRequest,
  type BatchRunResult,
  type BatchTaskItemView,
  type ErrorCode,
  type GoalEvent,
  type GoalHostCheck,
  type GoalStartSpec,
  type GoalView,
  type McpPromptResolution,
  type McpPromptView,
  type ScheduledJobEvent,
  type ScheduledJobSpec,
  type ScheduledJobView,
  type ToolResult,
  type Usage,
} from '@cosmew/contracts';
import type {GoalTurnExecutionResult} from '../types/client-types';
import type {AskSideQuestionOptions} from '../types/ports';
import {
  askSideQuestion,
  exportSession,
  isMcpPromptCommand,
  listMcpPrompts,
  resolveMcpPrompt,
  type AutomationAndExportsHost,
} from './exports-and-mcp-prompts';

export type {AutomationAndExportsHost};

/**
 * Quản lý tác vụ định kỳ (`/loop`, `/schedule`), mục tiêu tự chủ (`/goal`),
 * `/batch` song song, câu hỏi phụ tức thời `/btw`, xuất session,
 * và phân tích/phân giải tham số lệnh gạch chéo prompt MCP.
 */
export class AutomationAndExportsController {
  private scheduledTurnExecutor?: (
    job: ScheduledJobView,
    iteration: number,
    signal: AbortSignal,
  ) => Promise<{text?: string; costUSD?: number}>;
  private goalTurnExecutor?: (
    prompt: string,
    context: {goal: GoalView; turn: number},
    signal: AbortSignal,
  ) => Promise<GoalTurnExecutionResult>;

  constructor(private readonly host: AutomationAndExportsHost) {}

  /** Liệt kê các tác vụ định kỳ/vòng lặp đang chạy và đã lưu trong session (ADR 0125). */
  scheduledJobs(sessionId = this.host.currentSession()?.id): ScheduledJobView[] {
    if (!this.host.ports.scheduledJobs) return [];
    return structuredClone(this.host.ports.scheduledJobs(sessionId));
  }

  /** Khởi chạy tác vụ `/loop` hoặc `/schedule` gắn với session hiện tại (ADR 0125). */
  startScheduledJob(spec: ScheduledJobSpec): ScheduledJobView {
    if (!this.host.ports.startScheduledJob) throw new CosmewError('UNSUPPORTED');
    if (!this.host.selection()) throw new CosmewError('AUTH');
    const session = this.host.currentSession() ?? this.host.createSession();
    const job = structuredClone(this.host.ports.startScheduledJob(session.id, spec));
    this.host.notifyStateChange();
    return job;
  }

  /** Dừng một tác vụ định kỳ theo ID hoặc `'all'` cho session hiện tại. */
  stopScheduledJob(idOrAll = 'all', sessionId = this.host.currentSession()?.id, reason?: string): ScheduledJobView[] {
    if (!this.host.ports.stopScheduledJob) return [];
    const stopped = structuredClone(this.host.ports.stopScheduledJob(idOrAll, sessionId, reason));
    if (stopped.length) this.host.notifyStateChange();
    return stopped;
  }

  /** Đăng ký nhận các sự kiện vòng đời của tác vụ định kỳ (ADR 0125). */
  observeScheduledJobs(listener: (event: ScheduledJobEvent) => void): () => void {
    if (!this.host.ports.observeScheduledJobs) return () => {};
    return this.host.ports.observeScheduledJobs(event => listener(structuredClone(event)));
  }

  /** Hook UI tuỳ chọn để các turn định kỳ hiển thị trực tiếp trong giao diện tương tác như TUI. */
  setScheduledTurnExecutor(
    executor?: (
      job: ScheduledJobView,
      iteration: number,
      signal: AbortSignal,
    ) => Promise<{text?: string; costUSD?: number}>,
  ): void {
    this.scheduledTurnExecutor = executor;
  }

  /** Thực thi một lượt định kỳ qua bộ chạy UI đã đăng ký hoặc gọi trực tiếp `sendMessage` không giao diện. */
  async executeScheduledTurn(
    job: ScheduledJobView,
    iteration: number,
    signal: AbortSignal,
  ): Promise<{text?: string; costUSD?: number}> {
    if (this.scheduledTurnExecutor) {
      return this.scheduledTurnExecutor(job, iteration, signal);
    }
    const costBefore = this.host.usage().costUSD ?? 0;
    let text = '';
    for await (const event of this.host.backgroundTurnEvents(job.prompt, signal)) {
      if (event.type === 'responseDiscarded') text = '';
      else if (event.type === 'textDelta') text += event.text;
    }
    const costAfter = this.host.usage().costUSD ?? costBefore;
    return {text, costUSD: Math.max(0, costAfter - costBefore)};
  }

  goal(sessionId = this.host.currentSession()?.id): GoalView | null {
    return sessionId ? structuredClone(this.host.ports.goal?.(sessionId) ?? null) : null;
  }

  startGoal(spec: GoalStartSpec): GoalView {
    if (!this.host.ports.startGoal) throw new CosmewError('UNSUPPORTED');
    if (!this.host.selection()) throw new CosmewError('AUTH');
    const session = this.host.currentSession() ?? this.host.createSession();
    const goal = this.host.ports.startGoal(session.id, spec);
    this.host.notifyStateChange();
    return structuredClone(goal);
  }

  pauseGoal(reason?: string, sessionId = this.host.currentSession()?.id): GoalView | null {
    if (!sessionId || !this.host.ports.pauseGoal) return null;
    const goal = this.host.ports.pauseGoal(sessionId, reason);
    this.host.notifyStateChange();
    return structuredClone(goal);
  }

  resumeGoal(sessionId = this.host.currentSession()?.id): GoalView {
    if (!this.host.ports.resumeGoal) throw new CosmewError('UNSUPPORTED');
    if (!sessionId) throw new CosmewError('INVALID_INPUT');
    if (!this.host.selection()) throw new CosmewError('AUTH');
    const goal = this.host.ports.resumeGoal(sessionId);
    this.host.notifyStateChange();
    return structuredClone(goal);
  }

  clearGoal(sessionId = this.host.currentSession()?.id): boolean {
    if (!sessionId || !this.host.ports.clearGoal) return false;
    const cleared = this.host.ports.clearGoal(sessionId);
    this.host.notifyStateChange();
    return cleared;
  }

  async waitForGoal(signal?: AbortSignal, sessionId = this.host.currentSession()?.id): Promise<GoalView | null> {
    if (!sessionId || !this.host.ports.waitForGoal) return null;
    const goal = await this.host.ports.waitForGoal(sessionId, signal);
    this.host.notifyStateChange();
    return structuredClone(goal);
  }

  observeGoal(listener: (event: GoalEvent) => void): () => void {
    return this.host.ports.observeGoal?.(event => listener(structuredClone(event))) ?? (() => {});
  }

  setGoalTurnExecutor(executor?: AutomationAndExportsController['goalTurnExecutor']): void {
    this.goalTurnExecutor = executor;
  }

  async executeGoalTurn(
    prompt: string,
    context: {goal: GoalView; turn: number},
    signal: AbortSignal,
  ): Promise<GoalTurnExecutionResult> {
    if (this.goalTurnExecutor) return this.goalTurnExecutor(prompt, context, signal);
    const costBefore = this.host.usage().costUSD ?? 0;
    const modifiedFiles = new Set<string>();
    const commands = new Map<string, {cmd: string; workdir?: string}>();
    const failedChecks = new Map<string, GoalHostCheck>();
    let text = '';
    let errorCode: ErrorCode | undefined;
    try {
      for await (const event of this.host.backgroundTurnEvents(prompt, signal)) {
        if (event.type === 'responseDiscarded') text = '';
        else if (event.type === 'textDelta') text += event.text;
        else if (event.type === 'toolCallComplete' && event.call.name === 'exec_command') {
          const input = event.call.input as {cmd?: unknown; workdir?: unknown} | null;
          if (typeof input?.cmd === 'string')
            commands.set(event.call.id, {
              cmd: input.cmd.trim(),
              ...(typeof input.workdir === 'string' ? {workdir: input.workdir} : {}),
            });
        } else if (event.type === 'toolResult') {
          const {result} = event;
          if (result.status === 'ok' && ['write', 'edit', 'multiedit', 'apply_patch'].includes(result.name)) {
            for (const path of goalChangedPaths(result)) modifiedFiles.add(path);
          }
          if (result.name === 'exec_command') {
            const command = commands.get(result.callId);
            commands.delete(result.callId);
            if (command && result.status !== 'denied' && result.exitCode !== undefined) {
              const key = JSON.stringify(command);
              if (result.exitCode === 0) failedChecks.delete(key);
              else
                failedChecks.set(key, {command: this.host.ports.sanitizeText(command.cmd), exitCode: result.exitCode});
            }
          }
        }
      }
    } catch (error) {
      if (signal.aborted) throw new CosmewError('CANCELLED');
      if (!(error instanceof CosmewError)) throw error;
      errorCode = error.code;
    }
    if (signal.aborted) throw new CosmewError('CANCELLED');
    return {
      text,
      costUSD: Math.max(0, (this.host.usage().costUSD ?? costBefore) - costBefore),
      evidence: {modifiedFiles: [...modifiedFiles], openFailedChecks: [...failedChecks.values()]},
      ...(errorCode ? {errorCode} : {}),
    };
  }

  pauseActiveGoal(reason: string): void {
    const id = this.host.currentSession()?.id;
    if (id && this.host.ports.goal?.(id)?.status === 'active') this.host.ports.pauseGoal?.(id, reason);
  }

  /** Phân tán song song các tác vụ subagent (`/batch`, ADR 0125) trong giới hạn của `SubagentScheduler`. */
  async runBatch(
    request: BatchRunRequest,
    options?: {signal?: AbortSignal; onProgress?: (items: readonly BatchTaskItemView[]) => void},
  ): Promise<BatchRunResult> {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    if (!this.host.ports.runBatch) throw new CosmewError('UNSUPPORTED');
    if (!this.host.selection()) throw new CosmewError('AUTH');
    if (!this.host.currentSession()) this.host.createSession();
    const result = structuredClone(await this.host.ports.runBatch(request, options));
    this.host.notifyStateChange();
    return result;
  }

  askSideQuestion(
    question: string,
    options?: AbortSignal | AskSideQuestionOptions,
  ): Promise<{text: string; usage?: Usage}> {
    return askSideQuestion(this.host, question, options);
  }

  exportSession(format: 'markdown' | 'json'): string {
    return exportSession(this.host, format);
  }

  mcpPrompts(): McpPromptView[] {
    return listMcpPrompts(this.host);
  }

  isMcpPromptCommand(raw: string): boolean {
    return isMcpPromptCommand(this.host, raw);
  }

  resolveMcpPrompt(raw: string, signal?: AbortSignal): Promise<McpPromptResolution> {
    return resolveMcpPrompt(this.host, raw, signal);
  }
}

function goalChangedPaths(result: ToolResult): string[] {
  const observed = result.lessonEvidence?.changedPaths;
  if (observed?.length) return observed;
  // Các tool thao tác tệp dùng chung biên nhận của apply_patch, kể cả khi tắt bài học.
  try {
    const receipt = JSON.parse(result.content) as {status?: unknown; changes?: unknown} | null;
    if (receipt?.status === 'applied' && Array.isArray(receipt.changes)) {
      return receipt.changes.flatMap(change => (typeof change?.path === 'string' ? [change.path] : []));
    }
  } catch {
    // Tool thao tác một tệp có thể trả về văn bản thuần kèm đường dẫn đích chuẩn hoá.
  }
  return result.target ? [result.target] : [];
}
