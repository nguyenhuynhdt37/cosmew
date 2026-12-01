import {dirname} from 'node:path';
import {
  lessonExplanation,
  type ConversationEvent,
  type DurableTurn,
  type Lesson,
  type LessonLearnedEvent,
  type LessonsPort,
  type MistakeEvent,
  type RecoveredConversation,
} from '@cosmew/contracts';
import {deriveContinuationLedger, type Check, type Ledger} from './continuation-ledger';

export const completionClaim = (text: string): boolean =>
  text
    .split('\n')
    .some(line =>
      /^\s*(?:[-*]\s+)?\**(?:done[.!\s]|completed[.!\s]|(?:implemented|fixed|resolved|finished)\b|(?:the\s+)?(?:work|change|task|implementation|fix)\s+is\s+(?:complete|done|finished)\b|(?:all\s+)?(?:tests|checks)\s+(?:pass(?:ed)?|are passing)\b|(?:đã\s+)?(?:hoàn thành|xong|sửa xong)(?=\s|[.!]|$))/iu.test(
        line + ' ',
      ),
    );

export const explicitlyRequestsVerification = (text: string): boolean =>
  /\b(?:verify|validate|run|rerun|re-run)\b[^.!?\n]{0,90}\b(?:test\w*|checks?|lint|typecheck|build|verification)\b|\b(?:verify|validate)\s+(?:it|the\s+(?:result|change))\b|chạy\s+(?:lại\s+)?(?:test|kiểm tra)|xác minh/iu.test(
    text,
  ) &&
  !/\b(?:skip|without|no need to|do not|don't|never)\s+(?:to\s+)?(?:run(?:ning)?|rerun|verify|validate|tests?|checks?|verification)\b/iu.test(
    text,
  );

function plausibleCheck(check: Check): boolean {
  return (
    !!check.learnedCommand &&
    /(?:^|[\s/:.-])(?:test(?:s|ing)?|pytest|jest|vitest|lint|typecheck|type-check|check|build|verify|validate|tsc)(?=$|[\s/:.-])/i.test(
      check.learnedCommand.label,
    )
  );
}

export function lessonGlob(paths: readonly string[]): string | undefined {
  if (!paths.length) return;
  let parts = dirname(paths[0]!)
    .split('/')
    .filter(part => part !== '.');
  for (const path of paths.slice(1)) {
    const other = dirname(path).split('/');
    const firstDifferent = parts.findIndex((part, index) => other[index] !== part);
    if (firstDifferent >= 0) parts = parts.slice(0, firstDifferent);
  }
  const scope = parts.length ? `${parts.join('/')}/**` : '**';
  return scope.length <= 220 ? scope : undefined;
}

export const pathMatches = (glob: string, path: string): boolean => glob === '**' || path.startsWith(glob.slice(0, -2));
export const evidenceRef = (session: string, seq: number): string => `${session}:${seq}`;

export function learnedNotice(lesson: Lesson | undefined): LessonLearnedEvent | undefined {
  if (lesson?.level !== 'reminder' && lesson?.level !== 'check') return;
  return {
    type: 'lesson.learned',
    id: lesson.id,
    kind: lesson.kind,
    level: lesson.level,
    message: `💡 Cosmew learned: ${lessonExplanation(lesson)}  (/memory to view or turn off)`,
  };
}

export function scopedWrite(ledger: Ledger, glob: string, through = Infinity): number {
  return (
    ledger.writes.findLast(
      write =>
        write.seq <= through && (write.unscoped || !write.paths || write.paths.some(path => pathMatches(glob, path))),
    )?.seq ?? -Infinity
  );
}

export function hasPass(ledger: Ledger, command: string, after: number, through = Infinity): boolean {
  return ledger.checks.some(
    check =>
      check.learnedCommand?.key === command &&
      check.status === 'passed' &&
      check.startedSeq > after &&
      check.seq <= through,
  );
}

export function acceptedRequest(event: ConversationEvent | undefined): string {
  return event?.data.type === 'user.accepted' ? event.data.message.content : '';
}

function completionEvidence(turn: DurableTurn | undefined, ledger: Ledger, steered = false) {
  if (!turn || (!steered && turn.state !== 'completed')) return;
  const mark = turn.events.findLast(
    event => event.data.type === 'lesson.completion' && !!event.data.steered === steered,
  );
  const open = turn.events[0]?.seq;
  if (mark?.data.type !== 'lesson.completion' || open === undefined) return;
  const glob = lessonGlob(
    ledger.writes.filter(write => write.seq >= open && write.seq < mark.seq).flatMap(write => write.paths ?? []),
  );
  if (!glob) return;
  const editedAt = scopedWrite(ledger, glob, mark.seq);
  const request = acceptedRequest(turn.events[0]);
  const known = ledger.checks.filter(
    check =>
      check.seq < mark.seq &&
      (plausibleCheck(check) || (check.learnedCommand && request.includes(check.command))) &&
      (check.seq >= open || request.includes(check.command)),
  );
  return {mark, glob, editedAt, known, request, requested: mark.data.verificationRequested};
}

