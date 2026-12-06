/** @jsxImportSource @opentui/solid */
import {describe, expect, spyOn, test} from 'bun:test';

import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';

import {renderSolid} from '../../testing/render-solid';
import {SessionsDialog} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

const session: SessionSummary = {
  id: 'sess-1',
  title: 'Rendering fixes',
  preview: 'Inspect rendering and layout',
  selection,
  messageCount: 2,
  revision: 1,
  lastState: 'committed',
};

test('sessions resume from filtered catalog', async () => {
  const fixture = dialogFixture({
    listSessions: () => [session],
    getSession: () => ({...session, messages: []}),
    resumeSession: id => ({id, selection, messages: []}),
  });
  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await view.press('rendering');
    await view.press('\r');
    await view.press('\r');
    expect(fixture.client.status().activeSessionId).toBe(session.id);
  } finally {
    await view.unmount();
  }
});

test('sessions Ctrl+N starts a new session instead of moving the picker highlight', async () => {
  let created = 0;
  const fixture = dialogFixture({
    listSessions: () => [session],
    startSession: () => {
      created++;
      return {id: `new-${created}`, selection, messages: []};
    },
  });
  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await view.press('\x0e');
    expect(created).toBe(1);
    expect(fixture.client.status().activeSessionId).toBe('new-1');
  } finally {
    await view.unmount();
  }
});

test('session deletion failure keeps item and reports honest error', async () => {
  const fixture = dialogFixture({listSessions: () => [session], deleteSession: () => false});
  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await view.press('\r');
    await view.press('\x1b[B');
    await view.press('\r');
    await view.press('\x1b[B');
    await view.press('\r');
    expect(view.frame()).toContain('not deleted');
  } finally {
    await view.unmount();
  }
});

test('delete confirmation defaults to Keep session, avoids remembering selection, and warns on Active session', async () => {
  let deleted = 0;
  const fixture = dialogFixture({
    listSessions: () => [session],
    getSession: () => ({...session, messages: []}),
    resumeSession: id => ({id, selection, messages: []}),
    deleteSession: () => {
      deleted++;
      return true;
    },
  });
  // Make session active first
  fixture.client.resumeSession(session.id);

  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await view.press('\r'); // action menu
    await view.press('\x1b[B'); // Delete session
    await view.press('\r'); // Delete session?
    const deleteFrame = view.frame();
    expect(deleteFrame).toContain('Delete session?');
    expect(deleteFrame).toContain('2 messages');
    expect(deleteFrame).toContain('Active session');
    // Default cursor is on Keep session (cancel) -> pressing Enter does not delete
    await view.press('\r');
    expect(deleted).toBe(0);
    expect(view.frame()).toContain('Resume session');

    // Move to Delete session again -> cursor must still reset to Keep session (rememberSelection=false)
    await view.press('\x1b[B'); // Delete session (action menu also resets cursor)
    await view.press('\r');
    expect(view.frame()).toContain('Delete session?');
    await view.press('\r');
    expect(deleted).toBe(0);
  } finally {
    await view.unmount();
  }
});

test('Fork session clones target session, refreshes, notifies, and activates fork', async () => {
  const forked: string[] = [];
  const notices: string[] = [];
  let changed = 0;
  const record: SessionRecord = {
    ...session,
    messages: [{role: 'user', content: 'Inspect layout', revision: 1, state: 'committed'}],
  };
  const fixture = dialogFixture({
    listSessions: () => [session],
    getSession: id => (id === session.id ? record : {...session, id, messages: record.messages}),
    forkSession: (id, sel) => {
      forked.push(id);
      return {id: 'fork-1', selection: sel, messages: record.messages};
    },
  });

  const view = await renderSolid(
    () => <SessionsDialog onChanged={() => changed++} onNotice={text => notices.push(text)} />,
    {client: fixture.client, width: 100, rows: 40},
  );
  try {
    await view.press('\r');
    await view.press('\x1b[B'); // Delete session
    await view.press('\x1b[B'); // Fork session
    await view.press('\r');
    await settle();
    expect(forked).toEqual([session.id]);
    expect(fixture.client.status().activeSessionId).toBe('fork-1');
    expect(changed).toBe(1);
    expect(notices).toEqual(['Forked session.']);
  } finally {
    await view.unmount();
  }
});

