import {
  type Attachment,
  FutrynError,
  toolResultSchema,
  withReadVisibility,
  type ExecutionEventData,
  type Message,
  type ModelEvent,
  type ToolCall,
  type ToolDescriptor,
  type ToolPort,
  type ToolResult,
  type TurnBudget,
  type TurnStopReason,
} from '@cosmew/contracts';
import type {ProgressQueue} from './progress-queue';
import type {ReadInvocation} from '../context/read-visibility';
import {
  applyWriteDenial,
  executionLockMode,
  lockPath,
  markUnchangedResult,
  resolveToolRefusal,
  stable,
  toolErrorResult,
  toolMessage,
  withoutAttachments,
  type InFlight,
  type WriteDenialState,
} from './tool-locks';
import {ExecutionGate} from './tool-runtime';

export {stable, toolMessage, withoutAttachments, type InFlight};

export interface TurnToolsOptions {
  port?: ToolPort;
  readElision?: boolean;
  sessionId?: string;
  workspaceRoot?: string;
  budget: TurnBudget;
  /** The turn's signal: cancels queued and running calls. */
  signal: AbortSignal;
  progress: ProgressQueue;
  parallelSlots: number;
  /** Append to the execution journal; returns the event's sequence number. */
  record(event: ExecutionEventData): number;
  /** A time, token or cost budget that is used up, if any. */
  workExhausted(): TurnStopReason | undefined;
  /** Persist a result's media apart from the journal (ADR 0041). */
  saveAttachments?(callId: string, attachments: Attachment[]): void;
  /** Called after each result is journaled (task progress tracking). */
  onSettled(call: ToolCall, result: ToolResult, sequence: number): void;
}

/**
 * Tool execution for one turn (Codex `ToolCallRuntime`). Every call goes through `run`: the user
 * budget, the injected ToolPort (permission engine), journaling and the reread check.
 */
export class TurnTools {
  /** Calls actually dispatched this turn; refused over-budget calls are not counted. */
  executed = 0;
  readonly outcomes = new Map<string, ToolResult>();
  /** Call ids already written to the journal. */
  readonly journalCalls = new Set<string>();
  /** Write calls that may have changed files; an interrupted turn keeps them in history. */
  readonly appliedSteps: Message[] = [];
  /** Turn-scoped write denial tracking (global or per normalized target path). */
  private readonly denials: WriteDenialState = {
    globalWriteDenied: false,
    deniedWritePaths: new Set<string>(),
    deniedWriteTargets: new Map<string, string>(),
  };
  /** Successful read results by tool + arguments, to spot rereads of unchanged content. */
  private readonly seen = new Map<string, {fingerprint: string; message: Message}>();
  private readonly repeatedReads = new WeakSet<ToolResult>();
  private readonly gate: ExecutionGate;
  private workspaceRoot?: string;
  private readonly schemaOrder = new Map<string, ToolDescriptor>();
  private microtaskDescriptors?: Map<string, ToolDescriptor>;

  constructor(private readonly options: TurnToolsOptions) {
    this.gate = new ExecutionGate(options.parallelSlots);
    this.workspaceRoot = options.workspaceRoot;
  }

  /** True when a global (turn-wide) write denial is active. */
  get writeDenied(): boolean {
    return this.denials.globalWriteDenied;
  }

  /** True when at least one specific write target path was denied in this turn. */
  hasDeniedWritePaths(): boolean {
    return this.denials.deniedWritePaths.size > 0;
  }

  /** True when writes to `path` are currently denied in this turn (either globally or per target). */
  isPathWriteDenied(path: string): boolean {
    if (this.denials.globalWriteDenied) return true;
    if (this.denials.deniedWritePaths.size === 0) return false;
    const key = lockPath(path, this.workspaceRoot ?? process.cwd());
    return key !== undefined && this.denials.deniedWritePaths.has(key);
  }

  /** Bind the root supplied by project context before dispatching the first model call. */
  setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  /** Reset turn-scoped write denial when a real user steering instruction arrives. */
  clearWriteDenial(): void {
    this.denials.globalWriteDenied = false;
    this.denials.deniedWritePaths.clear();
    this.denials.deniedWriteTargets.clear();
  }

