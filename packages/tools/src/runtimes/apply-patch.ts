import {basename, dirname, join, resolve, sep} from 'node:path';
import {
  normalizeRulePath,
  permissionRuleMatches,
  type CheckpointFile,
  type PermissionDecision,
  type PermissionRuleEffect,
  type PermissionRuleSet,
} from '@cosmew/contracts';
import {
  SecureFiles,
  WorkspaceDenied,
  WriteBoundaryError,
  contentHash,
  locateWriteTarget,
  writePath,
  type FileSnapshot,
  type ResolvedPath,
  type WriteTarget,
} from '@cosmew/workspace';
import {evaluateWrite, isSecretFile} from '@cosmew/security';
import {sandboxConfig, type ToolDispatcherOptions, type ToolOutput} from '../context';
import {
  additionalDirectories,
  locateWorkspaceWriteTarget,
  outsideWorkingDirectories,
  readTargetDecision,
} from '../working-roots';
import {PatchError, unifiedDiff, updateFile, type PatchOperation} from '../patch/parser';
import type {ReadLedger} from './read-ledger';
export interface PatchChange {
  snapshot: FileSnapshot;
  after: string | null;
  diff: string;
  action: 'add' | 'update' | 'delete';
  mode?: number;
  formatted?: boolean;
  moveFrom?: FileSnapshot;
  /** Existing source of an add whose destination aliases it on a case-insensitive volume. */
  recaseFrom?: PatchChange;
}
function secretChange(change: PatchChange): boolean {
  return isSecretFile(change.snapshot.path) || !!(change.moveFrom && isSecretFile(change.moveFrom.path));
}

