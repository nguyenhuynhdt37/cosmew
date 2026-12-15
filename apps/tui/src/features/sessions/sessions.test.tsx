/** @jsxImportSource @opentui/solid */
import {describe, expect, spyOn, test} from 'bun:test';
import {onMount, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';

import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import {settle} from '../../testing/wait';
import {dialogFixture, selection} from '../../testing/dialog-fixture';

import {useOverlay} from '../../contexts/overlay';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {SessionsDialog} from './main';

function OverlayHost(props: {render: () => JSX.Element}) {
  const router = useOverlay();
  onMount(() => {
    router.open('sessions', props.render);
  });
  return (
    <Show when={router.active} fallback={<box />}>
      {entry => {
        const content = entry().content;
        return typeof content === 'function' ? content() : content;
      }}
    </Show>
  );
}

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

function locate(frame: string, needle: string): {row: number; column: number} {
  const lines = frame.split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
}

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

test('root list supports Ctrl+R rename, Ctrl+D delete, and Ctrl+F fork on the highlighted session', async () => {
  const sessA: SessionSummary = {
    ...session,
    id: 'sess-a',
    title: 'Alpha task',
    preview: 'Alpha prompt',
    messageCount: 2,
  };
  const sessB: SessionSummary = {
    ...session,
    id: 'sess-b',
    title: 'Beta task',
    preview: 'Beta prompt',
    messageCount: 4,
  };
  const recordB: SessionRecord = {
    ...sessB,
    messages: [
      {role: 'user', content: 'Audit checkout retries', revision: 1, state: 'committed'},
      {role: 'assistant', content: 'Added idempotency keys', revision: 1, state: 'committed'},
    ],
  };
  const forked: string[] = [];
  const notices: string[] = [];
  const fixture = dialogFixture({
    listSessions: () => [sessA, sessB],
    getSession: id => (id === sessB.id ? recordB : {...sessA, messages: []}),
    forkSession: (id, sel) => {
      forked.push(id);
      return {id: 'fork-beta', selection: sel, messages: recordB.messages};
    },
  });

  const view = await renderSolid(() => <SessionsDialog onNotice={text => notices.push(text)} />, {
    client: fixture.client,
    width: 110,
    rows: 28,
  });
  try {
    await settle();
    // Highlight second session (sess-b)
    await view.press('\x1b[B');
    await settle();
    expect(view.frame()).toContain('You: Audit checkout retries');

    // Ctrl+R opens rename directly in 2-column studio with preview and BreadcrumbBar
    await view.press('\x12');
    await settle();
    expect(view.frame()).toContain('Rename session');
    expect(view.frame()).toContain('← Sessions / Beta task');
    expect(view.frame()).toContain('Cosmew: Added idempotency keys');

    // Clicking BreadcrumbBar returns to root sessions list
    const renameBack = locate(view.frame(), '← Sessions');
    await view.mockMouse.click(renameBack.column + 2, renameBack.row);
    await view.flush();
    expect(view.frame()).toContain('Resume session');
    expect(view.frame()).toContain('Filter sessions…');

    // Move to sess-b again and press Ctrl+D to open delete confirmation directly
    await view.press('\x1b[B');
    await settle();
    await view.press('\x04');
    await settle();
    expect(view.frame()).toContain('Delete session?');
    expect(view.frame()).toContain('← Sessions / Beta task');
    expect(view.frame()).toContain('❯ Keep session');
    expect(view.frame()).toContain('You: Audit checkout retries');

    // Click BreadcrumbBar from delete back to root sessions list
    const deleteBack = locate(view.frame(), '← Sessions');
    await view.mockMouse.click(deleteBack.column + 2, deleteBack.row);
    await view.flush();
    expect(view.frame()).toContain('Resume session');

    // Move to sess-b and press Ctrl+F to fork directly
    await view.press('\x1b[B');
    await settle();
    await view.press('\x06');
    await settle();
    expect(forked).toEqual([sessB.id]);
    expect(fixture.client.status().activeSessionId).toBe('fork-beta');
    expect(notices).toEqual(['Forked session.']);
  } finally {
    await view.unmount();
  }
});

test('actions and delete sub-views keep 2-column preview inspector, clickable BreadcrumbBar, and narrow 40x15 fallback', async () => {
  const previewSession: SessionSummary = {
    ...session,
    id: 'sess-preview',
    title: 'Checkout polish',
    preview: 'Fallback preview text',
    messageCount: 3,
  };
  const record: SessionRecord = {
    ...previewSession,
    messages: [
      {role: 'user', content: 'Fix cart tax rounding', revision: 1, state: 'committed'},
      {role: 'assistant', content: 'Rounded to nearest cent', revision: 1, state: 'committed'},
    ],
  };
  const fixture = dialogFixture({
    listSessions: () => [previewSession],
    getSession: () => record,
  });

  const wide = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 110, rows: 28});
  try {
    await settle();

    // Enter -> actions 2-column view with BreadcrumbBar and conversation preview
    await wide.press('\r');
    await settle();
    const actionsFrame = wide.frame();
    expect(actionsFrame).toContain('← Sessions / Checkout polish');
    expect(actionsFrame).toContain('Resume session');
    expect(actionsFrame).toContain('Back to sessions');
    expect(actionsFrame).toContain('You: Fix cart tax rounding');
    expect(actionsFrame).toContain('Cosmew: Rounded to nearest cent');

    // Move to Delete session -> 2-column delete confirmation shows conversation preview
    await wide.press('\x1b[B');
    await wide.press('\r');
    await settle();
    const deleteFrame = wide.frame();
    expect(deleteFrame).toContain('Delete session?');
    expect(deleteFrame).toContain('← Sessions / Checkout polish');
    expect(deleteFrame).toContain('You: Fix cart tax rounding');
    expect(deleteFrame).toContain('Cosmew: Rounded to nearest cent');

    // Clicking BreadcrumbBar returns to root list
    const backPos = locate(deleteFrame, '← Sessions');
    await wide.mockMouse.click(backPos.column + 2, backPos.row);
    await wide.flush();
    expect(wide.frame()).toContain('Resume session');
  } finally {
    await wide.unmount();
  }

  // Narrow 40x15 fallback keeps compact single-column view with clickable BreadcrumbBar
  const narrow = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 40, rows: 15});
  try {
    await settle();
    await narrow.press('\r');
    await settle();
    expect(narrow.frame()).toContain('← Sessions');
    expect(narrow.frame()).toContain('Resume session');
    const backPos = locate(narrow.frame(), '← Sessions');
    await narrow.mockMouse.click(backPos.column + 2, backPos.row);
    await narrow.flush();
    expect(narrow.frame()).toContain('Resume session');
    expect(narrow.frame()).toContain('Checkout polish');
  } finally {
    await narrow.unmount();
  }
});