test('Rename session prefills title, preserves draft on validation/API error, and switches non-active sessions', async () => {
  const resumes: string[] = [];
  const renames: {id: string; title: string}[] = [];
  const notices: string[] = [];
  let changed = 0;
  let currentTitle = session.title;
  let failRename = true;

  const fixture = dialogFixture({
    listSessions: () => [{...session, title: currentTitle}],
    getSession: () => ({...session, title: currentTitle, messages: []}),
    resumeSession: id => {
      resumes.push(id);
      return {id, selection, messages: []};
    },
    renameSession: (id, title) => {
      if (failRename) return false;
      renames.push({id, title});
      currentTitle = title;
      return true;
    },
  });

  const view = await renderSolid(
    () => <SessionsDialog onChanged={() => changed++} onNotice={text => notices.push(text)} />,
    {client: fixture.client, width: 100, rows: 40},
  );
  try {
    await view.press('\r');
    expect(view.frame()).toContain('Rename session');
    expect(view.frame()).toContain('Switches to this session and renames it');
    await view.press('\x1b[B'); // Delete
    await view.press('\x1b[B'); // Fork
    await view.press('\x1b[B'); // Rename
    await view.press('\r');
    // Prefilled with existing title
    expect(view.frame()).toContain('Rendering fixes');
    // Empty validation keeps form open
    for (let i = 0; i < 'Rendering fixes'.length; i++) await view.press('\x7f');
    await view.press('\r');
    expect(view.frame()).toContain('Session title cannot be empty.');
    // API failure preserves typed title
    await view.press('Refined title');
    await view.press('\r');
    await settle();
    expect(view.frame()).toContain('Refined title');
    // Retry succeeds and emits notice
    failRename = false;
    await view.press('-v2');
    await view.press('\r');
    await settle();
    expect(resumes).toEqual([session.id]);
    expect(renames).toEqual([{id: session.id, title: 'Refined title-v2'}]);
    expect(changed).toBe(1);
    expect(notices).toEqual(['Session renamed.']);
    expect(view.frame()).toContain('Refined title-v2');

    // Renaming when already active does not call resumeSession again
    await view.press('\r');
    await view.press('\x1b[B'); // Delete
    await view.press('\x1b[B'); // Fork
    await view.press('\x1b[B'); // Rename
    await view.press('\r');
    await view.press('-active');
    await view.press('\r');
    await settle();
    expect(resumes).toEqual([session.id]);
    expect(renames.at(-1)).toEqual({id: session.id, title: 'Refined title-v2-active'});
  } finally {
    await view.unmount();
  }
});

