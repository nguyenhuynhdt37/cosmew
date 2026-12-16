import {join} from 'node:path';
import type {CheckpointFile} from '@cosmew/contracts';
import {evaluateWrite, isSecretFile} from '@cosmew/security';
import {SecureFiles, WriteBoundaryError, contentHash, locateWriteTarget} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../context/types';
import {PatchError, unifiedDiff} from '../patch/parser';
import {additionalDirectories, outsideWorkingDirectories} from '../working-roots';
import {
  buildPatchPlan,
  caseOnlyMove,
  caseOnlyNames,
  changeId,
  checkLocatedTargets,
  lineCounts,
  linkCaseMoveSnapshot,
  locateMoveTarget,
  locateWritePath,
  secretChange,
  writeRuleForTarget,
  type PatchChange,
  type PatchPlan,
} from './apply-patch-policy';

export function changedPatchFiles(plan: PatchPlan): PatchChange[] {
  return plan.changes.filter(
    c => c.snapshot.content !== c.after || (c.after !== null && c.mode !== undefined && c.snapshot.mode !== c.mode),
  );
}

export function checkpointFileFromChange(
  options: ToolDispatcherOptions,
  change: PatchChange,
  counts: {additions: number; deletions: number},
): CheckpointFile {
  return {
    path: changeId(change.snapshot),
    root: change.snapshot.base ?? options.workspace.root,
    ...(secretChange(change) ? {unrestorable: 'secret-file' as const} : {before: change.snapshot.content}),
    beforeMode: change.snapshot.mode,
    afterHash: change.after === null ? null : contentHash(change.after),
    afterMode: change.after === null ? null : (change.mode ?? change.snapshot.mode),
    ...counts,
  };
}

/** Các bản gốc (preimage) đáng tin dùng cùng kiểm tra đường dẫn bảo vệ, snapshot và duyệt như mọi thao tác sửa. */
export function verifyRestorePlan(
  options: ToolDispatcherOptions,
  entries: CheckpointFile[],
  trustedRootsOnly = false,
): PatchPlan {
  const targets = entries.map(entry => {
    if (entry.unrestorable === 'secret-file' || isSecretFile(entry.path))
      throw new PatchError('SECRET_FILE_NOT_RESTORABLE', 'Secret files have no restorable checkpoint contents.');
    if (entry.before === undefined) throw new PatchError('CHECKPOINT_CONFLICT', 'Checkpoint preimage is missing.');
    if (!trustedRootsOnly) return locateWritePath(options, entry.path);
    const target = locateWriteTarget(options.workspace, entry.path, additionalDirectories(options));
    if (
      (target.key !== entry.path && target.key.toLowerCase() !== entry.path.toLowerCase()) ||
      target.base !== (entry.root ?? options.workspace.root)
    )
      throw new WriteBoundaryError('OUTSIDE_WORKSPACE');
    return target;
  });
  const caseMoves = new Map<string, string>();
  for (const [index, entry] of entries.entries()) {
    if (entry.before === null || entry.afterHash !== null) continue;
    const sourceIndex = entries.findIndex(
      other => other.before === null && other.afterHash !== null && caseOnlyNames(other.path, entry.path),
    );
    if (sourceIndex === -1) continue;
    const source = targets[sourceIndex]!;
    const destination = locateMoveTarget(options, source, entries[sourceIndex]!.path, entry.path);
    if (!caseOnlyMove(source, destination)) continue;
    if (trustedRootsOnly && destination.base !== targets[index]!.base)
      throw new WriteBoundaryError('OUTSIDE_WORKSPACE');
    targets[index] = destination;
    caseMoves.set(destination.key, source.key);
  }
  if (trustedRootsOnly) {
    for (const [index, entry] of entries.entries()) {
      if (targets[index]!.key !== entry.path) throw new WriteBoundaryError('OUTSIDE_WORKSPACE');
    }
  }
  checkLocatedTargets(options, targets, caseMoves);
  const files = new SecureFiles(options.workspace);
  const caseSources = new Set(caseMoves.values());
  const changes: PatchChange[] = targets.map((target, i) => {
    const entry = entries[i]!;
    const exactName = caseMoves.has(target.key) || caseSources.has(target.key) ? true : undefined;
    const snapshot = files.snapshot(target.relative, target.base, exactName);
    if (target.key !== snapshot.path) snapshot.identity = target.key;
    if (snapshot.hash !== entry.afterHash || (snapshot.content !== null && snapshot.mode !== entry.afterMode))
      throw new PatchError('CHECKPOINT_CONFLICT', `A file changed after the checkpoint. (${target.key})`);
    const before = entry.before ?? null;
    return {
      snapshot,
      after: before,
      mode: entry.beforeMode,
      diff: unifiedDiff(target.key, snapshot.content, before),
      action: snapshot.content === null ? 'add' : before === null ? 'delete' : 'update',
    };
  });
  const byPath = new Map(changes.map(change => [changeId(change.snapshot), change]));
  for (const [to, from] of caseMoves) {
    const destination = byPath.get(to)!;
    const source = byPath.get(from)!;
    linkCaseMoveSnapshot(files, destination, source);
    const sourceAt = changes.indexOf(source);
    const destinationAt = changes.indexOf(destination);
    if (sourceAt < destinationAt) {
      changes.splice(destinationAt, 1);
      changes.splice(sourceAt, 0, destination);
    }
  }
  return {...buildPatchPlan(options, files, changes), trustedRootsOnly};
}

