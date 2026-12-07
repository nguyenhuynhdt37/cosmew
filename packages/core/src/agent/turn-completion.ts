import {
  FutrynError,
  isFileChangeTool,
  isSyntheticSystemNotification,
  isVerificationRerunPrompt,
  normalizeVerificationMode,
  type Message,
  type ModelEvent,
  type RecoveredConversation,
  type TurnBudget,
  type TurnStopReason,
  type Usage,
  type VerificationEvent,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {deriveContinuationLedger} from '../context/continuation-ledger';
import {LessonTurn} from '../context/lesson-turn';
import {artifactEvidence, artifactWork, isPendingCheck, requiresHtmlDocument} from './progress';
import type {TurnTools} from './turn-tools';
import {
  SAFETY_LIMITS,
  type PreparedRequest,
  type SampleResult,
  type StagnationAction,
  type TurnSharedContext,
} from './turn-types';
import {
  VerificationTurn,
  shouldAppendVerificationStatus,
  verificationArtifactPaths,
  verificationStatusLine,
} from './verification';

const STAGNATION_NOTICE =
  'Progress correction: recent calls produced only identical reads, refusals or failures. Use existing evidence; choose a different justified step or report the blocker. Never retry a denied mutation.';

const MAX_COMMENTARY_CONTINUATIONS = 3;
const MAX_NON_PAUSE_END_TURN_CONTINUATIONS = 5;
const COMMENTARY_CONTINUATION_NOTICE =
  'Continuation reminder: your previous response was an interim commentary update without tool calls or a final answer. Continue executing the remaining work with tools now, or provide the complete final answer if all tasks and verification are finished.';

/** Three bounded correction lines plus the message frame. */
const LESSON_CORRECTION_RESERVE_TOKENS = 320;

const artifactNotice = (task: NonNullable<TurnSharedContext['host']['state']['task']>) => {
  const missing = task.artifactTargets.filter(path => !artifactEvidence(task, path));
  const html = missing.filter(path => requiresHtmlDocument(task, path));
  return (
    'Artifact progress correction: successful target changes or relevant content evidence are still missing for ' +
    JSON.stringify(missing) +
    '. A read alone does not prove a requested modification occurred; a successful check does not prove an unwritten artifact exists. ' +
    (html.length
      ? 'For newly created HTML documents, partial excerpts do not establish complete document structure. Inspect the missing document ranges for ' +
        JSON.stringify(html) +
        '; if content is incomplete, correct it using an authorized write and inspect the result. '
      : '') +
    'Use task-appropriate evidence and checks; do not mechanically reread full source files. Report actual check results and verification limits. If blocked, report the precise blocker. Do not retry denied writes or blindly replay a mutation whose outcome is unknown.'
  );
};

export function sampleAssistantMessage(sample: SampleResult): Message {
  return {
    role: 'assistant',
    content: sample.text,
    ...(sample.providerReplay ? {providerReplay: sample.providerReplay} : {}),
    ...(sample.reasoningText ? {reasoning: sample.reasoningText} : {}),
  };
}

export type NextStep = {kind: 'follow-up'} | {kind: 'complete'; needsArtifact: boolean; verified: boolean};

export type CompletionResolution =
  | {kind: 'follow-up'}
  | {
      kind: 'complete';
      next: Extract<NextStep, {kind: 'complete'}>;
      suffix?: string;
      verdict?: VerificationVerdict;
    };

export interface TurnCompletionContext extends TurnSharedContext {
  popLastAssistantStep(): Message | undefined;
  getTools(): TurnTools;
  getRevision(): number | undefined;
  getWindow(): number;
  getMaxOutputTokens(): number | undefined;
  getUsage(): Usage | null;
  getDeliveredSteering(): ReadonlySet<string>;
  getJournalState(): {revision: number; deliveredCount: number};
  estimate(value: unknown): number;
  addChildUsage(usage: Usage): void;
  budgetStop(round: number): TurnStopReason | undefined;
  takeStagnationAction(): StagnationAction;
}

/**
 * Evaluates all six turn-completion gates after a sampled model response:
 * 1) tool-call follow-up and stagnation bounds,
 * 2) pause-turn / protocol / pending-steering continuations,
 * 3) requested artifact evidence check,
 * 4) `Stop` / `SubagentStop` lifecycle hook,
 * 5) lesson completion gate, and
 * 6) host verification gate (mechanical checks and diagnostics).
 */
export class TurnCompletion {
  readonly lessons?: LessonTurn;
  readonly verification?: VerificationTurn;

  /** Artifact-verification continuations used (at most one). */
  private corrections = 0;
  /** Stop-hook continuations used (at most two to prevent infinite loops). */
  private stopHookContinuations = 0;
  /** Bounded continuations when the model emits only commentary without tool calls or a final answer. */
  private commentaryContinuations = 0;
  /** Bounded continuations for non-pause `endTurn === false` responses. */
  private nonPauseEndTurnContinuations = 0;
  private lessonCorrection?: string;
  private provisional?: {sample: SampleResult; next: Extract<NextStep, {kind: 'complete'}>};
  private verificationSamples = 0;
  private pendingVerification?: VerificationEvent;
  private verificationFinished = false;
  private cachedVerificationLedger?: {
    revision: number;
    deliveredCount: number;
    ledger: ReturnType<typeof deriveContinuationLedger> | undefined;
  };

  constructor(private readonly ctx: TurnCompletionContext) {
    const {host, turnId} = ctx;
    if (host.options.lessons) {
      this.lessons = new LessonTurn(
        () => (host.options.analysisOnly?.() ? undefined : host.options.lessons?.()),
        host.id,
        turnId,
      );
    }
    const verification = host.options.verification?.();
    const verificationMode = normalizeVerificationMode(verification?.mode);
    if (verification && verificationMode !== 'off') {
      this.verification = new VerificationTurn(
        verificationMode,
        verification.budget ?? {},
        turnId,
        host.tools,
        () => this.ledger(),
        () => {
          const event = {type: 'verification.updated', verdict: this.verification!.verdict('in_progress')} as const;
          this.ctx.record(event);
          this.pendingVerification = event;
        },
        host.options.redactVerification ?? (text => text),
        observation => {
          if (!this.verificationFinished) this.ctx.record({type: 'verification.workspace', observation});
        },
        verification,
      );
    }
  }

  get hasProvisional(): boolean {
    return this.provisional !== undefined;
  }

  get lessonCorrectionText(): string | undefined {
    return this.lessonCorrection;
  }

  clearLessonCorrection(): void {
    this.lessonCorrection = undefined;
  }

  resetArtifactCorrections(): void {
    this.corrections = 0;
  }

  resetContinuations(): void {
    this.commentaryContinuations = 0;
    this.nonPauseEndTurnContinuations = 0;
  }

  invalidateLedger(): void {
    this.cachedVerificationLedger = undefined;
  }

  noteSampleStarted(): void {
    if (!this.verification) return;
    this.verification.startCorrection();
    this.verificationSamples++;
  }

  consumePendingVerification(): VerificationEvent | undefined {
    const event = this.pendingVerification;
    this.pendingVerification = undefined;
    return event;
  }

  restore(recovered: RecoveredConversation | undefined, userIsSynthetic: boolean, userContent: string): void {
    if (!this.verification) return;
    if (!userIsSynthetic && isVerificationRerunPrompt(userContent)) {
      this.verification.setManualRerun(true);
    }
    this.verification.restore(recovered);
  }

  applyTaskArtifactPaths(text: string): string[] | undefined {
    return this.verification ? verificationArtifactPaths(text) : undefined;
  }

  async syncInitial(
    budget: TurnBudget,
    window: number,
    promptHookBlocked: boolean,
    signal: AbortSignal,
  ): Promise<VerificationEvent | undefined> {
    if (!this.verification) return undefined;
    const recovery = this.ctx.host.store.recover?.(this.ctx.host.id);
    const ledger = this.ledger(recovery);
    const opened = recovery?.turns.findLast(turn => turn.id === this.ctx.turnId)?.events[0];
    this.verification.configure(budget, window, opened?.seq ?? ledger?.cursor);
    if (!promptHookBlocked) await this.verification.sync(ledger, signal);
    if (!promptHookBlocked) await this.verification.refresh(signal);
    signal.throwIfAborted();
    const started = {type: 'verification.started', verdict: this.verification.verdict('in_progress')} as const;
    this.ctx.record(started);
    return started;
  }

  ledger(recovery?: Parameters<typeof deriveContinuationLedger>[0]) {
    if (recovery !== undefined) {
      return deriveContinuationLedger(recovery, Infinity, this.ctx.getDeliveredSteering(), true);
    }
    const {revision, deliveredCount} = this.ctx.getJournalState();
    if (
      this.cachedVerificationLedger &&
      this.cachedVerificationLedger.revision === revision &&
      this.cachedVerificationLedger.deliveredCount === deliveredCount
    ) {
      return this.cachedVerificationLedger.ledger;
    }
    const current = this.ctx.host.store.recover?.(this.ctx.host.id);
    const ledger = current && deriveContinuationLedger(current, Infinity, this.ctx.getDeliveredSteering(), true);
    this.cachedVerificationLedger = {revision, deliveredCount, ledger};
    return ledger;
  }

  updateUsage(): void {
    this.verification?.updateUsage(
      this.verificationSamples,
      this.ctx.getTools().executed,
      this.ctx.startedAt,
      this.ctx.getUsage(),
    );
  }

  isBudgetSpent(estimate = 0): boolean {
    this.updateUsage();
    return this.verification!.exhausted(estimate);
  }

  provisionalOutputLimit(estimateTokens: number): number | undefined {
    return this.provisional ? this.verification!.outputLimit(estimateTokens) : undefined;
  }

  /** Run all completion gates for a non-length, non-preempted response. */
  async *resolve(
    sample: SampleResult,
    prepared: PreparedRequest,
    round: number,
  ): AsyncGenerator<ModelEvent, CompletionResolution> {
    // Gates 1-3: tool calls / stagnation, pause / protocol / steering, and requested artifacts.
    const next = this.nextStep(sample);
    if (next.kind === 'follow-up') return {kind: 'follow-up'};

    // Gate 4: Stop / SubagentStop lifecycle hook.
    if (yield* this.runStopHook(sample)) return {kind: 'follow-up'};

    // Gate 5: Lesson completion gate (when host verification is inactive).
    const lessonGate = yield* this.runLessonGate(sample, prepared, round);
    if (lessonGate.followUp) return {kind: 'follow-up'};

    // Gate 6: Host verification gate (mechanical checks and diagnostics).
    if (this.verification) {
      return yield* this.runVerificationGate(sample, next, prepared, round, lessonGate.suffix);
    }

    return {kind: 'complete', next, suffix: lessonGate.suffix};
  }

  /** Decide whether the turn needs another model request (Codex `needs_follow_up`) or is complete. */
  private nextStep(sample: SampleResult): NextStep {
    const {ctx} = this;
    const {host, turn} = ctx;
    const tools = ctx.getTools();
    const stop = ctx.getStop();
    const terminal = sample.terminal!;
    const {task} = host.state;

    // Gate 1: Tool follow-up & stagnation control.
    if (sample.calls.length) {
      this.commentaryContinuations = 0;
      this.nonPauseEndTurnContinuations = 0;
      const action = ctx.takeStagnationAction();
      if (action === 'notice') ctx.pushRuntimeNotice(STAGNATION_NOTICE);
      if (action === 'stalled') {
        ctx.setStop('stalled');
        throw new FutrynError('STALLED');
      }
      return {kind: 'follow-up'};
    }

    // Gate 2: Pause turn (`end_turn === false`), protocol emptiness, pending steering, and commentary continuations.
    // Codex Completed { end_turn: Some(false) }. Only providers that expose such a signal set it
    // (Anthropic pause_turn); absence is never treated as "continue".
    if (terminal.endTurn === false && !stop) {
      if (terminal.finishReason === 'pause_turn') {
        if (sample.text || sample.providerReplay) ctx.pushSteps(sampleAssistantMessage(sample));
        return {kind: 'follow-up'};
      }
      if (this.nonPauseEndTurnContinuations < MAX_NON_PAUSE_END_TURN_CONTINUATIONS) {
        this.nonPauseEndTurnContinuations++;
        if (sample.text || sample.providerReplay) ctx.pushSteps(sampleAssistantMessage(sample));
        return {kind: 'follow-up'};
      }
    }
    if (!sample.text.trim() || ['error', 'unknown', 'tool-calls', 'tool_calls'].includes(terminal.finishReason)) {
      throw new FutrynError('PROTOCOL');
    }

    // Codex: needs_follow_up = model_needs_follow_up || has_pending_input. Accepted steering that
    // arrived during this response continues the same turn instead of starting an unrelated one.
    if (turn.pending.length && !stop) {
      if (this.lessons && turn.pending.some(item => !isSyntheticSystemNotification(item.message.content))) {
        this.invalidateLedger();
        const recovery = host.store.recover?.(host.id);
        if (recovery) {
          const ledger = deriveContinuationLedger(recovery, Infinity, ctx.getDeliveredSteering(), !!this.verification);
          const claim = this.lessons.steeredClaim(sample.text, ledger);
          if (claim !== undefined) ctx.record({type: 'lesson.completion', verificationRequested: claim, steered: true});
        }
      }
      ctx.pushSteps(sampleAssistantMessage(sample));
      return {kind: 'follow-up'};
    }

    if (sample.commentaryOnly && !stop && this.commentaryContinuations < MAX_COMMENTARY_CONTINUATIONS) {
      this.commentaryContinuations++;
      ctx.pushSteps(sampleAssistantMessage(sample));
      ctx.pushRuntimeNotice(COMMENTARY_CONTINUATION_NOTICE);
      return {kind: 'follow-up'};
    }

    // Gate 3: Evidence-based artifact check.
    // Like a Codex Stop hook that blocks once: an unverified requested artifact gets one
    // continuation with an explicit prompt. Never turns an answer into a failure.
    const needsArtifact = !!task && !host.options.analysisOnly?.() && artifactWork(task);
    const missingTargets = task ? task.artifactTargets.filter(path => !artifactEvidence(task, path)) : [];
    const verified = !!task && missingTargets.length === 0;
    const blocked =
      task?.failures.some(f => f.includes('denied')) ||
      tools.writeDenied ||
      (missingTargets.length > 0 && missingTargets.every(path => tools.isPathWriteDenied(path)));
    const canWrite = host.tools?.descriptors().some(d => isFileChangeTool(d.name));
    if (needsArtifact && canWrite && !verified && !stop && !blocked && this.corrections++ < 1) {
      ctx.pushSteps(sampleAssistantMessage(sample));
      ctx.pushRuntimeNotice(artifactNotice(task!), true);
      return {kind: 'follow-up'};
    }
    return {kind: 'complete', needsArtifact, verified};
  }

  /** Gate 4: `Stop` or `SubagentStop` lifecycle hook, capped at 2 continuations per turn. */
  private async *runStopHook(sample: SampleResult): AsyncGenerator<ModelEvent, boolean> {
    const {ctx} = this;
    const {host, signal} = ctx;
    if (!host.options.hooks || ctx.getStop() || this.stopHookContinuations >= 2) return false;
    const stopEvent = host.options.subagent ? 'SubagentStop' : 'Stop';
    const stopOutcome = await host.options.hooks.run(
      {
        ...ctx.hookBaseInput(),
        event: stopEvent,
        stopHookActive: this.stopHookContinuations > 0,
        lastAssistantMessage: sample.text,
      },
      signal,
    );
    for (const ev of stopOutcome.events) yield ev;
    if (stopOutcome.action !== 'block') return false;
    this.stopHookContinuations++;
    ctx.pushSteps(sampleAssistantMessage(sample));
    ctx.pushRuntimeNotice(
      `${stopEvent} hook requested continuation: ` +
        (stopOutcome.reason || 'Complete the remaining verification requested by the hook.'),
    );
    return true;
  }

  /** Gate 5: Lesson completion enforcement when host verification is off. */
  private *runLessonGate(
    sample: SampleResult,
    prepared: PreparedRequest,
    round: number,
  ): Generator<ModelEvent, {followUp: boolean; suffix?: string}> {
    const {ctx} = this;
    const {host} = ctx;
    if (this.verification || !this.lessons || host.options.analysisOnly?.()) {
      return {followUp: false};
    }
    const recovery = host.store.recover?.(host.id);
    if (!recovery) return {followUp: false};
    const ledger = deriveContinuationLedger(recovery);
    this.lessons.update(recovery, ledger);
    const task = host.state.task;
    const lesson = this.lessons.finish(
      sample.text,
      ledger,
      !ctx.getStop() &&
        !ctx.budgetStop(round) &&
        prepared.context.estimateTokens + LESSON_CORRECTION_RESERVE_TOKENS < ctx.getWindow(),
      task && artifactWork(task) ? task.artifactTargets : [],
    );
    for (const notice of this.lessons.drainNotices()) yield notice;
    if (lesson.correction) {
      ctx.record({type: 'lesson.correction'});
      this.lessonCorrection = lesson.correction;
      yield {type: 'responseDiscarded', reason: 'lesson'};
      return {followUp: true};
    }
    if (lesson.claim !== undefined) ctx.record({type: 'lesson.completion', verificationRequested: lesson.claim});
    return {followUp: false, suffix: lesson.suffix};
  }

  /** Gate 6: Host verification gate (mechanical checks and diagnostics). */
  private async *runVerificationGate(
    sample: SampleResult,
    next: Extract<NextStep, {kind: 'complete'}>,
    prepared: PreparedRequest,
    round: number,
    suffix?: string,
  ): AsyncGenerator<ModelEvent, CompletionResolution> {
    const {ctx} = this;
    const {signal, turn} = ctx;
    const verification = this.verification!;
    const stop = ctx.getStop();

    await verification.refresh(signal);
    signal.throwIfAborted();
    if (turn.pending.length && !stop) {
      ctx.pushSteps(sampleAssistantMessage(sample));
      return {kind: 'follow-up'};
    }
    this.updateUsage();
    const draft = verification.withDiagnostics(verification.verdict('in_progress'));
    const contextLimit = ctx.getWindow() * SAFETY_LIMITS.contextReserve;
    const correction = verification.correction(draft);
    const tokens =
      prepared.context.estimateTokens +
      ctx.estimate([sampleAssistantMessage(sample), {role: 'user', content: correction}]);
    const reason = verification.decide(
      draft,
      !stop && !ctx.budgetStop(round) && tokens < contextLimit,
      prepared.available.length > 0,
      tokens,
    );
    const verdict = {
      ...verification.verdict(reason),
      ...(draft.diagnostic ? {diagnostic: draft.diagnostic} : {}),
    };
    if (reason === 'in_progress') {
      yield this.continueVerification(sample, next, correction, verdict);
      return {kind: 'follow-up'};
    }
    return {kind: 'complete', next, suffix, verdict};
  }

  private continueVerification(
    sample: SampleResult,
    next: Extract<NextStep, {kind: 'complete'}>,
    notice: string,
    verdict: VerificationVerdict,
  ) {
    this.provisional = {sample, next};
    this.ctx.pushSteps(sampleAssistantMessage(sample));
    this.ctx.pushRuntimeNotice(notice);
    const event = {type: 'verification.updated', verdict, continuing: true} as const;
    this.ctx.record(event);
    return event;
  }

  async resolveProvisional(): Promise<{
    sample: SampleResult;
    next: Extract<NextStep, {kind: 'complete'}>;
    suffix?: string;
    verdict: VerificationVerdict;
  }> {
    const {sample, next} = this.provisional!;
    let finalSample: SampleResult = {...sample, text: '', providerReplay: undefined, reasoningText: ''};
    const mergeLastAssistantStep = () => {
      if (finalSample.text !== '') return;
      const last = this.ctx.popLastAssistantStep();
      if (!last) return;
      finalSample = {
        ...finalSample,
        text: last.content,
        ...(last.providerReplay ? {providerReplay: last.providerReplay} : {}),
        ...(last.reasoning ? {reasoningText: last.reasoning} : {}),
      };
    };
    await this.verification!.refresh(this.ctx.signal);
    this.ctx.signal.throwIfAborted();
    this.updateUsage();
    const draft = this.verification!.withDiagnostics(this.verification!.verdict('budget'));
    const verdict =
      draft.status === 'pass'
        ? {...draft, stopReason: 'verified' as const}
        : draft.criteria.some(c => c.binding && c.flaky)
          ? {...draft, stopReason: 'flaky' as const}
          : draft;
    mergeLastAssistantStep();
    return {sample: finalSample, next, verdict};
  }

  async resolveAuthorizationBlock(sample?: SampleResult): Promise<{
    sample: SampleResult;
    next: Extract<NextStep, {kind: 'complete'}>;
    verdict: VerificationVerdict;
  }> {
    await this.verification!.refresh(this.ctx.signal);
    this.ctx.signal.throwIfAborted();
    this.updateUsage();
    return {
      sample: {
        text: sample?.text ?? '',
        calls: [],
        reasoned: false,
        reasoningText: '',
        preempted: false,
        terminal: {
          type: 'completed',
          finishReason: 'stop',
          usage: sample?.usage ?? {inputTokens: null, outputTokens: null, costUSD: null},
        },
      },
      next: {kind: 'complete', needsArtifact: false, verified: false},
      verdict: this.verification!.verdict('unavailable'),
    };
  }

  endInterrupted(reason: 'cancelled' | 'interrupted'): VerificationEvent | undefined {
    if (!this.verification || this.verificationFinished || this.ctx.getRevision() === undefined) return undefined;
    this.updateUsage();
    const verdict = this.verification.withDiagnostics({...this.verification.verdict(reason), status: 'unknown'});
    const event = {type: 'verification.completed', verdict} as const;
    this.ctx.record(event);
    this.verificationFinished = true;
    this.verification.closeWorkspace();
    return event;
  }

  finalizeForComplete(verdict?: VerificationVerdict): {
    hostSuffix?: string;
    event?: {type: 'verification.completed'; verdict: VerificationVerdict};
  } {
    const hostSuffix =
      verdict && shouldAppendVerificationStatus(verdict, this.verification?.hasTurnWrites(verdict.generation) ?? false)
        ? `\n\n${verificationStatusLine(verdict, this.ctx.host.options.redactVerification)}`
        : undefined;
    const event = verdict ? ({type: 'verification.completed', verdict} as const) : undefined;
    if (event) {
      this.ctx.record(event);
      this.verificationFinished = true;
      this.verification?.closeWorkspace();
    }
    return {hostSuffix, event};
  }

  closeWorkspace(): void {
    this.verification?.closeWorkspace();
  }

  finalTaskState(next: {needsArtifact: boolean; verified: boolean}): 'verified' | 'unfinished' {
    const task = this.ctx.host.state.task!;
    // Historical read/cancellation failures stay visible during recovery, but a later confirmed
    // artifact change and inspection can finish that work. Failed checks remain unresolved.
    const failed = !next.needsArtifact && task.failures.some(f => !/^(?:exec_command|write_stdin)\b/.test(f));
    const openWork = failed || task.pending.some(isPendingCheck);
    return openWork || (next.needsArtifact && !next.verified) ? 'unfinished' : 'verified';
  }
}
