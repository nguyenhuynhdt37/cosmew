import type {SessionActivity, SessionSummary} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {formatElapsed} from '../agents/logic';

export type SessionGroupKind = 'current' | 'global' | 'project' | 'unknown';

export interface SessionGroup {
  /** Stable key: the canonical path, or `@global` / `@unknown`. */
  key: string;
  kind: SessionGroupKind;
  /** Short heading, such as the project name or `General chats`. */
  title: string;
  /** Path tail shown beside the title (`…/codes/project`); empty for non-project groups. */
  subtitle: string;
  sessions: SessionSummary[];
}

function isOwnProject(session: SessionSummary, currentWorkspace: string): boolean {
  // `local` is resolved by the host against its canonical path and wins over a raw string comparison.
  return session.local ?? (!session.workspace || session.workspace === currentWorkspace);
}

export function pathTail(path: string, segments = 2): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return path;
  const tail = parts.slice(-segments).join('/');
  return parts.length > segments ? `…/${tail}` : tail;
}

export function projectName(path: string): string {
  return (
    path
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) ?? path
  );
}

/**
 * Group sessions by project. Order: current project, General chats, other projects by their most recent
 * session (the input is newest first), then sessions whose owner is unknown. Within a group the input order
 * (recency) is kept. Empty groups are never produced; the current project and General chats headings only
 * exist when they have sessions.
 */
export function groupSessionsByProject(sessions: readonly SessionSummary[], currentWorkspace: string): SessionGroup[] {
  const current: SessionSummary[] = [];
  const global: SessionSummary[] = [];
  const unknown: SessionSummary[] = [];
  const others = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    if (session.scope === 'global') global.push(session);
    else if (session.scope === 'unknown') unknown.push(session);
    else if (isOwnProject(session, currentWorkspace)) current.push(session);
    else {
      const key = session.workspace ?? currentWorkspace;
      const bucket = others.get(key);
      if (bucket) bucket.push(session);
      else others.set(key, [session]);
    }
  }
  const groups: SessionGroup[] = [];
  if (current.length)
    groups.push({
      key: currentWorkspace,
      kind: 'current',
      title: projectName(currentWorkspace),
      subtitle: pathTail(currentWorkspace),
      sessions: current,
    });
  if (global.length)
    groups.push({key: '@global', kind: 'global', title: 'General chats', subtitle: 'no project', sessions: global});
  for (const [workspace, list] of others)
    groups.push({
      key: workspace,
      kind: 'project',
      title: projectName(workspace),
      subtitle: pathTail(workspace),
      sessions: list,
    });
  if (unknown.length)
    groups.push({
      key: '@unknown',
      kind: 'unknown',
      title: 'Unknown project',
      subtitle: 'legacy history',
      sessions: unknown,
    });
  return groups;
}

export function groupHeading(group: SessionGroup, language: UiLanguage = 'en'): string {
  if (language === 'vi' && group.kind === 'global') return 'Phiên chat chung · dùng ở mọi dự án';
  if (language === 'vi' && group.kind === 'unknown') return 'Chưa rõ dự án · lịch sử cũ';
  const base = group.subtitle && group.kind !== 'global' ? `${group.title} · ${group.subtitle}` : group.title;
  return group.kind === 'current'
    ? `${base} ${language === 'vi' ? '(dự án này)' : '(this project)'}`
    : group.kind === 'global'
      ? `${base} · any project`
      : base;
}

/** Whether this client can resume the session (its project or a General chat). */
export function isResumable(session: SessionSummary, currentWorkspace: string): boolean {
  if (session.scope === 'global') return true;
  if (session.scope === 'unknown') return false;
  return isOwnProject(session, currentWorkspace);
}

export function sessionRunningState(
  session: SessionSummary,
  waitingSessionId: string | null | undefined,
): 'running' | 'waiting' | 'idle' {
  const state = session.activity?.state ?? 'idle';
  if (state === 'running' && waitingSessionId === session.id) return 'waiting';
  return state;
}

/** A session belongs in the Running view while a turn executes or background work is still alive. */
export function isSessionRunning(session: SessionSummary, waitingSessionId?: string | null): boolean {
  const activity: SessionActivity | undefined = session.activity;
  if (!activity) return false;
  return (
    sessionRunningState(session, waitingSessionId) !== 'idle' || activity.shellTasks > 0 || activity.agentTasks > 0
  );
}

export function runningSessions(
  sessions: readonly SessionSummary[],
  waitingSessionId?: string | null,
): SessionSummary[] {
  return sessions.filter(session => isSessionRunning(session, waitingSessionId));
}

export function activitySummary(
  session: SessionSummary,
  waitingSessionId: string | null | undefined,
  now: number,
  language: UiLanguage = 'en',
): string {
  const activity = session.activity;
  if (!activity) return '';
  const state = sessionRunningState(session, waitingSessionId);
  const parts: string[] = [];
  const vi = language === 'vi';
  if (state === 'waiting') parts.push(vi ? 'đang chờ cấp quyền' : 'waiting for permission');
  else if (state === 'running') parts.push(vi ? 'đang chạy' : 'running');
  else if (activity.shellTasks || activity.agentTasks) parts.push(vi ? 'đang rảnh' : 'idle');
  if (state !== 'idle' && activity.startedAt) {
    const elapsed = formatElapsed(activity.startedAt, null, now);
    if (elapsed) parts.push(elapsed);
  }
  if (activity.agentTasks)
    parts.push(`${activity.agentTasks} ${vi ? 'tác nhân' : activity.agentTasks === 1 ? 'agent' : 'agents'}`);
  if (activity.shellTasks)
    parts.push(`${activity.shellTasks} ${vi ? 'lệnh shell' : activity.shellTasks === 1 ? 'shell' : 'shells'}`);
  return parts.join(' · ');
}
