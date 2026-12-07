import {homedir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {
  type Attachment,
  browserProbeTool,
  FutrynError,
  isFileChangeTool,
  isVerificationProbeTool,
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
  type VerificationDispatch,
} from '@cosmew/contracts';
import type {ProgressQueue} from './progress-queue';
import type {ReadInvocation} from '../context/read-visibility';
import {ExecutionGate, type ExecutionLockMode} from './tool-runtime';

const UNCHANGED =
  '[unchanged] This call returned exactly the same content as the identical call earlier in this turn. The content is not repeated; use the earlier result.';

const budgetRefusal = (limit: number) =>
  `[tool budget] The tool-call budget of ${limit} set for this turn is reached, so this call was not run. Answer from the evidence gathered and say what is still missing.`;

export const isVerificationTool = (name: string) => name === 'verification_plan' || isVerificationProbeTool(name);

function lockPath(input: unknown, workspaceRoot?: string): string | undefined {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) return undefined;
  try {
    // Match file tools' home-directory expansion before resolving against the workspace.
    const path = input === '~' ? homedir() : input.startsWith('~/') ? join(homedir(), input.slice(2)) : input;
    if (isAbsolute(path)) return resolve(path);
    if (workspaceRoot && isAbsolute(workspaceRoot) && !workspaceRoot.includes('\0'))
      return resolve(workspaceRoot, path);
  } catch {
    // Dispatch still runs normal path validation. Give uncertain targets the conservative lock.
  }
}

const patchHeader = /^\*\*\* (Add|Delete|Update) File: (.+)$/;
const moveHeader = '*** Move to: ';

