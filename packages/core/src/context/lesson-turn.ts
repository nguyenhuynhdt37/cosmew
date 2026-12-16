import {
  isFileChangeTool,
  lessonExplanation,
  type Lesson,
  type LessonLearnedEvent,
  type LessonsPort,
  type RecoveredConversation,
} from '@cosmew/contracts';
import type {Ledger} from './continuation-ledger';
import {
  completionClaim,
  detectEarlierCompletion,
  detectSteeredCorrection,
  evidenceRef,
  explicitlyRequestsVerification,
  hasPass,
  learnedNotice,
  lessonGlob,
  pathMatches,
  scopedWrite,
} from './lesson-mistakes';

export const LESSON_HEADER = '[Lesson from past mistakes]';
const MAX_HINTS = 3;
const active = (lesson: Lesson) => lesson.level === 'reminder' || lesson.level === 'check';

/** Con trỏ bằng chứng và khuyến nghị của một turn; lỗi lưu trữ không được làm gián đoạn vòng đời tool/turn. */
export class LessonTurn {
  private cursor = 0;
  private openedAt = Infinity;
  private latest = new Map<string, Lesson>();
  private pending = new Set<string>();
  private shown = new Set<string>();
  private denials = new Map<string, {seq: number; at: string; ids: string[]; repeated: boolean}>();
  private didDetectFollowUp = false;
  private steeredDetection?: string;
  private correctionIds: string[] = [];
  private notices: LessonLearnedEvent[] = [];
  private lastRead = new Map<string, number>();
  private verificationRequested = false;

  constructor(
    private readonly port: () => LessonsPort | undefined,
    private readonly session: string,
    private readonly turn: string,
  ) {}

  update(recovery: RecoveredConversation, ledger: Ledger): void {
    this.withStore(lessons => {
      const turnIndex = recovery.turns.findIndex(turn => turn.id === this.turn);
      const current = recovery.turns[turnIndex];
      if (!current) return;
      this.openedAt = current.events[0]?.seq ?? Infinity;
      this.reload(lessons);
      if (!this.didDetectFollowUp) {
        const detection = detectEarlierCompletion(this.session, recovery, turnIndex, ledger);
        if (detection) {
          this.notice(lessons.detect(detection.key, detection.event));
          this.didDetectFollowUp = true;
          this.reload(lessons);
        }
      }
      const recentRequest = ledger.requirements.findLast(item => item.seq >= this.openedAt && item.status === 'active');
      this.verificationRequested = recentRequest !== undefined && explicitlyRequestsVerification(recentRequest.text);
      const steered = detectSteeredCorrection(this.session, current, ledger);
      if (steered && steered.key !== this.steeredDetection) {
        this.notice(lessons.detect(steered.key, steered.event));
        this.steeredDetection = steered.key;
        this.reload(lessons);
      }
      const newEvents = current.events.filter(event => event.seq > this.cursor);
      for (const {seq, at, data} of newEvents) {
        this.cursor = seq;
        if (data.type !== 'tool.result') continue;
        const {result} = data;
        const metadata = result.lessonEvidence;
        if (!metadata) continue;
        const {identity, paths = [], changedPaths = []} = metadata;
        if (result.name === 'read' && result.status === 'ok') for (const path of paths) this.lastRead.set(path, seq);
        const matching = [...this.latest.values()].filter(lesson => {
          const scope = lesson.scope;
          if (scope.kind === 'identity') return scope.key === identity;
          return (
            (isFileChangeTool(result.name) && paths.some(path => pathMatches(scope.glob, path))) ||
            (identity !== undefined && lesson.checkCommand?.key === identity)
          );
        });
        if (identity) {
          const old = this.denials.get(identity);
          const denyLessons = matching.filter(lesson => lesson.kind === 'stopRepeatAfterDenial');
          if (old && !old.repeated) {
            old.repeated = true;
            const ref = evidenceRef(this.session, old.seq);
            for (const id of old.ids) this.observe(lessons, id, ref, 'violated', at);
            this.notice(
              lessons.detect(ref, {
                kind: 'retry-after-denial',
                scope: {kind: 'identity', key: identity, tool: result.name},
                evidenceRefs: [ref, evidenceRef(this.session, seq)],
                at,
              }),
            );
          } else if (!old && result.status === 'denied') {
            this.denials.set(identity, {seq, at, ids: denyLessons.map(lesson => lesson.id), repeated: false});
            for (const lesson of denyLessons) this.pending.add(lesson.id);
          }
        }
        const fileChange = isFileChangeTool(result.name);
        const stale =
          fileChange &&
          result.status === 'error' &&
          (result.code === 'FILE_CHANGED_SINCE_READ' ||
            (result.code === 'EDIT_NO_MATCH' &&
              paths.some(
                path =>
                  this.lastRead.has(path) &&
                  ledger.writes.some(
                    write => write.seq > this.lastRead.get(path)! && write.seq < seq && write.paths?.includes(path),
                  ),
              )));
        const ref = evidenceRef(this.session, seq);
        for (const lesson of matching) {
          if (lesson.kind === 'requireSuccessfulCheckBeforeDone') this.pending.add(lesson.id);
          if (lesson.kind !== 'freshReadBeforeEdit' || !fileChange) continue;
          this.pending.add(lesson.id);
          let outcome: 'triggered' | 'complied' | 'violated' = stale ? 'violated' : 'triggered';
          if (!stale && result.status === 'ok' && changedPaths.length && lesson.scope.kind === 'path') {
            const glob = lesson.scope.glob;
            const changed = changedPaths.filter(path => pathMatches(glob, path));
            if (
              changed.length &&
              (result.name === 'edit' ||
                result.name === 'multiedit' ||
                changed.every(
                  path =>
                    (this.lastRead.get(path) ?? -Infinity) >
                    (ledger.writes.findLast(write => write.seq < seq && write.paths?.includes(path))?.seq ?? -Infinity),
                ))
            )
              outcome = 'complied';
          }
          this.observe(lessons, lesson.id, ref, outcome, at);
        }
        const glob = stale ? lessonGlob(paths) : undefined;
        if (glob)
          this.notice(
            lessons.detect(ref, {
              kind: 'edit-without-fresh-read',
              scope: {kind: 'path', glob},
              evidenceRefs: [ref],
              at,
            }),
          );
      }
      if (newEvents.some(event => event.data.type === 'tool.result')) this.reload(lessons);
    });
  }