export function revalidatePatchPlan(options: ToolDispatcherOptions, plan: PatchPlan): void {
  for (const change of plan.changes) {
    const path = change.snapshot.path;
    const base = change.snapshot.base ?? options.workspace.root;
    const absolute = join(base, path);
    if (
      plan.trustedRootsOnly &&
      locateWriteTarget(options.workspace, absolute, additionalDirectories(options)).base !== base
    )
      throw new WriteBoundaryError('OUTSIDE_WORKSPACE');
    const writable = !outsideWorkingDirectories(options, absolute);
    if (
      evaluateWrite(path, absolute, {
        stateDirectory: options.stateDirectory,
        writable,
      }).effect === 'deny'
    )
      throw new WriteBoundaryError('PROTECTED_PATH');
    if (writeRuleForTarget(options, change.snapshot.identity ?? path, absolute) === 'deny')
      throw new WriteBoundaryError('PROTECTED_PATH');
    plan.files.revalidate(change.snapshot);
  }
}

export function applyPatchPlan(
  options: ToolDispatcherOptions,
  plan: PatchPlan,
  signal?: AbortSignal,
  restore?: {beforeWrite?: () => boolean},
): ToolOutput {
  const applied: ({path: string} & Record<string, unknown>)[] = [];
  const completed = new Set<string>();
  const record = (change: PatchChange) => {
    const id = changeId(change.snapshot);
    applied.push({
      path: id,
      action: change.action,
      beforeMode: change.snapshot.content === null ? null : change.snapshot.mode,
      afterMode: change.after === null ? null : (change.mode ?? change.snapshot.mode),
      beforeHash: change.snapshot.hash,
      afterHash: change.after === null ? null : contentHash(change.after),
      ...(change.formatted || secretChange(change) ? lineCounts(change.diff) : {diff: change.diff}),
    });
  };
  let code: string | undefined;
  try {
    revalidatePatchPlan(options, plan);
    if (restore) {
      if (restore.beforeWrite && !restore.beforeWrite())
        throw new PatchError('CHECKPOINT_CONFLICT', 'The history position or snapshot changed.');
      revalidatePatchPlan(options, plan);
    } else {
      const changes = changedPatchFiles(plan);
      if (changes.length)
        options.checkpoints?.capture(changes.map(c => checkpointFileFromChange(options, c, lineCounts(c.diff))));
    }
    for (const change of plan.changes) {
      const id = changeId(change.snapshot);
      if (completed.has(id)) continue;
      if (signal?.aborted) throw new PatchError('CANCELLED', 'Patch cancelled.');
      if (change.recaseFrom) {
        const old = change.recaseFrom;
        const moved = plan.files.recase(old.snapshot, change.snapshot);
        completed.add(changeId(old.snapshot));
        try {
          if (moved.content !== change.after || moved.mode !== (change.mode ?? moved.mode))
            plan.files.apply(moved, change.after, change.mode ?? moved.mode);
        } catch (error) {
          record({...change, after: moved.content, mode: moved.mode, diff: unifiedDiff(id, null, moved.content)});
          record(old);
          throw error;
        }
        completed.add(id);
        record(change);
        record(old);
        continue;
      }
      if (
        change.snapshot.content === change.after &&
        (change.mode === undefined || change.mode === change.snapshot.mode)
      ) {
        completed.add(id);
        continue;
      }
      plan.files.apply(change.snapshot, change.after, change.mode);
      completed.add(id);
      record(change);
    }
  } catch (error) {
    code = error instanceof WriteBoundaryError || error instanceof PatchError ? error.code : 'WRITE_FAILED';
  }
  const partial = Boolean(code && (applied.length || plan.files.createdDirectories.length));
  const receipt = {
    status: code ? (partial ? 'partial' : 'not-applied') : 'applied',
    ...(code ? {failureCode: code} : {}),
    changes: applied,
    createdDirectories: plan.files.createdDirectories,
    remaining: code
      ? plan.changes.filter(c => !completed.has(changeId(c.snapshot))).map(c => changeId(c.snapshot))
      : [],
    diffsOmitted: plan.changes.some(change => change.formatted || secretChange(change)),
    ...(plan.formatNote ? {format: plan.formatNote} : {}),
  };
  plan.onAppliedChanges?.(receipt.changes);
  if (Buffer.byteLength(JSON.stringify(receipt)) > 50000) {
    for (const change of applied) delete change.diff;
    receipt.diffsOmitted = true;
  }
  return {
    status: code ? 'error' : 'ok',
    ...(code ? {code: partial ? 'PARTIAL_APPLY' : code} : {}),
    content: JSON.stringify(receipt),
  };
}