test('conversation preview stays hidden at 40x15, loads recent messages asynchronously with cache, and ignores stale results', async () => {
  const sessA: SessionSummary = {
    ...session,
    id: 'sess-a',
    title: 'Session Alpha',
    preview: 'Alpha initial prompt',
    messageCount: 3,
    revision: 1,
  };
  const sessB: SessionSummary = {
    ...session,
    id: 'sess-b',
    title: 'Session Beta',
    preview: 'Beta initial prompt',
    messageCount: 2,
    revision: 1,
  };

  // 1) Compact 40x15 terminal omits preview panel so list stays visible
  const compactFixture = dialogFixture({listSessions: () => [sessA, sessB]});
  const compact = await renderSolid(() => <SessionsDialog />, {client: compactFixture.client, width: 40, rows: 15});
  try {
    await settle();
    expect(compact.frame()).toContain('Session Alpha');
    expect(compact.frame()).toContain('Session Beta');
    expect(compact.frame()).not.toContain('Preview ·');
  } finally {
    await compact.unmount();
  }

  // 2) Tall terminal (>= 20 rows): fallback while pending, stale guard, message extraction, and caching
  const calls: string[] = [];
  const deferredA = Promise.withResolvers<SessionRecord | undefined>();
  const deferredB = Promise.withResolvers<SessionRecord | undefined>();
  const fixture = dialogFixture({listSessions: () => [sessA, sessB]});
  const spy = spyOn(fixture.client, 'getSession').mockImplementation(((id: string) => {
    calls.push(id);
    return (id === 'sess-a' ? deferredA.promise : deferredB.promise) as unknown as SessionRecord | undefined;
  }) as never);

  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 24});
  try {
    await settle();
    // Pending load falls back immediately to first prompt / preview
    expect(view.frame()).toContain('Preview · 3 messages');
    expect(view.frame()).toContain('Alpha initial prompt');

    // Move to sess-b while sess-a is still pending
    await view.press('\x1b[B');
    await settle();
    expect(view.frame()).toContain('Preview · 2 messages');
    expect(view.frame()).toContain('Beta initial prompt');

    // Resolve sess-b first -> shows recent user/assistant messages (ignoring tool messages)
    deferredB.resolve({
      ...sessB,
      messages: [
        {role: 'user', content: 'Run unit tests', revision: 1, state: 'committed'},
        {
          role: 'tool',
          content: 'tool output ignored',
          toolCallId: 'c1',
          toolName: 'bash',
          revision: 1,
          state: 'committed',
        },
        {role: 'assistant', content: 'All 12 tests passed', revision: 1, state: 'committed'},
      ],
    });
    await settle();
    expect(view.frame()).toContain('You: Run unit tests');
    expect(view.frame()).toContain('Cosmew: All 12 tests passed');
    expect(view.frame()).not.toContain('tool output ignored');

    // Late resolution of stale sess-a must NOT overwrite sess-b preview
    deferredA.resolve({
      ...sessA,
      messages: [{role: 'user', content: 'Stale alpha message', revision: 1, state: 'committed'}],
    });
    await settle();
    expect(view.frame()).toContain('Cosmew: All 12 tests passed');
    expect(view.frame()).not.toContain('Stale alpha message');

    // Moving back to sess-a resolves from cache without calling getSession('sess-a') again
    await view.press('\x1b[A');
    await settle();
    expect(view.frame()).toContain('You: Stale alpha message');
    expect(calls).toEqual(['sess-a', 'sess-b']);
  } finally {
    spy.mockRestore();
    await view.unmount();
  }

  // 3) Error in getSession falls back to preview, and unmount while pending is safe
  const errFixture = dialogFixture({
    listSessions: () => [sessA],
    getSession: () => {
      throw new Error('storage read failed');
    },
  });
  const errView = await renderSolid(() => <SessionsDialog />, {client: errFixture.client, width: 100, rows: 24});
  try {
    await settle();
    expect(errView.frame()).toContain('Alpha initial prompt');
  } finally {
    await errView.unmount();
  }

  const pending = Promise.withResolvers<SessionRecord | undefined>();
  const unmountFixture = dialogFixture({listSessions: () => [sessA]});
  const unmountSpy = spyOn(unmountFixture.client, 'getSession').mockImplementation((() => pending.promise) as never);
  const unmountView = await renderSolid(() => <SessionsDialog />, {
    client: unmountFixture.client,
    width: 100,
    rows: 24,
  });
  await settle();
  await unmountView.unmount();
  pending.resolve({...sessA, messages: [{role: 'user', content: 'After unmount', revision: 1, state: 'committed'}]});
  await settle();
  unmountSpy.mockRestore();
});

describe('SessionsDialog Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const fixture = dialogFixture({listSessions: () => [session]});

      await settle();
      const solid = await renderSolid(() => <SessionsDialog width={width} visibleRows={8} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });
  }
});
