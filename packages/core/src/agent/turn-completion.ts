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

/** Ba dòng hiệu chỉnh giới hạn kèm khung thông điệp. */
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
 * Đánh giá đủ năm cổng hoàn tất turn sau mỗi phản hồi model:
 * 1) gọi tiếp tool call và giới hạn đình trệ,
 * 2) tiếp tục do pause-turn / giao thức / steering đang chờ,
 * 3) kiểm tra bằng chứng tạo tác đã yêu cầu,
 * 4) hook vòng đời `Stop` / `SubagentStop`, và
 * 5) cổng hoàn tất bài học.
 */
export class TurnCompletion {
  readonly lessons?: LessonTurn;

  /** Số lần tiếp tục để xác minh tạo tác đã dùng (tối đa một). */
  private corrections = 0;
  /** Số lần tiếp tục từ Stop-hook đã dùng (tối đa hai để tránh lặp vô hạn). */
  private stopHookContinuations = 0;
  /** Giới hạn số lần tiếp tục khi model chỉ bình luận mà không có tool call hay câu trả lời cuối. */
  private commentaryContinuations = 0;
  /** Giới hạn số lần tiếp tục cho phản hồi `endTurn === false` không phải pause. */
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

  /** Chạy mọi cổng hoàn tất cho phản hồi không bị cắt độ dài hay ngắt ngang. */
  async *resolve(
    sample: SampleResult,
    prepared: PreparedRequest,
    round: number,
  ): AsyncGenerator<ModelEvent, CompletionResolution> {
    // Cổng 1-3: tool call / đình trệ, pause / giao thức / steering và tạo tác đã yêu cầu.
    const next = this.nextStep(sample);
    if (next.kind === 'follow-up') return {kind: 'follow-up'};

    // Cổng 4: hook vòng đời Stop / SubagentStop.
    if (yield* this.runStopHook(sample)) return {kind: 'follow-up'};

    // Cổng 5: Cổng hoàn tất bài học.
    const lessonGate = yield* this.runLessonGate(sample, prepared, round);
    if (lessonGate.followUp) return {kind: 'follow-up'};

    return {kind: 'complete', next, suffix: lessonGate.suffix};
  }

  /** Quyết định turn cần gọi thêm model (Codex `needs_follow_up`) hay đã hoàn tất. */
  private nextStep(sample: SampleResult): NextStep {
    const {ctx} = this;
    const {host, turn} = ctx;
    const tools = ctx.getTools();
    const stop = ctx.getStop();
    const terminal = sample.terminal!;
    const {task} = host.state;

    // Cổng 1: Gọi tiếp tool và kiểm soát đình trệ.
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

    // Cổng 2: Pause turn (`end_turn === false`), phản hồi rỗng giao thức, steering chờ và tiếp tục bình luận.
    // Codex Completed { end_turn: Some(false) }. Chỉ provider hỗ trợ tín hiệu này mới đặt nó
    // (Anthropic pause_turn); thiếu tín hiệu không bao giờ bị hiểu là "tiếp tục".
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

    // Codex: needs_follow_up = model_needs_follow_up || has_pending_input. Steering đã duyệt đến
    // trong lúc phản hồi sẽ nối tiếp cùng turn thay vì mở một turn rời rạc.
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

    // Cổng 3: Kiểm tra tạo tác dựa trên bằng chứng.
    // Giống Codex Stop hook chặn một lần: tạo tác yêu cầu chưa kiểm chứng được tiếp tục một lần
    // với prompt rõ ràng. Không bao giờ biến câu trả lời thành thất bại.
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

  /** Cổng 4: hook vòng đời `Stop` hoặc `SubagentStop`, giới hạn tối đa 2 lần tiếp tục mỗi turn. */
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

  /** Cổng 5: Thực thi hoàn tất bài học. */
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
    // Lỗi đọc/huỷ trong lịch sử vẫn hiển thị khi khôi phục, nhưng thay đổi và kiểm tra tạo tác xác nhận
    // về sau vẫn hoàn tất được công việc. Các bước kiểm tra thất bại vẫn giữ trạng thái chưa giải quyết.
    const failed = !next.needsArtifact && task.failures.some(f => !/^(?:exec_command|write_stdin)\b/.test(f));
    const openWork = failed || task.pending.some(isPendingCheck);
    return openWork || (next.needsArtifact && !next.verified) ? 'unfinished' : 'verified';
  }
}