test('pressing Tab repeatedly cycles All, Active and Running and never starts a new chat', async () => {
  let created = 0;
  const fixture = dialogFixture({
    listSessions: () => [session],
    getSession: id => ({...session, id, messages: []}),
    startSession: () => {
      created++;
      return {id: `new-${created}`, selection, messages: []};
    },
  });
  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    const seen: string[] = [];
    for (let i = 0; i < 7; i++) {
      await view.press('\t');
      await settle();
      seen.push(/\[([A-Za-z ]+) \(\d+\)\]/.exec(view.frame())?.[1] ?? '?');
    }
    expect(created).toBe(0);
    expect(seen).toEqual([
      'Active Chat',
      'Running',
      'All Sessions',
      'Active Chat',
      'Running',
      'All Sessions',
      'Active Chat',
    ]);
    expect(view.frame()).toContain('Resume session');
  } finally {
    await view.unmount();
  }
});

test('StudioTabs click, Tab/Shift+Tab, StudioOverview, and + New Chat work without stealing digits from filter', async () => {
  const sessOne: SessionSummary = {
    ...session,
    id: 'sess-1',
    title: 'Release 2026 checklist',
    preview: 'Verify release notes',
    messageCount: 3,
  };
  const sessTwo: SessionSummary = {
    ...session,
    id: 'sess-2',
    title: 'Active bugfix',
    preview: 'Fix layout wrap',
    messageCount: 1,
  };
  let created = 0;
  const fixture = dialogFixture({
    listSessions: () => [sessOne, sessTwo],
    getSession: id => ({...(id === sessOne.id ? sessOne : sessTwo), messages: []}),
    resumeSession: id => ({id, selection, messages: []}),
    startSession: () => {
      created++;
      return {id: `created-${created}`, selection, messages: []};
    },
  });
  fixture.client.resumeSession(sessTwo.id);

  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 120, rows: 40});
  try {
    await settle();
    const initial = view.frame();
    expect(initial).toContain('[All Sessions (2)]');
    expect(initial).toContain('Active Chat (1)');
    expect(initial).toContain('+ New Chat');
    expect(initial).toContain('Tab/Shift+Tab switch · Click any tab');
    expect(initial).toContain('2 sessions · fixture · sample-model');

    // Digit keys must filter directly in ListPicker (never hijacked by 1-3 tab shortcuts)
    await view.press('sess-1');
    await settle();
    expect(view.frame()).toContain('[All Sessions (2)]');
    expect(view.frame()).toContain('Release 2026 checklist');
    expect(view.frame()).not.toContain('Active bugfix');
    await view.press('\x1b'); // Esc clears filter
    await settle();
    expect(view.frame()).toContain('Active bugfix');

    await view.press('2026');
    await settle();
    expect(view.frame()).toContain('[All Sessions (2)]');
    expect(view.frame()).toContain('Release 2026 checklist');
    await view.press('\x1b');
    await settle();

    // Tab is ignored while Inspector detail pane has focus
    await view.press('\x1b[C'); // Right arrow -> focus detail pane
    await view.press('\t');
    expect(view.frame()).toContain('[All Sessions (2)]');
    await view.press('\x1b[D'); // Left arrow -> back to master list

    // Tab / Shift+Tab switch between All Sessions and Active Chat
    await view.press('\t');
    await settle();
    expect(view.frame()).toContain('[Active Chat (1)]');
    expect(view.frame()).toContain('Active bugfix');
    expect(view.frame()).not.toContain('Release 2026 checklist');

    await view.press('\x1b[Z');
    await settle();
    expect(view.frame()).toContain('[All Sessions (2)]');
    expect(view.frame()).toContain('Release 2026 checklist');

    // Mouse click switches tabs and triggers + New Chat immediately
    const activeTab = locate(view.frame(), 'Active Chat (1)');
    await view.mockMouse.click(activeTab.column + 1, activeTab.row);
    await view.flush();
    expect(view.frame()).toContain('[Active Chat (1)]');

    const newTab = locate(view.frame(), '+ New Chat');
    await view.mockMouse.click(newTab.column + 1, newTab.row);
    await settle();
    expect(created).toBe(1);
    expect(fixture.client.status().activeSessionId).toBe('created-1');
  } finally {
    await view.unmount();
  }
});

