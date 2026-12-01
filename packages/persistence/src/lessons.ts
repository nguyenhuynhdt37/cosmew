import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {resolve, sep} from 'node:path';
import {
  DEFAULT_LESSON_COMPLIANCE_STREAK,
  FutrynError,
  MAX_WORKSPACE_LESSONS,
  lessonStateSchema,
  type Lesson,
  type LessonAction,
  type LessonState,
  type LessonsPort,
  type MistakeEvent,
} from '@cosmew/contracts';
import {MemoryDirectory} from './memory-directory';

const FILENAME = 'state.json';
const MAX_BYTES = 192 * 1024;
const MAX_RECENT_OBSERVATIONS = 512;
type State = LessonState;
type Row = State['rows'][number];

const kindOf = (event: MistakeEvent): Lesson['kind'] =>
  event.kind === 'edit-without-fresh-read'
    ? 'freshReadBeforeEdit'
    : event.kind === 'retry-after-denial'
      ? 'stopRepeatAfterDenial'
      : 'requireSuccessfulCheckBeforeDone';
const emptyStats = (at: string): Lesson['stats'] => ({
  detections: 0,
  triggers: 0,
  complied: 0,
  violated: 0,
  lastSeen: at,
});

/** A separate private sibling of the normal memory directory, serialized by its own kernel lock. */
export class FileLessons implements LessonsPort {
  private readonly root: string;
  private readonly workspaceId: string;
  private readonly retireAfter: number;

  constructor(stateRoot: string, workspace: string, complianceStreak = DEFAULT_LESSON_COMPLIANCE_STREAK) {
    this.root = resolve(stateRoot);
    const canonical = realpathSync(workspace);
    if (this.root === canonical || this.root.startsWith(canonical + sep)) throw new FutrynError('INVALID_INPUT');
    this.workspaceId = createHash('sha256').update(canonical).digest('hex');
    this.retireAfter =
      Number.isInteger(complianceStreak) && complianceStreak >= 1 && complianceStreak <= 100
        ? complianceStreak
        : DEFAULT_LESSON_COMPLIANCE_STREAK;
  }

  list(): Lesson[] {
    return this.access(false, state => state.rows.map(row => row.lesson)) ?? [];
  }

  detect(key: string, event: MistakeEvent): Lesson | undefined {
    return this.access(true, (state, save) => {
      if (!this.accept(state, 'detect:' + key)) return;
      const kind = kindOf(event);
      const scope = JSON.stringify(event.scope);
      let row = state.rows.find(row => row.lesson.kind === kind && JSON.stringify(row.lesson.scope) === scope);
      if (!row) {
        if (state.rows.length >= MAX_WORKSPACE_LESSONS) {
          const evictable = state.rows
            .filter(row => row.lesson.level === 'candidate')
            .sort((a, b) => a.lesson.updatedAt.localeCompare(b.lesson.updatedAt))[0];
          if (!evictable) {
            save();
            return;
          }
          state.rows.splice(state.rows.indexOf(evictable), 1);
        }
        row = {
          lesson: {
            id: crypto.randomUUID(),
            kind,
            scope: event.scope,
            level: 'candidate',
            stats: emptyStats(event.at),
            evidenceRefs: [],
            createdAt: event.at,
            updatedAt: event.at,
          },
          streak: 0,
        };
        state.rows.push(row);
      }
      const {lesson} = row;
      if (lesson.level === 'dormant') {
        save();
        return;
      }
      lesson.checkCommand ??= event.checkCommand;
      lesson.evidenceRefs = [...new Set([...lesson.evidenceRefs, ...event.evidenceRefs])].slice(-8);
      lesson.stats.detections++;
      const promoted = lesson.level === 'candidate' && (lesson.stats.detections >= 2 || event.undo);
      if (promoted) lesson.level = 'reminder';
      this.touched(row, event.at);
      save();
      return promoted ? lesson : undefined;
    });
  }

  observe(id: string, key: string, outcome: 'triggered' | 'complied' | 'violated', at: string): Lesson | undefined {
    return this.access(false, (state, save) => {
      const row = state.rows.find(entry => entry.lesson.id === id);
      if (!row || (row.lesson.level !== 'reminder' && row.lesson.level !== 'check')) return;
      if (!this.accept(state, `observe:${id}:${key}`)) return;
      const {lesson} = row;
      lesson.stats.triggers++;
      if (outcome !== 'triggered') lesson.stats[outcome]++;
      row.streak = outcome === 'complied' ? row.streak + 1 : 0;
      const promoted = outcome === 'violated' && lesson.level === 'reminder';
      if (row.streak >= this.retireAfter) lesson.level = 'dormant';
      else if (promoted) lesson.level = 'check';
      this.touched(row, at);
      save();
      return promoted ? lesson : undefined;
    });
  }

  action(id: string, action: LessonAction): void {
    this.access(false, (state, save) => {
      const row = state.rows.find(entry => entry.lesson.id === id);
      if (!row) return;
      if (action === 'delete') state.rows.splice(state.rows.indexOf(row), 1);
      else {
        const at = new Date().toISOString();
        row.streak = 0;
        row.lesson.updatedAt = at;
        row.lesson.level = 'dormant';
        if (action === 'reset') {
          row.lesson.id = crypto.randomUUID();
          row.lesson.level = 'candidate';
          row.lesson.stats = emptyStats(at);
          row.lesson.evidenceRefs = [];
          delete row.lesson.checkCommand;
        }
      }
      save();
    });
  }

  private touched(row: Row, at: string): void {
    const latest = at > row.lesson.updatedAt ? at : row.lesson.updatedAt;
    row.lesson.updatedAt = latest;
    row.lesson.stats.lastSeen = latest;
  }

  private accept(state: State, key: string): boolean {
    const digest = createHash('sha256').update(key).digest('hex');
    if (state.seen.includes(digest)) return false;
    state.seen.push(digest);
    if (state.seen.length > MAX_RECENT_OBSERVATIONS) state.seen.shift();
    return true;
  }

  private access<T>(create: boolean, operate: (state: State, save: () => void) => T): T | undefined {
    const directory = MemoryDirectory.open(this.root, this.workspaceId, create, 'lessons');
    if (!directory) return;
    try {
      directory.lock();
      const data = directory.read(FILENAME, MAX_BYTES);
      const state =
        data === undefined ? {version: 1 as const, rows: [], seen: []} : lessonStateSchema.parse(JSON.parse(data));
      return operate(state, () => {
        directory.names(true);
        const text = JSON.stringify(lessonStateSchema.parse(state));
        if (Buffer.byteLength(text) > MAX_BYTES) throw new FutrynError('STORAGE');
        directory.atomic(FILENAME, text);
      });
    } catch {
      throw new FutrynError('STORAGE');
    } finally {
      directory.close();
    }
  }
}
