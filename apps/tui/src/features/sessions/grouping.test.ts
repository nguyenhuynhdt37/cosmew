import {describe, expect, test} from 'bun:test';
import {isSessionInScope, type SessionSummary} from '@cosmew/contracts';
import {
  activitySummary,
  groupHeading,
  groupSessionsByProject,
  isResumable,
  pathTail,
  runningSessions,
  sessionRunningState,
} from './grouping';

const selection = {accountId: 'a', providerId: 'p', modelId: 'm'} as SessionSummary['selection'];
function make(id: string, extra: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    title: id,
    selection,
    revision: 1,
    messageCount: 1,
    lastState: 'committed',
    preview: '',
    ...extra,
  };
}

describe('groupSessionsByProject', () => {
  const current = '/work/hannes';
  test('orders current project, general chats, other projects by recency, unknown last', () => {
    const groups = groupSessionsByProject(
      [
        make('other-a1', {scope: 'project', workspace: '/work/alpha'}),
        make('gen1', {scope: 'global'}),
        make('cur1', {scope: 'project', workspace: current}),
        make('other-b1', {scope: 'project', workspace: '/work/beta'}),
        make('legacy', {scope: 'unknown'}),
        make('other-a2', {scope: 'project', workspace: '/work/alpha'}),
        make('cur2', {scope: 'project', workspace: current}),
      ],
      current,
    );
    expect(groups.map(group => [group.kind, group.title])).toEqual([
      ['current', 'hannes'],
      ['global', 'General chats'],
      ['project', 'alpha'],
      ['project', 'beta'],
      ['unknown', 'Unknown project'],
    ]);
    expect(groups[0]!.sessions.map(s => s.id)).toEqual(['cur1', 'cur2']);
    expect(groups[2]!.sessions.map(s => s.id)).toEqual(['other-a1', 'other-a2']);
  });

  test('sessions from older hosts without scope belong to the current project and empty groups are omitted', () => {
    const groups = groupSessionsByProject([make('x')], current);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.kind).toBe('current');
    expect(groupSessionsByProject([], current)).toEqual([]);
  });

  test('headings and path tails stay short', () => {
    expect(pathTail('/Users/me/codes/hannes')).toBe('…/codes/hannes');
    expect(pathTail('/hannes')).toBe('hannes');
    const [group] = groupSessionsByProject([make('x', {scope: 'project', workspace: '/a/b/c'})], '/z');
    expect(groupHeading(group!)).toBe('c · …/b/c');
  });
});

describe('resumability and scope', () => {
  test('only the own project and general chats can be resumed', () => {
    expect(isResumable(make('a', {scope: 'global'}), '/w')).toBe(true);
    expect(isResumable(make('b', {scope: 'project', workspace: '/w'}), '/w')).toBe(true);
    expect(isResumable(make('c', {scope: 'project', workspace: '/other'}), '/w')).toBe(false);
    expect(isResumable(make('d', {scope: 'unknown'}), '/w')).toBe(false);
  });

  test('contract scope helper agrees with the TUI helper', () => {
    for (const s of [
      make('a', {scope: 'global'}),
      make('b', {scope: 'project', workspace: '/w'}),
      make('c', {scope: 'project', workspace: '/other'}),
      make('d', {scope: 'unknown'}),
    ])
      expect(isSessionInScope(s, '/w')).toBe(isResumable(s, '/w'));
  });
});

describe('running sessions', () => {
  const activity = (state: 'running' | 'idle', shellTasks = 0, agentTasks = 0, startedAt?: string) => ({
    state,
    shellTasks,
    agentTasks,
    ...(startedAt ? {startedAt} : {}),
  });

  test('a session is running with a live turn or live background work, never from history alone', () => {
    const list = [
      make('turn', {activity: activity('running')}),
      make('dev', {activity: activity('idle', 1)}),
      make('agents', {activity: activity('idle', 0, 2)}),
      make('quiet', {activity: activity('idle')}),
      make('old-host'),
    ];
    expect(runningSessions(list).map(s => s.id)).toEqual(['turn', 'dev', 'agents']);
  });

  test('a running turn with a pending permission is reported as waiting', () => {
    const s = make('s', {activity: activity('running')});
    expect(sessionRunningState(s, 's')).toBe('waiting');
    expect(sessionRunningState(s, 'other')).toBe('running');
    expect(sessionRunningState(make('i', {activity: activity('idle')}), 'i')).toBe('idle');
  });

  test('activity summary shows state, elapsed time and per-kind counts', () => {
    const start = '2026-01-01T00:00:00.000Z';
    const now = Date.parse(start) + 65_000;
    const s = make('s', {activity: activity('running', 2, 1, start)});
    expect(activitySummary(s, null, now)).toBe('running · 1m05s · 1 agent · 2 shells');
    expect(activitySummary(s, 's', now)).toContain('waiting for permission');
    expect(activitySummary(make('d', {activity: activity('idle', 1)}), null, now)).toBe('idle · 1 shell');
  });
});
