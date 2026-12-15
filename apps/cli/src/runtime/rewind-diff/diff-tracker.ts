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

/**
 * Whether a Git-reported workspace path may reach the model without approval. Mirrors the read tool.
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

export function createWorkspaceDiffTracker(deps: {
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
}) {
  const diffReport: WorkspaceDiffReport = {
    workspace: resolve(deps.workspaceRoot),
    gitAvailable: false,
    state: 'error',
    message: 'Diff not loaded. Open /diff to load it.',
    files: [],
    totalAdditions: 0,
    totalDeletions: 0,
  };
  const sessionDiffSnapshots = new Map<string, WorkspaceDiffSnapshot>();
  const diffReports = new Map<string, WorkspaceDiffReport>();
  const diffRawPaths = new WeakMap<WorkspaceDiffReport, Map<string, Set<string>>>();
  const diffRefreshes = new Map<string, Promise<WorkspaceDiffReport>>();
  const diffSession = () => deps.activeSessionId() ?? '';
  const diffKey = (base: WorkspaceDiffBase) => `${diffSession()}:${base}`;

  const diffAllowed = (path: string) =>
    readAllowedWithoutApproval(deps.workspaceTree(), path, deps.stateDirectory) &&
    !['ask', 'deny'].includes(permissionRuleDecision(deps.permissionRules(), {tool: 'Read', target: path}) ?? '');

  const diffMetadataAllowed = (path: string) => {
    const protectedParts = new Set(['..', '.git', '.cosmew', ...LEGACY_STATE_DIRECTORIES]);
    if (path.startsWith('/') || path.split(/[\\/]/).some(part => protectedParts.has(part))) return false;
    const decision = permissionRuleDecision(deps.permissionRules(), {tool: 'Read', target: path});
    const effect = evaluateRead(path, join(deps.workspaceTree().root, path), {
      stateDirectory: deps.stateDirectory,
    }).effect;
    return decision !== 'deny' && effect !== 'deny' && (decision === 'ask' || effect === 'ask');
  };

  const visibleDiff = (report: WorkspaceDiffReport): WorkspaceDiffReport => {
    const rawPaths = diffRawPaths.get(report);
    const allowed = (path: string) => [...(rawPaths?.get(path) ?? [path])].every(diffAllowed);
    const files = deps.toolsEnabled()
      ? report.files.filter(
          file =>
            (allowed(file.path) && (!file.oldPath || allowed(file.oldPath))) ||
            (deps.isReviewMode() &&
              file.lines.length === 0 &&
              [...(rawPaths?.get(file.path) ?? [file.path])].every(diffMetadataAllowed)),
        )
      : [];
    return {
      ...report,
      files,
      totalAdditions: files.reduce((n, f) => n + f.additions, 0),
      totalDeletions: files.reduce((n, f) => n + f.deletions, 0),
    };
  };

  const getWorkspaceDiff = (options: WorkspaceDiffOptions = {}) => {
    const base = options.base ?? 'session';
    return visibleDiff(diffReports.get(diffKey(base)) ?? {...diffReport, base});
  };

  const refreshWorkspaceDiff = (options: WorkspaceDiffOptions = {}) => {
    const base = options.base ?? 'session';
    if (!deps.toolsEnabled()) return Promise.resolve({...diffReport, base, state: 'denied' as const, files: []});
    const key = diffKey(base);
    const sessionId = diffSession();
    const pending = diffRefreshes.get(key);
    if (pending) return pending;
    const snapshot =
      sessionDiffSnapshots.get(sessionId) ??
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
        return diffAllowed(path);
      },
      redact: text => terminalText(deps.redactor.text(text)),
      sessionFiles: baseline.files,
      sessionWholeWorkspace: !!snapshot,
      metadataOnly: diffMetadataAllowed,
      sessionUnavailableReason: baseline.reason,
    })
      .then(report => {
        diffRawPaths.set(report, rawPaths);
        if (deps.toolsEnabled() && diffSession() === sessionId) diffReports.set(key, report);
        return diffSession() === sessionId
          ? visibleDiff(report)
          : {...report, state: 'denied' as const, files: [], totalAdditions: 0, totalDeletions: 0};
      })
      .finally(() => {
        diffRefreshes.delete(key);
      });
    diffRefreshes.set(key, refresh);
    return refresh;
  };

  return {
    diffAllowed,
    getWorkspaceDiff,
    refreshWorkspaceDiff,
    captureSessionSnapshot: (sessionId: string) => {
      if (deps.toolsEnabled())
        sessionDiffSnapshots.set(
          sessionId,
          captureWorkspaceDiffSnapshot(deps.canonicalWorkspace, diffAllowed, text => deps.redactor.text(text)),
        );
    },
    ensureTurnSnapshot: (sessionId: string, stored: SessionRecord | undefined) => {
      if (deps.toolsEnabled() && !sessionDiffSnapshots.has(sessionId) && !stored?.messages.length)
        sessionDiffSnapshots.set(
          sessionId,
          captureWorkspaceDiffSnapshot(deps.canonicalWorkspace, diffAllowed, text => deps.redactor.text(text)),
        );
    },
    persistTurnSnapshot: (checkpoint: string, sessionId: string) => {
      const snapshot = sessionDiffSnapshots.get(sessionId);
      if (snapshot && !deps.checkpointStore.workspaceDiffSnapshot(sessionId, deps.canonicalWorkspace)) {
        deps.checkpointStore.saveWorkspaceDiffSnapshot(checkpoint, snapshot);
      }
      if (snapshot) sessionDiffSnapshots.delete(sessionId);
    },
    restoreSavedSnapshot: (sessionId: string) => {
      const saved = deps.checkpointStore.workspaceDiffSnapshot(sessionId, deps.canonicalWorkspace);
      if (saved) sessionDiffSnapshots.set(sessionId, saved);
    },
    deleteSessionDiff: (sessionId: string) => {
      sessionDiffSnapshots.delete(sessionId);
      for (const key of [...diffReports.keys()]) {
        if (key.startsWith(`${sessionId}:`)) diffReports.delete(key);
      }
    },
  };
}

export type WorkspaceDiffTracker = ReturnType<typeof createWorkspaceDiffTracker>;