  /** Only full evidence still present in the actual outgoing request can justify suppression.
   * A summary or clipped page is not the original result, even if it retained the call id.
   * Archive availability can change; absent full visible evidence, deliver the fresh read again.
   */
  retainVisibleEvidence(history: Message[]): void {
    if (this.seen.size === 0) return;
    const visible = new Map<string | undefined, Message>();
    for (const m of history) {
      if (m.role === 'tool') visible.set(m.toolCallId, m);
    }
    for (const [key, entry] of this.seen) {
      const message = visible.get(entry.message.toolCallId);
      if (
        !message ||
        message.content !== entry.message.content ||
        stable(message.attachments) !== stable(entry.message.attachments)
      )
        this.seen.delete(key);
    }
  }

  /** Retain stable schema insertion order across rounds. Live descriptors always win, including MCP replacements. */
  orderToolSchemas(live: ToolDescriptor[]): ToolDescriptor[] {
    const current = new Set(live.map(tool => tool.name));
    for (const [name] of this.schemaOrder) if (!current.has(name)) this.schemaOrder.delete(name);
    for (const tool of live) this.schemaOrder.set(tool.name, tool);
    return [...this.schemaOrder.values()];
  }

  private descriptor(call: ToolCall) {
    if (!this.microtaskDescriptors) {
      const list = this.options.port?.descriptors();
      if (!list) return undefined;
      const map = new Map<string, ToolDescriptor>();
      for (const d of list) map.set(d.name, d);
      this.microtaskDescriptors = map;
      queueMicrotask(() => {
        this.microtaskDescriptors = undefined;
      });
    }
    return this.microtaskDescriptors.get(call.name);
  }

  recordCall(call: ToolCall): void {
    if (this.journalCalls.has(call.id)) return;
    this.options.record({type: 'tool.call', call});
    this.journalCalls.add(call.id);
  }

  async run(call: ToolCall, toolSignal?: AbortSignal, read?: ReadInvocation): Promise<ToolResult> {
    this.recordCall(call);
    const descriptor = this.descriptor(call);
    const refusal = resolveToolRefusal(call, descriptor, {
      budget: this.options.budget,
      executed: this.executed,
      workExhausted: this.options.workExhausted,
      denials: this.denials,
      workspaceRoot: this.workspaceRoot,
    });
    if (refusal) {
      this.settle(call, refusal);
      return refusal;
    }

    this.executed++;
    const capability = descriptor?.capability;
    const started = Date.now();
    this.options.record({
      type: 'tool.intent',
      callId: call.id,
      executionId: crypto.randomUUID(),
      capability: capability ?? 'unknown',
    });

    let result: ToolResult;
    try {
      const invoke = (bound: ToolCall) =>
        this.options.port!.invoke(
          bound,
          toolSignal,
          chunk => this.options.progress.publish(call, chunk),
          event =>
            event.type === 'hook.ran'
              ? this.options.progress.publishHook(event)
              : this.options.progress.publishSubagent(event),
        );
      const {sessionId} = this.options;
      const output = await (read && sessionId
        ? withReadVisibility(call, sessionId, read.snapshot, invoke)
        : invoke(call));
      result = toolResultSchema.parse(output);
      if (result.callId !== call.id || result.name !== call.name) throw new FutrynError('PROTOCOL');
      if (!toolSignal?.aborted) read?.complete(result);
    } catch (error) {
      // Codex answers an aborted call "aborted by user after Xs". Cosmew cannot prove that an
      // interrupted call had no effect, so the outcome stays explicitly unknown.
      const seconds = Math.max(0.1, (Date.now() - started) / 1000).toFixed(1);
      const unknown = toolErrorResult(
        call,
        'EXECUTION_UNKNOWN',
        `Execution was interrupted after ${seconds}s without a confirmed outcome. Inspect current state before another mutation; do not replay this call or restore its approval.`,
      );
      if (capability === 'fs.write') {
        this.appliedSteps.push({role: 'assistant', content: '', toolCalls: [call]}, toolMessage(call, unknown));
      }
      try {
        this.settle(call, unknown);
      } catch {
        /* The journal finish still marks the turn interrupted. */
      }
      throw error;
    }

    if (capability === 'fs.write' && result.status !== 'denied') {
      this.appliedSteps.push({role: 'assistant', content: '', toolCalls: [call]}, toolMessage(call, result));
    }
    if (result.status === 'ok' && capability === 'fs.read' && this.repeatedRead(call, result)) {
      if (this.options.readElision && call.name === 'read') this.repeatedReads.add(result);
      else result = markUnchangedResult(result);
    }
    // Revocation invalidates only this approval. A new model call must go through
    // fresh dispatcher policy/approval; it does not authorize replay of this call.
    if (capability === 'fs.write' && result.status === 'denied' && result.code !== 'APPROVAL_REVOKED') {
      applyWriteDenial(this.denials, call, descriptor, result, this.workspaceRoot);
    }
    this.settle(call, result);
    return result;
  }