  /** Dispatcher đã cấp quyền cho lời gọi đang quan sát; prompt tiếp theo sớm nhất là sau kết quả của nó. */
  hints(plannedPaths: readonly string[]): {text: string; ids: string[]} | undefined {
    for (const lesson of this.latest.values()) {
      const scope = lesson.scope;
      if (scope.kind === 'path' && plannedPaths.some(path => pathMatches(scope.glob, path)))
        this.pending.add(lesson.id);
    }
    const selected = [...this.pending]
      .flatMap(id => this.latest.get(id) ?? [])
      .filter(lesson => !this.shown.has(lesson.id))
      .slice(0, MAX_HINTS);
    if (selected.length)
      return {
        text: selected.map(lesson => `${LESSON_HEADER} ${lessonExplanation(lesson)}`).join('\n'),
        ids: selected.map(lesson => lesson.id),
      };
  }

  /** Tín hiệu chỉ đọc để xếp hạng bước kiểm tra; nội dung và lệnh bài học không cấp bất kỳ quyền nào. */
  verificationSignals(paths: readonly string[], commands: readonly string[]): Lesson['kind'][] {
    return [
      ...new Set(
        [...this.latest.values()].flatMap(lesson => {
          const scope = lesson.scope;
          return (scope.kind === 'path' && paths.some(path => pathMatches(scope.glob, path))) ||
            (lesson.checkCommand && commands.includes(lesson.checkCommand.label))
            ? [lesson.kind]
            : [];
        }),
      ),
    ];
  }

  markShown(ids: string[]): void {
    for (const id of ids) this.shown.add(id);
  }

  hasActiveCorrection(): boolean {
    return this.correctionIds.some(id => this.latest.has(id));
  }

  steeredClaim(text: string, ledger: Ledger): boolean | undefined {
    return this.withStore(() =>
      completionClaim(text) && ledger.writes.some(write => write.seq >= this.openedAt && write.paths?.length)
        ? this.verificationRequested
        : undefined,
    );
  }

