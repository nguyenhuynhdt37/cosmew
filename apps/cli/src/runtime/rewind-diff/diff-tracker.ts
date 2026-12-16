import {join, resolve} from 'node:path';
import {
  permissionRuleDecision,
  type PermissionRuleSet,
  type SessionRecord,
  type WorkspaceDiffBase,
  type WorkspaceDiffOptions,
  type WorkspaceDiffReport,
} from '@cosmew/contracts';
import type {CheckpointStore} from '@cosmew/persistence';
import {evaluateRead, terminalText, type Redactor} from '@cosmew/security';
import {
  WorkspaceDenied,
  captureWorkspaceDiffSnapshot,
  type WorkspaceDiffSnapshot,
  type WorkspaceRoot,
} from '@cosmew/workspace';
import {LEGACY_STATE_DIRECTORIES} from '../../shared/paths';
import {refreshWorkspaceGitDiff} from '../../shared/workspace-info';

export interface WorkspaceDiffTrackerDeps {
  workspaceRoot: string;
  canonicalWorkspace: string;
  stateDirectory: string;
  workspaceTree: () => WorkspaceRoot;
  permissionRules: () => PermissionRuleSet | undefined;
  toolsEnabled: () => boolean;
  isReviewMode: () => boolean;
  activeSessionId: () => string | undefined;
  checkpointStore: CheckpointStore;
  redactor: Redactor;
}

interface DiffTrackerState {
  defaultReport: WorkspaceDiffReport;
  sessionDiffSnapshots: Map<string, WorkspaceDiffSnapshot>;
  diffReports: Map<string, WorkspaceDiffReport>;
  diffRawPaths: WeakMap<WorkspaceDiffReport, Map<string, Set<string>>>;
  diffRefreshes: Map<string, Promise<WorkspaceDiffReport>>;
}

/**
 * Xác định đường dẫn workspace do Git báo cáo có được gửi tới model không cần duyệt hay không. Khớp logic tool đọc.
 */
export function readAllowedWithoutApproval(workspace: WorkspaceRoot, path: string, stateDirectory: string): boolean {
  const allowed = (relativePath: string, absolutePath: string) =>
    evaluateRead(relativePath, absolutePath, {stateDirectory}).effect === 'allow';
  if (!allowed(path, join(workspace.root, path))) return false;
  try {
    const file = workspace.resolve(path);
    return allowed(file.relative, file.absolute);
  } catch (error) {
    return error instanceof WorkspaceDenied && error.reason === 'not-found';
  }
}

function isDiffPathAllowed(deps: WorkspaceDiffTrackerDeps, path: string): boolean {
  return (
    readAllowedWithoutApproval(deps.workspaceTree(), path, deps.stateDirectory) &&
    !['ask', 'deny'].includes(permissionRuleDecision(deps.permissionRules(), {tool: 'Read', target: path}) ?? '')
  );
}

function isDiffMetadataAllowed(deps: WorkspaceDiffTrackerDeps, path: string): boolean {
  const protectedParts = new Set(['..', '.git', '.cosmew', ...LEGACY_STATE_DIRECTORIES]);
  if (path.startsWith('/') || path.split(/[\\/]/).some(part => protectedParts.has(part))) return false;
  const decision = permissionRuleDecision(deps.permissionRules(), {tool: 'Read', target: path});
  const effect = evaluateRead(path, join(deps.workspaceTree().root, path), {
    stateDirectory: deps.stateDirectory,
  }).effect;
  return decision !== 'deny' && effect !== 'deny' && (decision === 'ask' || effect === 'ask');
}

function filterVisibleDiff(
  deps: WorkspaceDiffTrackerDeps,
  diffRawPaths: WeakMap<WorkspaceDiffReport, Map<string, Set<string>>>,
  report: WorkspaceDiffReport,
): WorkspaceDiffReport {
  const rawPaths = diffRawPaths.get(report);
  const allowed = (path: string) => [...(rawPaths?.get(path) ?? [path])].every(entry => isDiffPathAllowed(deps, entry));
  const files = deps.toolsEnabled()
    ? report.files.filter(
        file =>
          (allowed(file.path) && (!file.oldPath || allowed(file.oldPath))) ||
          (deps.isReviewMode() &&
            file.lines.length === 0 &&
            [...(rawPaths?.get(file.path) ?? [file.path])].every(entry => isDiffMetadataAllowed(deps, entry))),
      )
    : [];
  return {
    ...report,
    files,
    totalAdditions: files.reduce((n, f) => n + f.additions, 0),
    totalDeletions: files.reduce((n, f) => n + f.deletions, 0),
  };
}

