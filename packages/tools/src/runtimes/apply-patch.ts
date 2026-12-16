import type {CheckpointFile} from '@cosmew/contracts';
import {SecureFiles, type WriteTarget} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../context/types';
import {PatchError, unifiedDiff, updateFile, type PatchOperation} from '../patch/parser';
import {
  buildPatchPlan,
  caseOnlyMove,
  changeId,
  checkLocatedTargets,
  checkProtectedWriteTargets,
  isReadOnlyWriteMode,
  linkCaseMoveSnapshot,
  locateMoveTarget,
  locateWritePath,
  needsPreReadWriteAuth,
  singlePathRuleDecision,
  targetReadDecisionForWrite,
  writeRuleForTarget,
  type DeferredPatchPlan,
  type PatchChange,
  type PatchPlan,
} from './apply-patch-policy';
import {
  applyPatchPlan,
  changedPatchFiles,
  checkpointFileFromChange,
  revalidatePatchPlan,
  verifyRestorePlan,
} from './apply-patch-restore';

export {
  isReadOnlyWriteMode,
  needsPreReadWriteAuth,
  singlePathRuleDecision,
  targetReadDecisionForWrite,
  writeRuleForTarget,
  type DeferredPatchPlan,
  type PatchChange,
  type PatchPlan,
};

export class ApplyPatchRuntime {
  constructor(private readonly options: ToolDispatcherOptions) {}

  available(): boolean {
    return SecureFiles.available();
  }

  locateOperations(operations: PatchOperation[]): {
    located: Map<string, WriteTarget>;
    targets: WriteTarget[];
    caseMoves: Map<string, string>;
  } {
    const located = new Map<string, WriteTarget>();
    const targets: WriteTarget[] = [];
    const caseMoves = new Map<string, string>();
    for (const op of operations) {
      const source = locateWritePath(this.options, op.path);
      targets.push(source);
      located.set(op.path, source);
      if (op.kind !== 'update' || !op.move) continue;
      const destination = locateMoveTarget(this.options, source, op.path, op.move);
      targets.push(destination);
      located.set(op.move, destination);
      if (caseOnlyMove(source, destination)) caseMoves.set(destination.key, source.key);
    }
    return {located, targets, caseMoves};
  }

  /** Kiểm tra cứng đường dẫn được bảo vệ / rule deny mà không đọc nội dung file. */
  checkProtectedTargets(targets: readonly WriteTarget[]): void {
    checkProtectedWriteTargets(this.options, targets);
  }

  checkTargets(targets: WriteTarget[], caseMoves: ReadonlyMap<string, string> = new Map()): void {
    checkLocatedTargets(this.options, targets, caseMoves);
  }

  /** Tạo kế hoạch tiền cấp quyền, không đọc nội dung đích từ đĩa cho đến khi được duyệt. */
  createDeferredPlan(
    targets: WriteTarget[],
    diff: string,
    scopeKey: string,
    materialize: () => PatchPlan,
    lessonPaths?: string[],
  ): PatchPlan {
    const files = new SecureFiles(this.options.workspace);
    const changes: PatchChange[] = targets.map(target => ({
      snapshot: {
        path: target.relative,
        ...(target.base !== this.options.workspace.root ? {base: target.base} : {}),
        ...(target.key !== target.relative ? {identity: target.key} : {}),
        content: null,
        hash: null,
        dev: null,
        ino: null,
        mode: 0o644 & ~process.umask(),
        parents: [],
      },
      after: null,
      diff: '',
      action: 'update',
    }));
    return {
      files,
      changes,
      diff,
      scopeKey,
      deferred: {targets, ...(lessonPaths ? {lessonPaths} : {}), materialize},
    };
  }

  verify(operations: PatchOperation[]): PatchPlan {
    const files = new SecureFiles(this.options.workspace);
    const changes: PatchChange[] = [];
    // Xác thực mọi đích thao tác trước khi khử trùng lặp bản đồ tra cứu. Đường dẫn
    // trùng lặp trong cùng một patch phải bị từ chối trước khi xin duyệt; nếu không,
    // hai thao tác có thể snapshot cùng một file và tạo kế hoạch ghi đè ngầm lên nhau.
    const {located, targets: locatedTargets, caseMoves} = this.locateOperations(operations);
    checkLocatedTargets(this.options, locatedTargets, caseMoves);
    const take = (path: string, exactName?: true) => {
      const target = located.get(path)!;
      const snapshot = files.snapshot(target.relative, target.base, exactName);
      if (target.key !== snapshot.path) snapshot.identity = target.key;
      return {target, snapshot};
    };
    const change = (path: string, after: string | null, expected: 'existing' | 'new', exactName?: true) => {
      const {target, snapshot} = take(path, exactName);
      if ((expected === 'new') !== (snapshot.content === null))
        throw new PatchError(
          'PATCH_MISMATCH',
          expected === 'new'
            ? `A destination already exists. (${target.key})`
            : `A patch source does not exist. (${target.key})`,
        );
      const result: PatchChange = {
        snapshot,
        after,
        diff: unifiedDiff(target.key, snapshot.content, after),
        action: expected === 'new' ? 'add' : after === null ? 'delete' : 'update',
      };
      changes.push(result);
      return result;
    };
    for (const op of operations) {
      if (op.kind === 'add') change(op.path, op.content, 'new');
      else if (op.kind === 'delete') change(op.path, null, 'existing');
      else {
        const caseMove = op.move && caseOnlyMove(located.get(op.path)!, located.get(op.move)!) ? true : undefined;
        const {target, snapshot: before} = take(op.path, caseMove);
        if (before.content === null)
          throw new PatchError('PATCH_MISMATCH', `A patch source does not exist. (${target.key})`);
        const after = updateFile(before.content, op.chunks, target.key);
        if (op.move) {
          const destination = change(op.move, after, 'new', caseMove);
          destination.moveFrom = before;
          destination.mode = before.mode;
          destination.diff = `new file mode ${(0o100000 | before.mode).toString(8)}\n` + destination.diff;
          const removal: PatchChange = {
            snapshot: before,
            after: null,
            diff: unifiedDiff(target.key, before.content, null),
            action: 'delete',
          };
          changes.push(removal);
          if (caseMove) linkCaseMoveSnapshot(files, destination, removal);
        } else {
          changes.push({
            snapshot: before,
            after,
            diff: unifiedDiff(target.key, before.content, after),
            action: 'update',
          });
        }
      }
    }
    return buildPatchPlan(this.options, files, changes);
  }