  finish(
    text: string,
    ledger: Ledger,
    canContinue: boolean,
    taskPaths: readonly string[],
  ): {correction?: string; suffix?: string; claim?: boolean} {
    return (
      this.withStore(lessons => {
        this.reload(lessons);
        const claim = completionClaim(text);
        const scopeWrites = ledger.writes.filter(write => write.seq >= this.openedAt && write.paths?.length);
        const at = new Date().toISOString();
        const blocked = new Map<string, Lesson>();
        for (const lesson of this.latest.values()) {
          if (
            lesson.kind !== 'requireSuccessfulCheckBeforeDone' ||
            lesson.scope.kind !== 'path' ||
            !lesson.checkCommand
          )
            continue;
          const glob = lesson.scope.glob;
          const latestEdit = scopedWrite(ledger, glob);
          const matchesCurrentEdit = scopeWrites.some(write => write.paths!.some(path => pathMatches(glob, path)));
          const continuesTrackedEdit = taskPaths.some(
            path => pathMatches(glob, path) && ledger.writes.some(write => write.paths?.includes(path)),
          );
          const observed = latestEdit !== -Infinity && (matchesCurrentEdit || continuesTrackedEdit);
          if (!observed) {
            if (this.shown.has(lesson.id)) this.observe(lessons, lesson.id, `${this.turn}:check`, 'triggered', at);
            continue;
          }
          const passed = hasPass(ledger, lesson.checkCommand.key, latestEdit);
          const correcting = this.correctionIds.includes(lesson.id);
          if (claim || correcting || passed) {
            const observation = passed ? 'complied' : 'violated';
            const promoted = this.observe(lessons, lesson.id, `${this.turn}:check`, observation, at);
            if (!passed && (lesson.level === 'check' || promoted?.level === 'check')) blocked.set(lesson.id, lesson);
          } else if (this.shown.has(lesson.id)) this.observe(lessons, lesson.id, `${this.turn}:check`, 'triggered', at);
        }
        const missing = [...new Set([...blocked.values()].map(lesson => lesson.checkCommand!.label))].slice(
          0,
          MAX_HINTS,
        );
        if (missing.length && !this.correctionIds.length && canContinue) {
          this.correctionIds = [...blocked.keys()];
          return {
            correction: missing
              .map(
                label =>
                  `${LESSON_HEADER} Missing a successful result for ${label} since the last change. Verify through the normal tool permissions or report the missing check.`,
              )
              .join('\n'),
          };
        }
        for (const denial of this.denials.values()) {
          if (!denial.repeated)
            for (const id of denial.ids)
              this.observe(lessons, id, evidenceRef(this.session, denial.seq), 'complied', denial.at);
        }
        return {
          ...(claim && scopeWrites.length ? {claim: this.verificationRequested} : {}),
          ...(missing.length
            ? {
                suffix:
                  '\n\n' +
                  missing.map(label => `Not verified: ${label} has not passed since the last change.`).join('\n'),
              }
            : {}),
        };
      }) ?? {}
    );
  }

  drainNotices(): LessonLearnedEvent[] {
    return this.notices.splice(0);
  }

  private reload(store: LessonsPort): void {
    this.latest = new Map(
      store
        .list()
        .filter(active)
        .map(lesson => [lesson.id, lesson]),
    );
  }

  private observe(store: LessonsPort, ...event: Parameters<LessonsPort['observe']>): Lesson | undefined {
    try {
      const promoted = store.observe(...event);
      this.notice(promoted);
      return promoted;
    } catch {
      // Thao tác ghi bộ đếm không được ghi đè kiểm tra đã nạp sẵn từ kho lưu trữ riêng.
    }
  }

  private notice(lesson: Lesson | undefined): void {
    const notice = learnedNotice(lesson);
    if (notice) this.notices.push(notice);
  }

  private withStore<T>(run: (store: LessonsPort) => T): T | undefined {
    try {
      const store = this.port();
      if (store) return run(store);
    } catch {
      // Bài học là trạng thái khuyến nghị của người dùng; kho lưu trữ hỏng hay bận không làm lỗi tác vụ đã xong.
    }
    this.latest.clear();
  }
}