function runWorkspaceDiffRefresh(
  deps: WorkspaceDiffTrackerDeps,
  state: DiffTrackerState,
  options: WorkspaceDiffOptions = {},
): Promise<WorkspaceDiffReport> {
  const base: WorkspaceDiffBase = options.base ?? 'session';
  if (!deps.toolsEnabled()) return Promise.resolve({...state.defaultReport, base, state: 'denied' as const, files: []});
  const sessionId = deps.activeSessionId() ?? '';
  const key = `${sessionId}:${base}`;
  const pending = state.diffRefreshes.get(key);
  if (pending) return pending;

  const snapshot =
    state.sessionDiffSnapshots.get(sessionId) ??
    deps.checkpointStore.workspaceDiffSnapshot(sessionId, deps.canonicalWorkspace);
  const baseline = snapshot ?? deps.checkpointStore.sessionDiffBaseline(sessionId, deps.canonicalWorkspace);
  const rawPaths = new Map<string, Set<string>>();
  const refresh = refreshWorkspaceGitDiff(deps.workspaceRoot, {
    base,
    canRead: path => {
      const displayed = terminalText(
        deps.redactor.text(path.replace(/[\n\r\t]/g, char => JSON.stringify(char).slice(1, -1))),
      );
      const paths = rawPaths.get(displayed) ?? new Set<string>();
      paths.add(path);
      rawPaths.set(displayed, paths);
      return isDiffPathAllowed(deps, path);
    },
    redact: text => terminalText(deps.redactor.text(text)),
    sessionFiles: baseline.files,
    sessionWholeWorkspace: Boolean(snapshot),
    metadataOnly: path => isDiffMetadataAllowed(deps, path),
    sessionUnavailableReason: baseline.reason,
  })
    .then(report => {
      state.diffRawPaths.set(report, rawPaths);
      const currentSession = deps.activeSessionId() ?? '';
      if (deps.toolsEnabled() && currentSession === sessionId) state.diffReports.set(key, report);
      return currentSession === sessionId
        ? filterVisibleDiff(deps, state.diffRawPaths, report)
        : {...report, state: 'denied' as const, files: [], totalAdditions: 0, totalDeletions: 0};
    })
    .finally(() => {
      state.diffRefreshes.delete(key);
    });
  state.diffRefreshes.set(key, refresh);
  return refresh;
}

export function createWorkspaceDiffTracker(deps: WorkspaceDiffTrackerDeps) {
  const state: DiffTrackerState = {
    defaultReport: {
      workspace: resolve(deps.workspaceRoot),
      gitAvailable: false,
      state: 'error',
      message: 'Diff not loaded. Open /diff to load it.',
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
    },
    sessionDiffSnapshots: new Map(),
    diffReports: new Map(),
    diffRawPaths: new WeakMap(),
    diffRefreshes: new Map(),
  };
  const diffAllowed = (path: string) => isDiffPathAllowed(deps, path);
  const diffKey = (base: WorkspaceDiffBase) => `${deps.activeSessionId() ?? ''}:${base}`;
  const captureNow = () =>
    captureWorkspaceDiffSnapshot(deps.canonicalWorkspace, diffAllowed, text => deps.redactor.text(text));

  return {
    diffAllowed,
    getWorkspaceDiff: (options: WorkspaceDiffOptions = {}) => {
      const base = options.base ?? 'session';
      return filterVisibleDiff(
        deps,
        state.diffRawPaths,
        state.diffReports.get(diffKey(base)) ?? {...state.defaultReport, base},
      );
    },
    refreshWorkspaceDiff: (options: WorkspaceDiffOptions = {}) => runWorkspaceDiffRefresh(deps, state, options),
    captureSessionSnapshot: (sessionId: string) => {
      if (deps.toolsEnabled()) state.sessionDiffSnapshots.set(sessionId, captureNow());
    },
    ensureTurnSnapshot: (sessionId: string, stored: SessionRecord | undefined) => {
      if (deps.toolsEnabled() && !state.sessionDiffSnapshots.has(sessionId) && !stored?.messages.length) {
        state.sessionDiffSnapshots.set(sessionId, captureNow());
      }
    },
    persistTurnSnapshot: (checkpoint: string, sessionId: string) => {
      const snapshot = state.sessionDiffSnapshots.get(sessionId);
      if (snapshot && !deps.checkpointStore.workspaceDiffSnapshot(sessionId, deps.canonicalWorkspace)) {
        deps.checkpointStore.saveWorkspaceDiffSnapshot(checkpoint, snapshot);
      }
      if (snapshot) state.sessionDiffSnapshots.delete(sessionId);
    },
    restoreSavedSnapshot: (sessionId: string) => {
      const saved = deps.checkpointStore.workspaceDiffSnapshot(sessionId, deps.canonicalWorkspace);
      if (saved) state.sessionDiffSnapshots.set(sessionId, saved);
    },
    deleteSessionDiff: (sessionId: string) => {
      state.sessionDiffSnapshots.delete(sessionId);
      for (const key of [...state.diffReports.keys()]) {
        if (key.startsWith(`${sessionId}:`)) state.diffReports.delete(key);
      }
    },
  };
}

export type WorkspaceDiffTracker = ReturnType<typeof createWorkspaceDiffTracker>;
