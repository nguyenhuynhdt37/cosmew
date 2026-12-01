import type {Database} from 'bun:sqlite';
import {FutrynError, goalStateSchema, type GoalState, type GoalStorePort} from '@cosmew/contracts';

export class SqliteGoalStore implements GoalStorePort {
  constructor(
    private readonly db: Database,
    private readonly ownerPid = process.pid,
  ) {}

  getGoal(sessionId: string): GoalState | null {
    try {
      const state = this.readGoal(sessionId);
      if (!this.needsRestartPause(state)) return state;

      // Reread with the write lock held so a concurrent update or clear cannot be overwritten.
      const pauseAfterRestart = this.db.transaction(() => {
        const latest = this.readGoal(sessionId);
        if (!this.needsRestartPause(latest)) return latest;
        const paused: GoalState = {
          ...latest,
          status: 'paused',
          stopReason: 'Paused after restart; run /goal resume to continue.',
          updatedAt: new Date().toISOString(),
          ownerPid: undefined,
        };
        this.saveGoal(paused);
        return paused;
      });
      return pauseAfterRestart.immediate();
    } catch {
      throw new FutrynError('STORAGE');
    }
  }

  saveGoal(state: GoalState): void {
    const parsed = goalStateSchema.safeParse(state);
    if (!parsed.success) throw new FutrynError('STORAGE');
    const {sessionId, updatedAt} = parsed.data;
    try {
      this.db.run(
        `INSERT INTO session_goals (conversation, data, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(conversation) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
        [sessionId, JSON.stringify(parsed.data), updatedAt],
      );
    } catch {
      throw new FutrynError('STORAGE');
    }
  }

  deleteGoal(sessionId: string): void {
    try {
      this.db.run('DELETE FROM session_goals WHERE conversation = ?', [sessionId]);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }

  private readGoal(sessionId: string): GoalState | null {
    const row = this.db
      .query<{data: string}, [string]>('SELECT data FROM session_goals WHERE conversation = ?')
      .get(sessionId);
    if (!row) return null;
    const state = goalStateSchema.parse(JSON.parse(row.data));
    if (state.sessionId !== sessionId) throw new FutrynError('STORAGE');
    return state;
  }

  private needsRestartPause(state: GoalState | null): state is GoalState & {status: 'active'; ownerPid: number} {
    return state?.status === 'active' && state.ownerPid !== undefined && state.ownerPid !== this.ownerPid;
  }
}