test('Active Chat without active session starts new chat, empty state shows StudioEmptyState, and full-width ClickableFooterBar clicks work', async () => {
  let created = 0;
  const fixture = dialogFixture({
    listSessions: () => [session],
    getSession: () => ({...session, messages: []}),
    startSession: () => {
      created++;
      return {id: `fresh-${created}`, selection, messages: []};
    },
  });

  // 1) Root 2-column layout has full-width ClickableFooterBar and clickable Esc close
  const hosted = await renderSolid(() => <OverlayHost render={() => <SessionsDialog />} />, {
    client: fixture.client,
    width: 120,
    rows: 40,
  });
  try {
    await settle();
    const frame = hosted.frame();
    const footerLine = frame.split('\n').find(line => line.includes('Ctrl+N new') && line.includes('Esc close'));
    expect(footerLine).toBeDefined();
    expect(footerLine).not.toContain('│');

    // Switch to Active Chat (0) -> shows Start new session action
    await hosted.press('\t');
    await settle();
    expect(hosted.frame()).toContain('[Active Chat (0)]');
    expect(hosted.frame()).toContain('No active chat yet.');
    expect(hosted.frame()).toContain('Start new session');

    // Clicking Esc close closes the overlay
    const escClose = locate(hosted.frame(), 'Esc close');
    await hosted.mockMouse.click(escClose.column + 1, escClose.row);
    await hosted.flush();
    expect(hosted.frame()).not.toContain('Resume session');
  } finally {
    await hosted.unmount();
  }

  // 2) Clicking Ctrl+N new in full-width ClickableFooterBar starts a new session
  const newClick = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 120, rows: 40});
  try {
    await settle();
    const ctrlNew = locate(newClick.frame(), 'Ctrl+N new');
    await newClick.mockMouse.click(ctrlNew.column + 1, ctrlNew.row);
    await settle();
    expect(created).toBe(1);
    expect(fixture.client.status().activeSessionId).toBe('fresh-1');
  } finally {
    await newClick.unmount();
  }

  // 3) Empty workspace renders StudioEmptyState
  const emptyFixture = dialogFixture({listSessions: () => []});
  const emptyView = await renderSolid(() => <SessionsDialog />, {client: emptyFixture.client, width: 100, rows: 30});
  try {
    await settle();
    expect(emptyView.frame()).toContain('Start a new chat with Ctrl+N or click + New Chat');
    expect(emptyView.frame()).toContain('Ctrl+N start a chat');
    expect(emptyView.frame()).toContain('Esc close');
  } finally {
    await emptyView.unmount();
  }
});