/** The next typed check can substantiate a correction. A later message alone is never classified. */
function detectFollowUp(
  session: string,
  prior: DurableTurn | undefined,
  current: DurableTurn,
  ledger: Ledger,
  requireKnown = false,
): {key: string; event: MistakeEvent} | undefined {
  const evidence = completionEvidence(prior, ledger);
  const opened = current.events[0];
  if (!evidence || !opened) return;
  return failedCorrection(session, evidence, opened, opened.seq, ledger, requireKnown);
}

export function detectEarlierCompletion(
  session: string,
  recovery: RecoveredConversation,
  turnIndex: number,
  ledger: Ledger,
) {
  const current = recovery.turns[turnIndex];
  if (!current) return;
  // The immediately following turn can establish the check from a generic verification request.
  // Earlier claims require a matching recorded or explicitly named command to avoid unrelated checks.
  for (let index = turnIndex - 1; index >= Math.max(0, turnIndex - 8); index--) {
    const detection = detectFollowUp(session, recovery.turns[index], current, ledger, index < turnIndex - 1);
    if (detection) return detection;
  }
}

/** An accepted steer can substantiate a correction once it was delivered and the next check failed. */
export function detectSteeredCorrection(session: string, turn: DurableTurn, ledger: Ledger) {
  const evidence = completionEvidence(turn, ledger, true);
  if (!evidence) return;
  const previousSample = turn.events.findLast(
    event => event.seq < evidence.mark.seq && event.data.type === 'model.requested',
  );
  const followUpSample = turn.events.find(
    event => event.seq > evidence.mark.seq && event.data.type === 'model.requested',
  );
  if (!previousSample || !followUpSample) return;
  const correction = turn.events.findLast(
    event =>
      event.data.type === 'user.steered' &&
      event.seq > previousSample.seq &&
      event.seq < followUpSample.seq &&
      ledger.requirements.some(item => item.seq === event.seq && item.status === 'active'),
  );
  if (!correction) return;
  return failedCorrection(session, evidence, correction, followUpSample.seq, ledger);
}

function failedCorrection(
  session: string,
  evidence: NonNullable<ReturnType<typeof completionEvidence>>,
  opened: ConversationEvent,
  checkAfter: number,
  ledger: Ledger,
  requireKnown = false,
): {key: string; event: MistakeEvent} | undefined {
  if (scopedWrite(ledger, evidence.glob) > evidence.editedAt) return;
  const matches = (check: Check) =>
    check.learnedCommand &&
    (evidence.known.some(known => known.learnedCommand?.key === check.learnedCommand?.key) ||
      (evidence.requested && ((!requireKnown && plausibleCheck(check)) || evidence.request.includes(check.command))));
  const check = ledger.checks.find(
    item =>
      item.seq >= checkAfter &&
      item.startedSeq > evidence.editedAt &&
      (item.status === 'passed' || item.status === 'failed') &&
      matches(item),
  );
  const command = check?.learnedCommand;
  if (check?.status !== 'failed' || !command || hasPass(ledger, command.key, evidence.editedAt, check.seq - 1)) return;
  const userShell = acceptedRequest(opened).startsWith('!');
  return {
    key: evidenceRef(session, evidence.mark.seq),
    event: {
      kind: userShell ? 'claimed-done-without-check' : 'user-correction',
      scope: {kind: 'path', glob: evidence.glob},
      checkCommand: command,
      evidenceRefs: [
        evidenceRef(session, evidence.editedAt),
        evidenceRef(session, evidence.mark.seq),
        evidenceRef(session, opened.seq),
        evidenceRef(session, check.seq),
      ],
      at: check.at,
    },
  };
}

/** Explicit user shell mode journals checks without going through a model turn. */
export function learnFromUserShell(
  lessons: LessonsPort,
  session: string,
  recovery: RecoveredConversation,
): LessonLearnedEvent | undefined {
  const detection = detectEarlierCompletion(
    session,
    recovery,
    recovery.turns.length - 1,
    deriveContinuationLedger(recovery),
  );
  return detection && learnedNotice(lessons.detect(detection.key, detection.event));
}

/** Called only after the user's explicit one-step undo successfully published its fork. */
export function learnFromUndo(
  lessons: LessonsPort,
  session: string,
  recovery: RecoveredConversation,
  userRevision: number,
  checkpoint: string,
): LessonLearnedEvent | undefined {
  const ledger = deriveContinuationLedger(recovery);
  const evidence = completionEvidence(
    recovery.turns.find(turn => turn.userRevision === userRevision),
    ledger,
  );
  if (!evidence) return;
  const check = evidence.known.findLast(
    item =>
      (item.status === 'failed' || item.status === 'passed') &&
      item.learnedCommand &&
      !hasPass(ledger, item.learnedCommand.key, evidence.editedAt, evidence.mark.seq),
  );
  if (!check && !evidence.requested) return;
  if (
    !check &&
    evidence.known.some(
      item => item.learnedCommand && hasPass(ledger, item.learnedCommand.key, evidence.editedAt, evidence.mark.seq),
    )
  )
    return;
  return learnedNotice(
    lessons.detect(`${evidenceRef(session, evidence.mark.seq)}:undo`, {
      kind: 'user-correction',
      scope: {kind: 'path', glob: evidence.glob},
      checkCommand: check?.learnedCommand,
      evidenceRefs: [evidenceRef(session, evidence.mark.seq), checkpoint],
      at: new Date().toISOString(),
      undo: true,
    }),
  );
}
