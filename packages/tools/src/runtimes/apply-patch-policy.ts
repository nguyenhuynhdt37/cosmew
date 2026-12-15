import {basename, dirname, join, resolve, sep} from 'node:path';
import {
  normalizeRulePath,
  permissionRuleMatches,
  type PermissionDecision,
  type PermissionRuleEffect,
  type PermissionRuleSet,
} from '@cosmew/contracts';
import {
  SecureFiles,
  WorkspaceDenied,
  WriteBoundaryError,
  contentHash,
  writePath,
  type FileSnapshot,
  type ResolvedPath,
  type WriteTarget,
} from '@cosmew/workspace';
import {evaluateWrite, isSecretFile} from '@cosmew/security';
import {sandboxConfig, type ToolDispatcherOptions} from '../context/main';
import {PatchError} from '../patch/parser';
import {locateWorkspaceWriteTarget, outsideWorkingDirectories, readTargetDecision} from '../working-roots';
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

export function secretChange(change: PatchChange): boolean {
  return isSecretFile(change.snapshot.path) || !!(change.moveFrom && isSecretFile(change.moveFrom.path));
}

export function lineCounts(diff: string): {additions: number; deletions: number} {
  const lines = diff.split('\n');
  return {
    additions: lines.filter(line => line.startsWith('+') && !line.startsWith('+++')).length,
    deletions: lines.filter(line => line.startsWith('-') && !line.startsWith('---')).length,
  };
}

export const changeId = (snapshot: FileSnapshot): string => snapshot.identity ?? snapshot.path;

export const caseOnlyNames = (source: string, destination: string): boolean =>
  source !== destination &&
  dirname(source) === dirname(destination) &&
  source.toLowerCase() === destination.toLowerCase();

export const caseOnlyMove = (source: WriteTarget, destination: WriteTarget): boolean =>
  source.base === destination.base && caseOnlyNames(source.relative, destination.relative);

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

/** Normalize a write target; external targets still require dispatcher authorization. */
export function locateWritePath(options: ToolDispatcherOptions, path: string): WriteTarget {
  try {
    return locateWorkspaceWriteTarget(options, path);
  } catch (error) {
    if (error instanceof WorkspaceDenied) {
      if (error.reason === 'inaccessible' && isReadOnlyWriteMode(options))
        throw new WriteBoundaryError('MODE_RESTRICTED');
      throw new WriteBoundaryError(error.reason === 'outside-workspace' ? 'OUTSIDE_WORKSPACE' : 'UNSAFE_PATH');
    }
    throw error;
  }
}

/** An absolute alias may resolve to the old spelling. Keep the requested final component for a case move. */
export function locateMoveTarget(
  options: ToolDispatcherOptions,
  source: WriteTarget,
  from: string,
  to: string,
): WriteTarget {
  const destination = locateWritePath(options, to);
  if (
    source.key !== destination.key ||
    !caseOnlyNames(resolve(options.workspace.root, from), resolve(options.workspace.root, to)) ||
    basename(source.relative) !== basename(from)
  )
    return destination;
  const name = basename(to);
  const relative = join(dirname(source.relative), name).split(sep).join('/');
  const absolute = join(dirname(source.absolute), name);
  return {base: source.base, relative, absolute, key: source.key === source.relative ? relative : absolute};
}

export function linkCaseMoveSnapshot(files: SecureFiles, destination: PatchChange, source: PatchChange): void {
  const target = destination.snapshot;
  const alias = files.snapshot(target.path, target.base);
  if (alias.content === null) return;
  if (alias.dev !== source.snapshot.dev || alias.ino !== source.snapshot.ino)
    throw new PatchError('PATCH_MISMATCH', `A destination already exists. (${changeId(target)})`);
  destination.recaseFrom = source;
}

/** Hard protected-path / deny-rule check without reading file contents. */
export function checkProtectedWriteTargets(options: ToolDispatcherOptions, targets: readonly WriteTarget[]): void {
  for (const target of targets) {
    const writable = !outsideWorkingDirectories(options, target.absolute);
    if (
      evaluateWrite(target.relative, target.absolute, {
        stateDirectory: options.stateDirectory,
        writable,
      }).effect === 'deny' ||
      writeRuleForTarget(options, target.key, target.absolute) === 'deny'
    )
      throw new WriteBoundaryError('PROTECTED_PATH');
  }
}

/** Syntax, size, collision and protected-path checks shared by every write plan. */
export function checkLocatedTargets(
  options: ToolDispatcherOptions,
  targets: WriteTarget[],
  caseMoves: ReadonlyMap<string, string> = new Map(),
): void {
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
    const writable = !outsideWorkingDirectories(options, target.absolute);
    if (
      evaluateWrite(target.relative, target.absolute, {
        stateDirectory: options.stateDirectory,
        writable,
      }).effect === 'deny' ||
      writeRuleForTarget(options, target.key, target.absolute) === 'deny'
    )
      throw new WriteBoundaryError('PROTECTED_PATH');
  }
}

export function buildPatchPlan(options: ToolDispatcherOptions, files: SecureFiles, changes: PatchChange[]): PatchPlan {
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
        options.workspace.root,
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