test('SessionsDialog fills full-screen 120x40 viewport with ✕ Esc, footerDivider, expanded list, Rich Inspector StudioMetaGrid, 12+ preview lines, and 40x15 safety', async () => {
  const richSessions: SessionSummary[] = Array.from({length: 26}, (_, i) => {
    const num = String(i + 1).padStart(2, '0');
    return {
      ...session,
      id: `sess-${num}`,
      title: `Session ${num}`,
      preview: `Initial prompt ${num}`,
      messageCount: i === 0 ? 16 : 2,
    };
  });
  const richRecord: SessionRecord = {
    ...richSessions[0]!,
    messages: Array.from({length: 16}, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Line ${String(i + 1).padStart(2, '0')} conversation turn`,
      revision: 1,
      state: 'committed' as const,
    })),
  };
  const fixture = dialogFixture({
    listSessions: () => richSessions,
    getSession: id => (id === 'sess-01' ? richRecord : {...richSessions[1]!, id, messages: []}),
  });

  const view = await renderSolid(
    () => (
      <OverlayHost
        render={() => (
          <LiveDialog rows={40} fullScreen>
            <SessionsDialog width={120} />
          </LiveDialog>
        )}
      />
    ),
    {client: fixture.client, width: 120, rows: 40},
  );
  try {
    await settle();
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('Resume session');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Ctrl+N new');
    expect(lines[39]).toContain('Esc close');
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Expanded full-height list renders >20 sessions at once
    expect(frame).toContain('Session 01');
    expect(frame).toContain('Session 24');

    // Rich Inspector StudioSection + StudioMetaGrid + expanded 12+ preview lines
    expect(frame).toContain('Session details');
    expect(frame).toMatch(/Status\s+Saved session/);
    expect(frame).toMatch(/Model\s+sample-model/);
    expect(frame).toMatch(/Messages\s+16 messages/);
    expect(frame).toMatch(/Session ID\s+sess-01/);
    expect(frame).toContain('Conversation preview');
    expect(frame).toContain('Line 05 conversation turn');
    expect(frame).toContain('Line 16 conversation turn');

    // Enter -> actions sub-view keeps 40/40 full-height chrome and clickable ✕ Esc back to root
    await view.press('\r');
    await settle();
    const subFrame = view.frame();
    const subLines = subFrame.split('\n');
    expect(subLines).toHaveLength(40);
    expect(subLines[1]).toContain('✕ Esc');
    expect(subLines[38]).toContain('─'.repeat(116));
    expect(subLines[39]).toContain('Esc back');
    expect(subFrame).toContain('Line 03 conversation turn');
    expect(subFrame).toContain('Line 16 conversation turn');

    const subClose = locate(subFrame, '✕ Esc');
    await view.mockMouse.click(subClose.column + 1, subClose.row);
    await view.flush();
    expect(view.frame()).toContain('Resume session');

    // Clicking ✕ Esc on root closes the overlay
    const rootClose = locate(view.frame(), '✕ Esc');
    await view.mockMouse.click(rootClose.column + 1, rootClose.row);
    await view.flush();
    expect(view.frame()).not.toContain('Resume session');
  } finally {
    await view.unmount();
  }

  // Empty full-screen keeps Ctrl+N start a chat pinned at bottom
  const emptyFixture = dialogFixture({listSessions: () => []});
  const emptyFull = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <SessionsDialog width={120} />
      </LiveDialog>
    ),
    {client: emptyFixture.client, width: 120, rows: 40},
  );
  try {
    await settle();
    const lines = emptyFull.frame().split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Ctrl+N start a chat');
  } finally {
    await emptyFull.unmount();
  }

  // Narrow 40x15 full-screen stays bounded and omits close button / footerDivider
  const narrow = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <SessionsDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    await settle();
    const frame = narrow.frame();
    const lines = frame.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    expect(frame).not.toContain('✕ Esc');
    expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
    expect(frame).not.toContain('Preview ·');
    expect(lines.at(-1)).toContain('Esc close');
  } finally {
    await narrow.unmount();
  }
});

describe('project grouping, general chats and the Running tab', () => {
  const live = (extra: Partial<SessionSummary>): SessionSummary => ({...session, ...extra});

  test('history is grouped by project with General chats; other projects are listed but cannot be resumed', async () => {
    let resumed = 0;
    const fixture = dialogFixture({
      listSessions: () => [session],
      resumeSession: id => {
        resumed++;
        return {id, selection, messages: []};
      },
    });
    const workspace = fixture.client.status().workspace;
    const sessions = [
      live({id: 'cur', title: 'Current work', scope: 'project', workspace}),
      live({id: 'gen', title: 'Loose question', scope: 'global'}),
      live({id: 'far', title: 'Elsewhere task', scope: 'project', workspace: '/somewhere/else/app'}),
    ];
    const grouped = dialogFixture({
      listSessions: () => sessions,
      getSession: id => ({...sessions.find(s => s.id === id)!, messages: []}),
      resumeSession: id => {
        resumed++;
        return {id, selection, messages: []};
      },
    });
    const view = await renderSolid(() => <SessionsDialog />, {client: grouped.client, width: 100, rows: 40});
    try {
      const frame = view.frame();
      expect(frame).toContain('(this project)');
      expect(frame).toContain('General chats');
      expect(frame).toContain('app · …/else/app');
      expect(frame.indexOf('Current work')).toBeLessThan(frame.indexOf('Loose question'));
      expect(frame.indexOf('Loose question')).toBeLessThan(frame.indexOf('Elsewhere task'));
      // Highlight the foreign-project chat and try to open it.
      await view.press('\x1b[B');
      await view.press('\x1b[B');
      await view.press('\r');
      expect(view.frame()).toContain('Start Cosmew there to resume it');
      expect(resumed).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  test('a general chat resumes from any project', async () => {
    const chat = live({id: 'gen', title: 'Loose question', scope: 'global'});
    const fixture = dialogFixture({
      listSessions: () => [chat],
      getSession: () => ({...chat, messages: []}),
      resumeSession: id => ({id, selection, messages: []}),
    });
    const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
    try {
      expect(view.frame()).toContain('General chats');
      await view.press('\r');
      await view.press('\r');
      expect(fixture.client.status().activeSessionId).toBe('gen');
    } finally {
      await view.unmount();
    }
  });

  test('Running tab lists sessions with live work, shows elapsed time and counts, and Enter jumps into it', async () => {
    const startedAt = new Date(Date.now() - 125_000).toISOString();
    const sessions = [
      live({id: 'idle', title: 'Quiet chat', activity: {state: 'idle', shellTasks: 0, agentTasks: 0}}),
      live({
        id: 'busy',
        title: 'Dev server host',
        activity: {state: 'idle', shellTasks: 1, agentTasks: 2},
      }),
      live({
        id: 'turn',
        title: 'Long refactor',
        activity: {state: 'running', startedAt, shellTasks: 0, agentTasks: 0},
      }),
    ];
    const fixture = dialogFixture({
      listSessions: () => sessions,
      getSession: id => ({...sessions.find(s => s.id === id)!, messages: []}),
      resumeSession: id => ({id, selection, messages: []}),
    });
    const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
    try {
      expect(view.frame()).toContain('Running (2)');
      await view.press('\t');
      await view.press('\t');
      const frame = view.frame();
      expect(frame).toContain('[Running (2) !]');
      expect(frame).not.toContain('Quiet chat');
      expect(frame).toContain('Dev server host');
      expect(frame).toContain('Long refactor');
      expect(frame).toMatch(/2 agents · 1 shell|1 shell · /);
      expect(view.frame()).toMatch(/running · 2m/);
      await view.press('\r');
      expect(fixture.client.status().activeSessionId).toBe('busy');
    } finally {
      await view.unmount();
    }
  });

  test('Running tab is empty when nothing runs in the background', async () => {
    const fixture = dialogFixture({listSessions: () => [session]});
    const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
    try {
      await view.press('\t');
      await view.press('\t');
      expect(view.frame()).toContain('Nothing is running in the background.');
    } finally {
      await view.unmount();
    }
  });
});