  /** Wait for the execution slot and any conflicting file locks, then run the call. */
  dispatch(call: ToolCall, read?: ReadInvocation): InFlight {
    const {signal} = this.options;
    const settled = (async () => {
      let release: (() => void) | undefined;
      try {
        const lock = executionLockMode(call, this.descriptor(call), this.workspaceRoot);
        release = await this.gate.acquire(lock, signal);
      } catch {
        /* cancelled while queued */
      }
      if (!release || signal.aborted) {
        release?.();
        // Codex aborted_before_dispatch: nothing ran, so this outcome is confirmed, not unknown.
        const aborted = toolErrorResult(
          call,
          'CANCELLED',
          'aborted before dispatch: the turn was cancelled before this call started. Nothing was run.',
        );
        try {
          this.settle(call, aborted);
        } catch {
          /* recovery reports the call as not executed */
        }
        return {result: aborted, error: new FutrynError('CANCELLED')};
      }
      try {
        return {result: await this.run(call, signal, read)};
      } catch (error) {
        const result =
          this.outcomes.get(call.id) ??
          toolErrorResult(call, 'EXECUTION_UNKNOWN', 'Execution was interrupted without a confirmed outcome.');
        return {result, error};
      } finally {
        release();
      }
    })();
    return {call, settled};
  }

  /** Codex `drain_in_flight`: results in model-output order, with live command output in between. */
  async *drain(flights: InFlight[]): AsyncGenerator<ModelEvent, {results: ToolResult[]; failure?: unknown}> {
    const {progress} = this.options;
    const results: ToolResult[] = [];
    let failure: unknown;
    try {
      for (const flight of flights) {
        let outcome: {result: ToolResult; error?: unknown} | undefined;
        void flight.settled.then(value => {
          outcome = value;
          progress.wake();
        });
        while (!outcome || progress.size) {
          if (progress.size) {
            yield progress.take();
            continue;
          }
          await progress.ready();
        }
        results.push(outcome.result);
        failure ??= outcome.error;
        yield {type: 'toolResult', result: withoutAttachments(outcome.result)};
      }
      return {results, failure};
    } finally {
      progress.clearWaiter();
    }
  }

  /** Track progress independently of how a repeated page is presented. */
  wasUnchanged(result: ToolResult): boolean {
    return this.repeatedReads.has(result) || result.content.startsWith('[unchanged]');
  }

  private repeatedRead(call: ToolCall, result: ToolResult): boolean {
    const key = call.name + '\0' + stable(call.input);
    // Attachments are part of what was read: a changed image with the same summary is not unchanged.
    const fingerprint =
      (result.evidenceDigest ?? result.content) + '\0' + stable(result.attachments) + '\0' + !!result.truncated;
    if (this.seen.get(key)?.fingerprint === fingerprint) return true;
    this.seen.set(key, {fingerprint, message: toolMessage(call, result)});
    return false;
  }

  private settle(call: ToolCall, result: ToolResult): void {
    this.microtaskDescriptors = undefined;
    this.outcomes.set(call.id, result);
    // Media is stored apart from the journal, bounded by the store (ADR 0041).
    if (result.attachments?.length) this.options.saveAttachments?.(call.id, result.attachments);
    const sequence = this.options.record({type: 'tool.result', result: withoutAttachments(result)});
    this.options.onSettled(call, result, sequence);
  }
}