/** Recognize the dispatcher patch grammar for scheduling, without reading files or building a patch plan. */
function patchLockKeys(input: unknown, workspaceRoot?: string): string[] | undefined {
  if (typeof input !== 'string' || input.includes('\0')) return undefined;
  let lines = input.trim().split(/\r?\n/);
  if (/^<<['"]?EOF['"]?$/.test(lines[0] ?? '') && lines.at(-1) === 'EOF') lines = lines.slice(1, -1);
  if (lines[0]?.trim() !== '*** Begin Patch' || lines.at(-1)?.trim() !== '*** End Patch') return undefined;

  const keys = new Set<string>();
  const end = lines.length - 1;
  let operations = 0;
  for (let i = 1; i < end;) {
    const header = patchHeader.exec(lines[i++]!);
    const key = lockPath(header?.[2], workspaceRoot);
    if (!header || !key || ++operations > 32) return undefined;
    keys.add(key);
    if (header[1] === 'Delete') continue;
    if (header[1] === 'Add') {
      while (i < end && lines[i]!.startsWith('+')) i++;
      continue;
    }
    if (lines[i]?.startsWith(moveHeader)) {
      const destination = lockPath(lines[i++]!.slice(moveHeader.length), workspaceRoot);
      if (!destination) return undefined;
      keys.add(destination);
    }
    let chunks = 0;
    while (i < end && !patchHeader.test(lines[i]!)) {
      if (lines[i] === '@@' || lines[i]!.startsWith('@@ ')) i++;
      else if (chunks) return undefined;
      const start = i;
      while (i < end && (lines[i] === '' || /^[ +\-]/.test(lines[i]!))) i++;
      if (i === start) return undefined;
      chunks++;
      if (lines[i] === '*** End of File') {
        i++;
        break;
      }
    }
    if (!chunks) return undefined;
  }
  return keys.size ? [...keys] : undefined;
}

function executionLockMode(call: ToolCall, descriptor?: ToolDescriptor, workspaceRoot?: string): ExecutionLockMode {
  const args = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : undefined;
  const shared = (path: unknown): ExecutionLockMode => {
    const key = lockPath(path, workspaceRoot);
    return key ? {kind: 'shared', keys: [key]} : {kind: 'shared'};
  };
  switch (call.name) {
    case 'read':
      return shared(args?.path);
    case 'edit':
    case 'multiedit':
    case 'write': {
      const key = lockPath(args?.path, workspaceRoot);
      return key ? {kind: 'exclusive-keys', keys: [key]} : {kind: 'barrier'};
    }
    case 'apply_patch': {
      const keys = patchLockKeys(args?.patch, workspaceRoot);
      return keys ? {kind: 'exclusive-keys', keys} : {kind: 'barrier'};
    }
  }
  if (!descriptor?.parallel) return {kind: 'barrier'};
  switch (descriptor.capability) {
    case 'code.intel':
      return shared(args?.path);
    case 'fs.read':
    case 'network.search':
    case 'network.fetch':
    case 'agent.state':
    case 'mcp.call':
      return {kind: 'shared'};
    case 'agent.spawn':
      // Read-only and worktree-isolated children can reach the subagent scheduler concurrently.
      if (
        call.name === 'agent' &&
        (args?.agent_type === 'explore' || args?.agent_type === 'plan' || args?.isolation === 'worktree')
      ) {
        return {kind: 'shared'};
      }
  }
  return {kind: 'barrier'};
}

/** One dispatched call: `settled` never rejects; a cancellation or failure travels in `error`. */
export interface InFlight {
  call: ToolCall;
  settled: Promise<{result: ToolResult; error?: unknown}>;
}

/** JSON with sorted keys, so two equal inputs never look different. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map(key => JSON.stringify(key) + ':' + stable((value as Record<string, unknown>)[key]));
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The history message that answers a tool call. */
export function toolMessage(call: ToolCall, result: ToolResult): Message {
  const content =
    result.status === 'ok'
      ? result.content || '(empty)'
      : `[${result.status}${result.code ? ': ' + result.code : ''}] ${result.content}`;
  return {
    role: 'tool',
    content: result.skillDirectory ? `Skill directory: ${result.skillDirectory}\n\n${content}` : content,
    toolCallId: call.id,
    toolName: call.name,
    ...(result.status === 'ok' && result.attachments?.length ? {attachments: result.attachments} : {}),
  };
}

/** A result without its media: what the journal and the UI receive (ADR 0041). */
export function withoutAttachments(result: ToolResult): ToolResult {
  if (!result.attachments) return result;
  const {attachments: _attachments, ...rest} = result;
  return rest;
}

export interface TurnToolsOptions {
  port?: ToolPort;
  readElision?: boolean;
  sessionId?: string;
  verification?: VerificationDispatch;
  stableVerificationSchemas?: boolean;
  hideTool?: (name: string) => boolean;
  verificationSignal?(): AbortSignal | undefined;
  verificationExhausted?(): boolean;
  isAuthorizationBlock?(result: ToolResult): boolean;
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
  authorizationBlock?: ToolResult;
  readonly outcomes = new Map<string, ToolResult>();
  /** Call ids already written to the journal. */
  readonly journalCalls = new Set<string>();
  /** Write calls that may have changed files; an interrupted turn keeps them in history. */
  readonly appliedSteps: Message[] = [];
  /** Global write denial (e.g. MODE_RESTRICTED or unknown target): further writes are refused without asking again. */
  private globalWriteDenied = false;
  /** Normalized file paths whose writes were denied in this turn; retries to those paths are refused locally. */
  private readonly deniedWritePaths = new Set<string>();
  /** Successful read results by tool + arguments, to spot rereads of unchanged content. */
  private readonly seen = new Map<string, {fingerprint: string; message: Message}>();
  private readonly repeatedReads = new WeakSet<ToolResult>();
  private readonly deniedWriteTargets = new Map<string, string>();
  private readonly gate: ExecutionGate;
  private workspaceRoot?: string;
  private verificationOffers?: ToolDescriptor[];
  private readonly schemaOrder = new Map<string, ToolDescriptor>();
  private microtaskDescriptors?: Map<string, ToolDescriptor>;

  constructor(private readonly options: TurnToolsOptions) {
    this.gate = new ExecutionGate(options.parallelSlots);
    this.workspaceRoot = options.workspaceRoot;
  }

  /** True when a global (turn-wide) write denial is active. */
  get writeDenied(): boolean {
    return this.globalWriteDenied;
  }

  /** True when at least one specific write target path was denied in this turn. */
  hasDeniedWritePaths(): boolean {
    return this.deniedWritePaths.size > 0;
  }

  /** True when writes to `path` are currently denied in this turn (either globally or per target). */
  isPathWriteDenied(path: string): boolean {
    if (this.globalWriteDenied) return true;
    if (this.deniedWritePaths.size === 0) return false;
    const key = lockPath(path, this.workspaceRoot ?? process.cwd());
    return key !== undefined && this.deniedWritePaths.has(key);
  }

  /** Bind the root supplied by project context before dispatching the first model call. */
  setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  /** Reset turn-scoped write denial when a real user steering instruction arrives. */
  clearWriteDenial(): void {
    this.globalWriteDenied = false;
    this.deniedWritePaths.clear();
    this.deniedWriteTargets.clear();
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

  setVerificationOffers(offers: ToolDescriptor[]): void {
    this.verificationOffers = offers;
  }

  /** Retain only withdrawn R01 schemas. Live descriptors always win, including MCP replacements. */
  orderToolSchemas(live: ToolDescriptor[], retainVerification: boolean): ToolDescriptor[] {
    const current = new Set(live.map(tool => tool.name));
    for (const [name] of this.schemaOrder)
      if (!current.has(name) && !(retainVerification && isVerificationTool(name))) this.schemaOrder.delete(name);
    for (const tool of live) this.schemaOrder.set(tool.name, tool);
    return [...this.schemaOrder.values()];
  }

  private descriptor(call: ToolCall) {
    if (this.options.verification && isVerificationTool(call.name))
      return this.verificationOffers?.find(d => d.name === call.name);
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
    const refusal = this.refusal(call, descriptor);
    if (refusal) {
      this.settle(call, refusal);
      return refusal;
    }

    this.executed++;
    const capability = descriptor?.capability;
    // Without the verification dispatch, the router returns its ordinary UNKNOWN_TOOL for a hidden probe.
    const verification = !isVerificationTool(call.name) || descriptor ? this.options.verification : undefined;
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
          ...(verification ? [verification] : []),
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
      const unknown = this.errorResult(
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
      else result = this.markUnchanged(result);
    }
    // Revocation invalidates only this approval. A new model call must go through
    // fresh dispatcher policy/approval; it does not authorize replay of this call.
    if (capability === 'fs.write' && result.status === 'denied' && result.code !== 'APPROVAL_REVOKED') {
      const lockTarget = executionLockMode(call, descriptor, this.workspaceRoot ?? process.cwd());
      const explicitUserDenial =
        result.content.includes('The user denied') || result.content.includes('declined by you');
      if (
        result.code === 'MODE_RESTRICTED' ||
        explicitUserDenial ||
        lockTarget.kind !== 'exclusive-keys' ||
        lockTarget.keys.length === 0
      ) {
        this.globalWriteDenied = true;
      } else {
        for (const key of lockTarget.keys) this.deniedWritePaths.add(key);
      }
      const identity = result.lessonEvidence?.identity;
      const key = identity && this.writeTargetKey(call, descriptor);
      if (key && identity) this.deniedWriteTargets.set(key, identity);
    }
    this.settle(call, result);
    if (this.options.isAuthorizationBlock?.(result)) this.authorizationBlock ??= result;
    return result;
  }

  /** Wait for the execution slot and any conflicting file locks, then run the call. */
  dispatch(call: ToolCall, read?: ReadInvocation): InFlight {
    const verificationSignal = this.options.verificationSignal?.();
    const signal = verificationSignal
      ? AbortSignal.any([this.options.signal, verificationSignal])
      : this.options.signal;
    const settled = (async () => {
      let release: (() => void) | undefined;
      try {
        // A fingerprint brackets a patch. A verification probe must settle before later calls
        // can start, so a policy denial can also stop attempts queued in the same response.
        const lock =
          (this.options.verification?.workspace && isFileChangeTool(call.name)) ||
          (this.options.verification && browserProbeTool(call.name))
            ? {kind: 'barrier' as const}
            : executionLockMode(call, this.descriptor(call), this.workspaceRoot);
        release = await this.gate.acquire(lock, signal);
      } catch {
        /* cancelled while queued */
      }
      if (!release || signal.aborted) {
        release?.();
        // Codex aborted_before_dispatch: nothing ran, so this outcome is confirmed, not unknown.
        const aborted = this.errorResult(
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
          this.errorResult(call, 'EXECUTION_UNKNOWN', 'Execution was interrupted without a confirmed outcome.');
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

  /** A reason not to run this call at all: a used-up budget or an earlier denied write. */
  private refusal(call: ToolCall, descriptor?: ToolDescriptor): ToolResult | undefined {
    if (this.authorizationBlock)
      return {
        callId: call.id,
        name: call.name,
        status: 'denied',
        code: 'DENIED',
        content: this.authorizationBlock.content,
      };
    if (this.options.hideTool?.(call.name))
      return this.errorResult(call, 'UNKNOWN_TOOL', 'This probe is reserved for the QA subagent.');
    if (
      this.options.stableVerificationSchemas &&
      this.options.verification &&
      isVerificationTool(call.name) &&
      !descriptor
    )
      return this.errorResult(call, 'UNKNOWN_TOOL', 'This verification tool is no longer offered for this round.');
    const {budget} = this.options;
    if (budget.maxToolCalls !== undefined && this.executed >= budget.maxToolCalls) {
      return this.errorResult(call, 'TOOL_BUDGET', budgetRefusal(budget.maxToolCalls));
    }
    // Codex tool_start_denial: a work budget used up while the call waited for its slot refuses it.
    if (this.options.verificationExhausted?.())
      return this.errorResult(
        call,
        'TOOL_BUDGET',
        'The verification tool budget is used up. Report the remaining gaps.',
      );
    const spent = this.options.workExhausted();
    if (spent) {
      return this.errorResult(
        call,
        'TOOL_BUDGET',
        `[budget] The ${spent.replace('budget_', '')} budget set for this turn is used up, so this call was not run.`,
      );
    }
    if (descriptor?.capability === 'fs.write') {
      if (this.globalWriteDenied) {
        const key = this.deniedWriteTargets.size ? this.writeTargetKey(call, descriptor) : undefined;
        const identity = key ? this.deniedWriteTargets.get(key) : undefined;
        return {
          callId: call.id,
          name: call.name,
          status: 'denied',
          code: 'DENIED',
          content: 'A write was denied in this turn. No mutation was retried; wait for a new user instruction.',
          ...(identity ? {lessonEvidence: {identity}} : {}),
        };
      }
      if (this.deniedWritePaths.size > 0) {
        const lockTarget = executionLockMode(call, descriptor, this.workspaceRoot ?? process.cwd());
        if (lockTarget.kind !== 'exclusive-keys' || lockTarget.keys.some(k => this.deniedWritePaths.has(k))) {
          const key = this.deniedWriteTargets.size ? this.writeTargetKey(call, descriptor) : undefined;
          const identity = key ? this.deniedWriteTargets.get(key) : undefined;
          return {
            callId: call.id,
            name: call.name,
            status: 'denied',
            code: 'DENIED',
            content:
              'A write to this target was already denied in this turn. Do not retry writes to denied targets; continue with authorized work or wait for a new user instruction.',
            ...(identity ? {lessonEvidence: {identity}} : {}),
          };
        }
      }
    }
    return undefined;
  }

  /** Reuse the dispatcher identity only for a retry with the same lexical target set. No filesystem access. */
  private writeTargetKey(call: ToolCall, descriptor?: ToolDescriptor): string | undefined {
    const target = executionLockMode(call, descriptor, this.workspaceRoot ?? process.cwd());
    if (target.kind !== 'exclusive-keys') return;
    return stable([call.name, [...new Set(target.keys)].sort()]);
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

  /** Legacy projection for an identical reread. */
  private markUnchanged(result: ToolResult): ToolResult {
    const {attachments: _attachments, ...rest} = result;
    const pointer = result.evidenceOutputId
      ? `\n\n[tool_output output_id=${result.evidenceOutputId}; use tool_output to retrieve archived evidence]`
      : '';
    return {...rest, content: UNCHANGED + pointer};
  }

  private settle(call: ToolCall, result: ToolResult): void {
    this.microtaskDescriptors = undefined;
    this.outcomes.set(call.id, result);
    // Media is stored apart from the journal, bounded by the store (ADR 0041).
    if (result.attachments?.length) this.options.saveAttachments?.(call.id, result.attachments);
    const sequence = this.options.record({type: 'tool.result', result: withoutAttachments(result)});
    this.options.onSettled(call, result, sequence);
  }

  private errorResult(call: ToolCall, code: string, content: string): ToolResult {
    return {callId: call.id, name: call.name, status: 'error', code, content};
  }
}
