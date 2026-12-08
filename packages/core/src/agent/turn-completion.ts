import {
  FutrynError,
  isFileChangeTool,
  isSyntheticSystemNotification,
  type Message,
  type ModelEvent,
  type TurnStopReason,
} from '@cosmew/contracts';
import {deriveContinuationLedger} from '../context/continuation-ledger';
import {LessonTurn} from '../context/lesson-turn';
import {artifactEvidence, artifactWork, isPendingCheck, requiresHtmlDocument} from './progress';
import type {TurnTools} from './turn-tools';
import type {PreparedRequest, SampleResult, StagnationAction, TurnSharedContext} from './turn-types';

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
    };

export interface TurnCompletionContext extends TurnSharedContext {
  getTools(): TurnTools;
  getWindow(): number;
  getDeliveredSteering(): ReadonlySet<string>;
  budgetStop(round: number): TurnStopReason | undefined;
  takeStagnationAction(): StagnationAction;
}

/**
 * Evaluates all five turn-completion gates after a sampled model response:
 * 1) tool-call follow-up and stagnation bounds,
 * 2) pause-turn / protocol / pending-steering continuations,
 * 3) requested artifact evidence check,
 * 4) `Stop` / `SubagentStop` lifecycle hook, and
 * 5) lesson completion gate.
 */
export class TurnCompletion {
  readonly lessons?: LessonTurn;

  /** Artifact-verification continuations used (at most one). */
  private corrections = 0;
  /** Stop-hook continuations used (at most two to prevent infinite loops). */
  private stopHookContinuations = 0;
  /** Bounded continuations when the model emits only commentary without tool calls or a final answer. */
  private commentaryContinuations = 0;
  /** Bounded continuations for non-pause `endTurn === false` responses. */
  private nonPauseEndTurnContinuations = 0;
  private lessonCorrection?: string;

  constructor(private readonly ctx: TurnCompletionContext) {
    const {host, turnId} = ctx;
    if (host.options.lessons) {
      this.lessons = new LessonTurn(
        () => (host.options.analysisOnly?.() ? undefined : host.options.lessons?.()),
        host.id,
        turnId,
      );
    }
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

    // Gate 5: Lesson completion gate.
    const lessonGate = yield* this.runLessonGate(sample, prepared, round);
    if (lessonGate.followUp) return {kind: 'follow-up'};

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
        const recovery = host.store.recover?.(host.id);
        if (recovery) {
          const ledger = deriveContinuationLedger(recovery, Infinity, ctx.getDeliveredSteering());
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

  /** Gate 5: Lesson completion enforcement. */
  private *runLessonGate(
    sample: SampleResult,
    prepared: PreparedRequest,
    round: number,
  ): Generator<ModelEvent, {followUp: boolean; suffix?: string}> {
    const {ctx} = this;
    const {host} = ctx;
    if (!this.lessons || host.options.analysisOnly?.()) {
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

  finalTaskState(next: {needsArtifact: boolean; verified: boolean}): 'verified' | 'unfinished' {
    const task = this.ctx.host.state.task!;
    // Historical read/cancellation failures stay visible during recovery, but a later confirmed
    // artifact change and inspection can finish that work. Failed checks remain unresolved.
    const failed = !next.needsArtifact && task.failures.some(f => !/^(?:exec_command|write_stdin)\b/.test(f));
    const openWork = failed || task.pending.some(isPendingCheck);
    return openWork || (next.needsArtifact && !next.verified) ? 'unfinished' : 'verified';
  }
}