  /**
   * Lập kế hoạch thay thế toàn bộ nội dung một file (cho tool edit và write, ADR 0038). `next` nhận
   * nội dung hiện tại (null nếu file chưa tồn tại) và trả về nội dung mới hoặc ném
   * PatchError. Áp dụng cùng policy đường dẫn, snapshot, diff duyệt và xác thực lại như apply_patch.
   */
  verifyFile(path: string, next: (before: string | null) => string): PatchPlan {
    const target = locateWritePath(this.options, path);
    checkLocatedTargets(this.options, [target]);
    const files = new SecureFiles(this.options.workspace);
    const snapshot = files.snapshot(target.relative, target.base);
    if (target.key !== snapshot.path) snapshot.identity = target.key;
    const after = next(snapshot.content);
    return buildPatchPlan(this.options, files, [
      {
        snapshot,
        after,
        diff: unifiedDiff(target.key, snapshot.content, after),
        action: snapshot.content === null ? 'add' : 'update',
      },
    ]);
  }

  /**
   * Lập kế hoạch thay toàn bộ nội dung nhiều file cùng lúc (LSP rename, ADR 0043): một lần duyệt với
   * diff đầy đủ, áp dụng cùng policy đường dẫn, snapshot và xác thực lại như apply_patch.
   */
  verifyFiles(paths: string[], next: (path: string, before: string) => string): PatchPlan {
    const located = paths.map(path => locateWritePath(this.options, path));
    checkLocatedTargets(this.options, located);
    const files = new SecureFiles(this.options.workspace);
    return buildPatchPlan(
      this.options,
      files,
      located.map(target => {
        const snapshot = files.snapshot(target.relative, target.base);
        if (target.key !== snapshot.path) snapshot.identity = target.key;
        if (snapshot.content === null) throw new PatchError('PATCH_MISMATCH', `${target.key} does not exist.`);
        const after = next(target.key, snapshot.content);
        return {snapshot, after, diff: unifiedDiff(target.key, snapshot.content, after), action: 'update' as const};
      }),
    );
  }

  /** Các bản gốc (preimage) đáng tin dùng cùng kiểm tra đường dẫn bảo vệ, snapshot và duyệt như mọi thao tác sửa. */
  verifyRestore(entries: CheckpointFile[], trustedRootsOnly = false): PatchPlan {
    return verifyRestorePlan(this.options, entries, trustedRootsOnly);
  }

  /** Chỉ hoàn tác các lượt ghi thực tế, dùng đúng các snapshot mà dispatcher đã duyệt. */
  inverse(plan: PatchPlan): CheckpointFile[] {
    return changedPatchFiles(plan).map(c => checkpointFileFromChange(this.options, c, {additions: 0, deletions: 0}));
  }

  /** Cập nhật cùng đối tượng kế hoạch mà các file handler nắm giữ, bảo toàn các preimage đã xác minh. */
  replaceContent(change: PatchChange, after: string): void {
    const diff = unifiedDiff(changeId(change.snapshot), change.snapshot.content, after);
    change.diff =
      change.action === 'add' && change.mode !== undefined
        ? `new file mode ${(0o100000 | change.mode).toString(8)}\n${diff}`
        : diff;
    change.after = after;
    change.formatted = true;
  }

  refreshPlan(plan: PatchPlan): void {
    const updated = buildPatchPlan(this.options, plan.files, plan.changes);
    plan.diff = updated.diff;
    plan.scopeKey = updated.scopeKey;
  }

  revalidate(plan: PatchPlan): void {
    revalidatePatchPlan(this.options, plan);
  }

  apply(plan: PatchPlan, signal?: AbortSignal, restore?: {beforeWrite?: () => boolean}): ToolOutput {
    return applyPatchPlan(this.options, plan, signal, restore);
  }
}
