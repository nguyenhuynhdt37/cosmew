import type {Database} from 'bun:sqlite';
import type {CheckpointFile, CheckpointRecord, CheckpointView, Message} from '@cosmew/contracts';
import {
  beginCheckpoint,
  captureCheckpointChanges,
  computeSessionDiffBaseline,
  listCheckpointViews,
  markCheckpointField,
  readWorkspaceDiffSnapshot,
  recordRewindEvent,
  saveWorkspaceDiffSnapshot,
} from './capture';
import {
  abandonRestoreSnapshot,
  acceptsRedoChanges,
  assertNoLiveRestore,
  buildRestoration,
  clearRedoSnapshots,
  dropRedoSnapshot,
  findUndoTarget,
  invalidateRedoSnapshots,
  isRedoInvalidated,
  publishUndoSnapshot,
  readRedoSnapshot,
  releaseRedoSnapshot,
  stageRedoSnapshot,
  stageUndoSnapshot,
} from './restore';
import {
  getCheckpointRecord,
  type CheckpointContext,
  type RedoPayload,
  type RedoSnapshot,
  type TurnCheckpoint,
} from './types';

export type {RedoSnapshot};

/** Metadata và preimage checkpoint của turn; các thao tác ghi bền vững thuộc riêng tầng persistence. */
export class CheckpointStore {
  private readonly ctx: CheckpointContext;

  constructor(
    private readonly db: Database,
    redact: (text: string) => string = text => text,
  ) {
    this.ctx = {db, redact};
  }

  begin(sessionId: string, workspace: string, prompt: string, messages: Message[], startRevision?: number): string {
    return beginCheckpoint(this.ctx, sessionId, workspace, prompt, messages, startRevision);
  }

  recordRewind(checkpointId: string, sessionId: string, targetSessionId: string, scope: string): void {
    recordRewindEvent(this.db, checkpointId, sessionId, targetSessionId, scope);
  }

  get(id: string): TurnCheckpoint | undefined {
    return getCheckpointRecord(this.db, id);
  }

  list(sessionId: string, workspace: string): CheckpointView[] {
    return listCheckpointViews(this.db, sessionId, workspace);
  }

  /** Các preimage sớm nhất còn giữ; checkpoint bị bỏ sót sẽ fail closed thay vì âm thầm đổi gốc. */
  sessionDiffBaseline(
    sessionId: string,
    workspace: string,
  ): {files: {path: string; before: string | null}[]; reason?: string} {
    return computeSessionDiffBaseline(this.db, sessionId, workspace);
  }

  workspaceDiffSnapshot(
    sessionId: string,
    workspace: string,
  ): {files: {path: string; before: string | null}[]; reason?: string} | undefined {
    return readWorkspaceDiffSnapshot(this.ctx, sessionId, workspace);
  }

  saveWorkspaceDiffSnapshot(
    id: string,
    snapshot: {files: {path: string; before: string | null}[]; reason?: string},
  ): void {
    saveWorkspaceDiffSnapshot(this.ctx, id, snapshot);
  }

  /** Lưu bền vững trạng thái hậu kỳ vọng trước khi bản vá ghi xuống đĩa. Sự cố đột ngột không làm mất preimage. */
  capture(id: string, changes: CheckpointFile[]): void {
    captureCheckpointChanges(this.ctx, id, changes);
  }

  complete(id: string): void {
    markCheckpointField(this.db, id, 'completed');
  }

  markUntrackedEffects(id: string): void {
    markCheckpointField(this.db, id, 'untrackedEffects');
  }

  /** Nhánh fork chỉ kế thừa các checkpoint trước turn đã tạo ra nó. */
  undoTarget(
    sessionId: string,
    workspace: string,
    completedLegacy: (record: TurnCheckpoint) => boolean,
  ): TurnCheckpoint | undefined {
    return findUndoTarget(this.db, sessionId, workspace, completedLegacy);
  }

  acceptsRedo(changes: CheckpointFile[]): boolean {
    return acceptsRedoChanges(this.ctx, changes);
  }

  /** Các tiến trình dùng chung cơ sở dữ liệu workspace riêng tư này phải chờ quá trình khôi phục đang chạy xong. */
  assertNoLiveRestore(workspace: string): void {
    assertNoLiveRestore(this.db, workspace);
  }

  clearRedo(workspace: string): void {
    clearRedoSnapshots(this.db, workspace);
  }

  invalidateRedo(workspace: string): void {
    invalidateRedoSnapshots(this.db, workspace);
  }

  redoInvalidated(workspace: string, sessionId: string): boolean {
    return isRedoInvalidated(this.db, workspace, sessionId);
  }

  redoSnapshot(workspace: string, sessionId: string): RedoSnapshot | undefined {
    return readRedoSnapshot(this.db, workspace, sessionId);
  }

  /** Lưu bền vững các preimage nghịch đảo trước khi khôi phục bất kỳ tệp nào. Ý định dở dang không bao giờ được phát lại. */
  stageUndo(workspace: string, payload: RedoPayload): string {
    return stageUndoSnapshot(this.ctx, workspace, payload);
  }

  publishUndo(id: string, sessionId: string, revision: number): void {
    publishUndoSnapshot(this.db, id, sessionId, revision);
  }

  stageRedo(workspace: string, sessionId: string, id: string): boolean {
    return stageRedoSnapshot(this.db, workspace, sessionId, id);
  }

  dropRedo(id: string): void {
    dropRedoSnapshot(this.db, id);
  }

  abandonRestore(id: string): void {
    abandonRestoreSnapshot(this.db, id);
  }

  releaseRedo(id: string): void {
    releaseRedoSnapshot(this.db, id);
  }

  /** Hoàn tác checkpoint này và mọi turn sau đó của cùng session, đối chiếu với trạng thái hậu mới nhất. */
  restoration(id: string, sessionId: string, workspace: string): CheckpointRecord {
    return buildRestoration(this.db, id, sessionId, workspace);
  }
}