function lineCounts(diff: string) {
  const lines = diff.split('\n');
  return {
    additions: lines.filter(line => line.startsWith('+') && !line.startsWith('+++')).length,
    deletions: lines.filter(line => line.startsWith('-') && !line.startsWith('---')).length,
  };
}
export interface DeferredPatchPlan {
  /** Targets located and checked against hard write boundaries before any disk content read. */
  targets: WriteTarget[];
  /** Optional internal paths to attach if deferred materialization returns a PatchError. */
  lessonPaths?: string[];
  /** Materializes verified snapshots, hunks and guards only after policy & approval pass. */
  materialize(): PatchPlan;
}
export interface PatchPlan {
  files: SecureFiles;
  changes: PatchChange[];
  diff: string;
  scopeKey: string;
  trustedRootsOnly?: boolean;
  formatNote?: string;
  onAppliedChanges?(changes: readonly {path: string}[]): void;
  /**
   * Present when at least one target must pass policy/approval before reading disk content
   * (outside working roots, secret file, or Read ask/deny rule) to prevent existence/content/hash oracles.
   */
  deferred?: DeferredPatchPlan;
}
export function isReadOnlyWriteMode(options: ToolDispatcherOptions): boolean {
  const config = sandboxConfig(options);
  return Boolean(config.readOnly || config.permissionMode === 'plan' || options.analysisOnly?.());
}
/** Evaluate Read/Edit permission rules against a single target path without splitting on `", "`. */
export function singlePathRuleDecision(
  rules: PermissionRuleSet | undefined,
  tool: 'Read' | 'Edit',
  rawPath: string,
): PermissionRuleEffect | undefined {
  if (!rules) return undefined;
  let normalPath: string | null;
  if (!rawPath.startsWith('/')) {
    normalPath = normalizeRulePath(rawPath);
  } else if (/[\u0000-\u001f\u007f]/.test(rawPath)) {
    normalPath = null;
  } else {
    const parts: string[] = [];
    for (const part of rawPath.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    normalPath = '/' + parts.join('/');
  }
  const candidates = normalPath !== null && normalPath !== rawPath ? [rawPath, normalPath] : [rawPath];
  const any = (list: string[]) =>
    candidates.some(target => list.some(rule => permissionRuleMatches(rule, {tool, target})));
  if (any(rules.deny)) return 'deny';
  if (any(rules.ask)) return 'ask';
  if (
    normalPath !== null &&
    rules.allow.some(
      rule =>
        (!normalPath!.startsWith('/') || rule.includes('(//')) &&
        permissionRuleMatches(rule, {tool, target: normalPath!}),
    )
  )
    return 'allow';
  return undefined;
}
/** Evaluate Edit rules for one target, keeping paths containing `", "` intact. */
export function writeRuleForTarget(
  options: ToolDispatcherOptions,
  key: string,
  absolute: string,
): 'allow' | 'ask' | 'deny' | undefined {
  const policy = options.writePolicy?.(key, absolute);
  const rules = options.permissionRules?.();
  if (!rules || !key.includes(', ')) return policy;
  const exact = singlePathRuleDecision(rules, 'Edit', key);
  if (policy === 'deny' || exact === 'deny') return 'deny';
  if (policy === 'ask' || exact === 'ask') return 'ask';
  return exact;
}
/** Read policy decision for a write target (used to block unauthorized pre-approval disk reads). */
export function targetReadDecisionForWrite(options: ToolDispatcherOptions, target: WriteTarget): PermissionDecision {
  const resolved: ResolvedPath = {
    absolute: target.absolute,
    relative: target.key,
    kind: 'file',
    root: target.base,
  };
  const decision = readTargetDecision(options, resolved);
  if (decision.effect === 'deny') return decision;
  const rules = options.permissionRules?.();
  if (rules && target.key.includes(', ')) {
    const exact = singlePathRuleDecision(rules, 'Read', target.key);
    if (exact === 'deny') return {effect: 'deny', reason: 'project-read-rule'};
    if (exact === 'ask' && decision.effect === 'allow') return {effect: 'ask', reason: 'project-read-rule'};
  }
  return decision;
}
/**
 * True when reading `target` from disk before write authorization could act as an existence,
 * content-matching or hash oracle (file outside working roots, secret file, or Read ask/deny rule).
 */
export function needsPreReadWriteAuth(
  options: ToolDispatcherOptions,
  target: WriteTarget,
  ledger?: ReadLedger,
  allowLedgerBypass = false,
): boolean {
  const read = targetReadDecisionForWrite(options, target);
  if (read.effect === 'deny') return true;
  if (read.effect === 'allow') return false;
  if (options.grants.has('fs.read', target.absolute)) return false;
  if (allowLedgerBypass && ledger && ledger.check(target.key, '') !== 'unread') return false;
  return true;
}
const changeId = (snapshot: FileSnapshot): string => snapshot.identity ?? snapshot.path;
const caseOnlyNames = (source: string, destination: string): boolean =>
  source !== destination &&
  dirname(source) === dirname(destination) &&
  source.toLowerCase() === destination.toLowerCase();
const caseOnlyMove = (source: WriteTarget, destination: WriteTarget): boolean =>
  source.base === destination.base && caseOnlyNames(source.relative, destination.relative);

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
      const source = this.locate(op.path);
      targets.push(source);
      located.set(op.path, source);
      if (op.kind !== 'update' || !op.move) continue;
      const destination = this.locateMove(source, op.path, op.move);
      targets.push(destination);
      located.set(op.move, destination);
      if (caseOnlyMove(source, destination)) caseMoves.set(destination.key, source.key);
    }
    return {located, targets, caseMoves};
  }
  /** Hard protected-path / deny-rule check without reading file contents. */
  checkProtectedTargets(targets: readonly WriteTarget[]): void {
    for (const target of targets) {
      const writable = !outsideWorkingDirectories(this.options, target.absolute);
      if (
        evaluateWrite(target.relative, target.absolute, {
          stateDirectory: this.options.stateDirectory,
          writable,
        }).effect === 'deny' ||
        writeRuleForTarget(this.options, target.key, target.absolute) === 'deny'
      )
        throw new WriteBoundaryError('PROTECTED_PATH');
    }
  }
  checkTargets(targets: WriteTarget[], caseMoves: ReadonlyMap<string, string> = new Map()): void {
    this.checkLocated(targets, caseMoves);
  }
  /** Build a pre-authorization plan that does not read target contents from disk until approved. */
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
    const files = new SecureFiles(this.options.workspace),
      changes: PatchChange[] = [];
    // Validate every operation target before de-duplicating the lookup map.  A
    // duplicate path in a single patch must be rejected before an approval is
    // requested; otherwise two operations could snapshot the same file and
    // produce a plan whose writes silently overlap.
    const {located, targets: locatedTargets, caseMoves} = this.locateOperations(operations);
    this.checkLocated(locatedTargets, caseMoves);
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
          if (caseMove) this.linkCaseMove(files, destination, removal);
        } else
          changes.push({
            snapshot: before,
            after,
            diff: unifiedDiff(target.key, before.content, after),
            action: 'update',
          });
      }
    }
    return this.plan(files, changes);
  }

  /** An absolute alias may resolve to the old spelling. Keep the requested final component for a case move. */
  private locateMove(source: WriteTarget, from: string, to: string): WriteTarget {
    const destination = this.locate(to);
    if (
      source.key !== destination.key ||
      !caseOnlyNames(resolve(this.options.workspace.root, from), resolve(this.options.workspace.root, to)) ||
      basename(source.relative) !== basename(from)
    )
      return destination;
    const name = basename(to);
    const relative = join(dirname(source.relative), name).split(sep).join('/');
    const absolute = join(dirname(source.absolute), name);
    return {base: source.base, relative, absolute, key: source.key === source.relative ? relative : absolute};
  }

  private linkCaseMove(files: SecureFiles, destination: PatchChange, source: PatchChange): void {
    const target = destination.snapshot;
    const alias = files.snapshot(target.path, target.base);
    if (alias.content === null) return;
    if (alias.dev !== source.snapshot.dev || alias.ino !== source.snapshot.ino)
      throw new PatchError('PATCH_MISMATCH', `A destination already exists. (${changeId(target)})`);
    destination.recaseFrom = source;
  }

  /**
   * Plan replacing one file's whole content (the edit and write tools, ADR 0038). `next` receives
   * the current content (null when the file does not exist) and returns the new content or throws
   * a PatchError. Same path policy, snapshot, approval diff and revalidation as apply_patch.
   */
  verifyFile(path: string, next: (before: string | null) => string): PatchPlan {
    const target = this.locate(path);
    this.checkLocated([target]);
    const files = new SecureFiles(this.options.workspace);
    const snapshot = files.snapshot(target.relative, target.base);
    if (target.key !== snapshot.path) snapshot.identity = target.key;
    const after = next(snapshot.content);
    return this.plan(files, [
      {
        snapshot,
        after,
        diff: unifiedDiff(target.key, snapshot.content, after),
        action: snapshot.content === null ? 'add' : 'update',
      },
    ]);
  }

  /**
   * Plan replacing several files' whole content at once (LSP rename, ADR 0043): one approval with
   * the complete diff, the same path policy, snapshots and revalidation as apply_patch.
   */
  verifyFiles(paths: string[], next: (path: string, before: string) => string): PatchPlan {
    const located = paths.map(path => this.locate(path));
    this.checkLocated(located);
    const files = new SecureFiles(this.options.workspace);
    return this.plan(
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

  /** Trusted preimages use the same protected path checks, snapshot and approval as every edit. */
  verifyRestore(entries: CheckpointFile[], trustedRootsOnly = false): PatchPlan {
    const targets = entries.map(entry => {
      if (entry.unrestorable === 'secret-file' || isSecretFile(entry.path))
        throw new PatchError('SECRET_FILE_NOT_RESTORABLE', 'Secret files have no restorable checkpoint contents.');
      if (entry.before === undefined) throw new PatchError('CHECKPOINT_CONFLICT', 'Checkpoint preimage is missing.');
      if (!trustedRootsOnly) return this.locate(entry.path);
      const target = locateWriteTarget(this.options.workspace, entry.path, additionalDirectories(this.options));
      if (
        (target.key !== entry.path && target.key.toLowerCase() !== entry.path.toLowerCase()) ||
        target.base !== (entry.root ?? this.options.workspace.root)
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
      const destination = this.locateMove(source, entries[sourceIndex]!.path, entry.path);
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
    this.checkLocated(targets, caseMoves);
    const files = new SecureFiles(this.options.workspace);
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
      this.linkCaseMove(files, destination, source);
      const sourceAt = changes.indexOf(source);
      const destinationAt = changes.indexOf(destination);
      if (sourceAt < destinationAt) {
        changes.splice(destinationAt, 1);
        changes.splice(sourceAt, 0, destination);
      }
    }
    return {...this.plan(files, changes), trustedRootsOnly};
  }

  private changedFiles(plan: PatchPlan): PatchChange[] {
    return plan.changes.filter(
      c => c.snapshot.content !== c.after || (c.after !== null && c.mode !== undefined && c.snapshot.mode !== c.mode),
    );
  }

  /** Reverse only the actual writes, using the exact snapshots that the dispatcher approved. */
  inverse(plan: PatchPlan): CheckpointFile[] {
    return this.changedFiles(plan).map(c => this.checkpointFile(c, {additions: 0, deletions: 0}));
  }

  private checkpointFile(c: PatchChange, counts: {additions: number; deletions: number}): CheckpointFile {
    return {
      path: changeId(c.snapshot),
      root: c.snapshot.base ?? this.options.workspace.root,
      ...(secretChange(c) ? {unrestorable: 'secret-file' as const} : {before: c.snapshot.content}),
      beforeMode: c.snapshot.mode,
      afterHash: c.after === null ? null : contentHash(c.after),
      afterMode: c.after === null ? null : (c.mode ?? c.snapshot.mode),
      ...counts,
    };
  }

  /** Normalize a write target; external targets still require dispatcher authorization. */
  private locate(path: string): WriteTarget {
    try {
      return locateWorkspaceWriteTarget(this.options, path);
    } catch (error) {
      if (error instanceof WorkspaceDenied) {
        if (error.reason === 'inaccessible' && isReadOnlyWriteMode(this.options))
          throw new WriteBoundaryError('MODE_RESTRICTED');
        throw new WriteBoundaryError(error.reason === 'outside-workspace' ? 'OUTSIDE_WORKSPACE' : 'UNSAFE_PATH');
      }
      throw error;
    }
  }

  /** Syntax, size, collision and protected-path checks shared by every write plan. */
  private checkLocated(targets: WriteTarget[], caseMoves: ReadonlyMap<string, string> = new Map()): void {
    const touched = new Map<string, string>();
    const exact = new Set<string>();
    const names = targets.map(target => writePath(target.relative));
    if (Buffer.byteLength(JSON.stringify(names)) > 8192)
      throw new PatchError('PATCH_TOO_LARGE', 'Patch paths exceed the aggregate size limit.');
    const directories = new Set(
      names.flatMap(path =>
        path
          .split('/')
          .slice(0, -1)
          .map((_, i) =>
            path
              .split('/')
              .slice(0, i + 1)
              .join('/'),
          ),
      ),
    );
    if (Buffer.byteLength(JSON.stringify([...directories])) > 8192)
      throw new PatchError('PATCH_TOO_LARGE', 'Patch directory paths exceed the aggregate size limit.');
    for (const target of targets) {
      const collision = target.base + '\0' + target.relative.toLowerCase();
      const previous = touched.get(collision);
      if (
        exact.has(target.key) ||
        (previous !== undefined && caseMoves.get(target.key) !== previous && caseMoves.get(previous) !== target.key)
      )
        throw new PatchError('INVALID_PATCH', `Patch paths overlap or collide. (${target.key})`);
      exact.add(target.key);
      touched.set(collision, target.key);
      const writable = !outsideWorkingDirectories(this.options, target.absolute);
      if (
        evaluateWrite(target.relative, target.absolute, {
          stateDirectory: this.options.stateDirectory,
          writable,
        }).effect === 'deny' ||
        writeRuleForTarget(this.options, target.key, target.absolute) === 'deny'
      )
        throw new WriteBoundaryError('PROTECTED_PATH');
    }
  }

  private plan(files: SecureFiles, changes: PatchChange[]): PatchPlan {
    const diff = changes
      .map(change => {
        if (!secretChange(change)) return change.diff;
        const {additions, deletions} = lineCounts(change.diff);
        return `${changeId(change.snapshot)} (secret file): +${additions} -${deletions}\n`;
      })
      .join('');
    const scopeKey =
      'patch:' +
      contentHash(
        JSON.stringify([
          this.options.workspace.root,
          changes.map(c => [
            c.snapshot,
            contentHash(c.after ?? ''),
            c.after === null,
            c.mode,
            c.recaseFrom?.snapshot.path,
          ]),
          'write-policy-v1',
        ]),
      );
    return {files, changes, diff, scopeKey};
  }
  /** Update the same plan captured by the file handlers, retaining its verified preimages. */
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
    const updated = this.plan(plan.files, plan.changes);
    plan.diff = updated.diff;
    plan.scopeKey = updated.scopeKey;
  }
  revalidate(plan: PatchPlan): void {
    for (const change of plan.changes) {
      const path = change.snapshot.path;
      const base = change.snapshot.base ?? this.options.workspace.root;
      const absolute = join(base, path);
      if (
        plan.trustedRootsOnly &&
        locateWriteTarget(this.options.workspace, absolute, additionalDirectories(this.options)).base !== base
      )
        throw new WriteBoundaryError('OUTSIDE_WORKSPACE');
      const writable = !outsideWorkingDirectories(this.options, absolute);
      if (
        evaluateWrite(path, absolute, {
          stateDirectory: this.options.stateDirectory,
          writable,
        }).effect === 'deny'
      )
        throw new WriteBoundaryError('PROTECTED_PATH');
      if (writeRuleForTarget(this.options, change.snapshot.identity ?? path, absolute) === 'deny')
        throw new WriteBoundaryError('PROTECTED_PATH');
      plan.files.revalidate(change.snapshot);
    }
  }
  apply(plan: PatchPlan, signal?: AbortSignal, restore?: {beforeWrite?: () => boolean}): ToolOutput {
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
      this.revalidate(plan);
      if (restore) {
        if (restore.beforeWrite && !restore.beforeWrite())
          throw new PatchError('CHECKPOINT_CONFLICT', 'The history position or snapshot changed.');
        this.revalidate(plan);
      } else {
        const changes = this.changedFiles(plan);
        if (changes.length)
          this.options.checkpoints?.capture(changes.map(c => this.checkpointFile(c, lineCounts(c.diff))));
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
}
