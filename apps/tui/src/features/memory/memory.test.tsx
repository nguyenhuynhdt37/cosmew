/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {onMount, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';

import type {Lesson, MemoryInfo} from '@cosmew/contracts';
import {settle} from '../../testing/wait';
import {dialogFixture} from '../../testing/dialog-fixture';

import {useOverlay} from '../../contexts/overlay';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {MemoryDialog} from './main';

function OverlayHost(props: {render: () => JSX.Element}) {
  const router = useOverlay();
  onMount(() => {
    router.open('memory', props.render);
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

const memory: MemoryInfo = {
  name: 'layout',
  description: 'Layout notes',
  type: 'project',
  usage_count: 0,
  last_usage: null,
  updated_at: '2026-12-01T00:00:00.000Z',
  unused: true,
};

test('memory lists stale metadata, reads and shows denied delete honestly', async () => {
  const calls: string[] = [];
  const fixture = dialogFixture({
    memories: () => [memory],
    memoryDirectory: () => '/fixture-memory',
    memoryAction: async action => {
      calls.push(action);
      return {
        callId: 'm',
        name: 'memory',
        status: action === 'delete' ? 'denied' : 'ok',
        content: action === 'delete' ? 'Read Only denies delete' : '# Layout notes',
      };
    },
  });
  const view = await renderSolid(() => <MemoryDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    expect(view.frame()).toContain('unused');
    await view.press('\r');
    await view.press('\r');
    expect(view.frame()).toContain('# Layout notes');
    expect(calls).toEqual(['read']);
  } finally {
    await view.unmount();
  }
  const deletion = await renderSolid(() => <MemoryDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await deletion.press('layout');
    await deletion.press('\r');
    await deletion.press('\x1b[B');
    await deletion.press('\r');
    await deletion.press('\x1b[B');
    await deletion.press('\r');
    expect(deletion.frame()).toContain('Read Only denies delete');
    expect(fixture.client.memories()).toHaveLength(1);
  } finally {
    await deletion.unmount();
  }
});

test('Lessons shows a learned scope and evidence and disables it through the SDK', async () => {
  const at = new Date().toISOString();
  const lesson: Lesson = {
    id: crypto.randomUUID(),
    kind: 'freshReadBeforeEdit',
    scope: {kind: 'path', glob: 'cart/**'},
    level: 'reminder',
    stats: {detections: 2, triggers: 0, complied: 0, violated: 0, lastSeen: at},
    evidenceRefs: ['session:15'],
    createdAt: at,
    updatedAt: at,
  };
  const actions: string[] = [];
  const fixture = dialogFixture({
    memories: () => [],
    memoryDirectory: () => '/fixture-memory',
    lessons: () => [lesson],
    lessonAction: (id, action) => {
      expect(id).toBe(lesson.id);
      actions.push(action);
      lesson.level = 'dormant';
    },
  });
  const view = await renderSolid(() => <MemoryDialog />, {client: fixture.client, width: 110, rows: 40});
  try {
    await view.press('Lessons');
    await view.press('\r');
    expect(view.frame()).toContain('reminder · cart/**');
    expect(view.frame()).toContain('Read the current file contents');
    await view.press('\r');
    await view.press('\r');
    expect(view.frame()).toContain('session:15');
    await view.press('\r');
    await view.press('\x1b[B');
    await view.press('\r');
    expect(actions).toEqual(['disable']);
    expect(view.frame()).toContain('dormant · cart/**');
  } finally {
    await view.unmount();
  }
});

describe('MemoryDialog frame snapshots', () => {
  for (const width of [40, 80, 120]) {
    test(`matches the frame at ${width} columns`, async () => {
      const fixture = dialogFixture({
        memories: () => [memory],
        memoryDirectory: () => '/fixture-memory',
      });

      await settle();
      const solid = await renderSolid(() => <MemoryDialog width={width} visibleRows={8} />, {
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

test('Delete memory confirmation previews note content and defaults selection to Keep memory', async () => {
  const calls: string[] = [];
  const fixture = dialogFixture({
    memories: () => [memory],
    memoryDirectory: () => '/fixture-memory',
    memoryAction: async action => {
      calls.push(action);
      return {
        callId: 'm',
        name: 'memory',
        status: 'ok',
        content: 'Important parser invariant note\nLine 2 of memory',
      };
    },
  });
  const view = await renderSolid(() => <MemoryDialog width={90} />, {client: fixture.client, width: 90, rows: 30});
  try {
    await view.press('\r');
    await view.press('\x1b[B'); // Delete memory
    await view.press('\r');
    await Bun.sleep(10);
    await view.flush();
    expect(view.frame()).toContain('Delete memory?');
    expect(view.frame()).toContain('Layout notes');
    expect(view.frame()).toContain('Important parser invariant note');
    expect(view.frame()).toContain('❯ Keep memory');

    // Pressing Enter defaults to Keep memory (does not delete)
    await view.press('\r');
    expect(calls).toEqual(['read']);
    expect(view.frame()).toContain('Open memory folder');
  } finally {
    await view.unmount();
  }
});

test('StudioTabs click, Tab/Shift+Tab, Open Folder, StudioOverview, and digit filtering work without prefetching readMemory', async () => {
  const at = new Date().toISOString();
  const secondMemory: MemoryInfo = {
    ...memory,
    name: 'testing-1',
    description: 'Testing invariants',
    type: 'feedback',
    usage_count: 3,
    last_usage: '2026-12-01',
    unused: false,
  };
  const lesson: Lesson = {
    id: crypto.randomUUID(),
    kind: 'freshReadBeforeEdit',
    scope: {kind: 'path', glob: 'src/checkout/**'},
    level: 'reminder',
    stats: {detections: 4, triggers: 3, complied: 2, violated: 1, lastSeen: at},
    evidenceRefs: ['session:42', 'session:43'],
    createdAt: at,
    updatedAt: at,
  };
  const calls: string[] = [];
  let openedFolder = 0;
  const fixture = dialogFixture({
    memories: () => [memory, secondMemory],
    memoryDirectory: () => '/fixture-memory',
    openMemoryDirectory: async () => {
      openedFolder++;
    },
    lessons: () => [lesson],
    memoryAction: async action => {
      calls.push(action);
      return {
        callId: 'm',
        name: 'memory',
        status: 'ok',
        content: '# Testing invariants\nAlways verify exit codes.',
      };
    },
  });

  const view = await renderSolid(() => <MemoryDialog />, {client: fixture.client, width: 112, rows: 30});
  try {
    // Highlighting across memories in 2-column root studio must never call readMemory automatically.
    expect(view.frame()).toContain('[Memories (2)]');
    expect(view.frame()).toContain('Lessons (1) !');
    expect(view.frame()).toContain('Open Folder');
    expect(view.frame()).toContain('Tab/Shift+Tab switch · Click any tab');
    expect(view.frame()).toContain('2 memories · 1 used · 1 unused · 1 lesson');
    expect(view.frame()).toContain('Select Read memory to view note content.');
    await view.press('\x1b[B'); // highlight secondMemory
    await settle();
    expect(view.frame()).toContain('Testing invariants');
    expect(view.frame()).toContain('used 3 times');
    expect(calls).toEqual([]);

    // Digit keys must filter in ListPicker (never hijacked by 1-3 tab shortcuts).
    await view.press('1');
    await settle();
    expect(view.frame()).toContain('[Memories (2)]');
    expect(view.frame()).toContain('testing-1');
    expect(view.frame()).not.toContain('❯ layout');
    await view.press('\x1b'); // Esc clears filter
    await settle();

    // Clicking Open Folder tab opens the memory directory directly.
    const folderTab = locate(view.frame(), 'Open Folder');
    await view.mockMouse.click(folderTab.column + 1, folderTab.row);
    await settle();
    expect(openedFolder).toBe(1);

    // Clicking the Lessons tab opens the 2-column Lessons studio with inspector stats & evidence preview.
    const lessonsTab = locate(view.frame(), 'Lessons (1) !');
    await view.mockMouse.click(lessonsTab.column + 1, lessonsTab.row);
    await view.flush();
    const lessonsFrame = view.frame();
    expect(lessonsFrame).toContain('[Lessons (1) !]');
    expect(lessonsFrame).toContain('reminder · src/checkout/**');
    expect(lessonsFrame).toContain('4 detections · 3 triggers · 2 complied · 1 violated');
    expect(lessonsFrame).toContain('session:42');
    expect(lessonsFrame).toContain('View evidence');

    // Clicking Memories tab returns to Memories root studio.
    const memoriesTab = locate(lessonsFrame, 'Memories (2)');
    await view.mockMouse.click(memoriesTab.column + 1, memoriesTab.row);
    await view.flush();
    expect(view.frame()).toContain('[Memories (2)]');
    expect(view.frame()).toContain('Open memory folder');

    // Keyboard Tab / Shift+Tab toggle between Memories and Lessons at root level.
    await view.press('\t');
    expect(view.frame()).toContain('[Lessons (1) !]');
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('[Memories (2)]');
    expect(calls).toEqual([]);
  } finally {
    await view.unmount();
  }
});

test('BreadcrumbBar and ClickableFooterBar navigate back from Memory Detail, Memory actions, Delete, Lesson actions, and Lesson evidence', async () => {
  const at = new Date().toISOString();
  const lesson: Lesson = {
    id: crypto.randomUUID(),
    kind: 'freshReadBeforeEdit',
    scope: {kind: 'path', glob: 'cart/**'},
    level: 'reminder',
    stats: {detections: 2, triggers: 1, complied: 1, violated: 0, lastSeen: at},
    evidenceRefs: ['session:99'],
    createdAt: at,
    updatedAt: at,
  };
  const calls: string[] = [];
  const fixture = dialogFixture({
    memories: () => [memory],
    memoryDirectory: () => '/fixture-memory',
    lessons: () => [lesson],
    memoryAction: async action => {
      calls.push(action);
      return {
        callId: 'm',
        name: 'memory',
        status: 'ok',
        content: '# Layout notes\nKeep master-detail crisp.',
      };
    },
  });

  const view = await renderSolid(() => <MemoryDialog />, {client: fixture.client, width: 112, rows: 30});
  try {
    expect(calls).toEqual([]);

    // Open Memory actions (2-column) -> click BreadcrumbBar back to root
    await view.press('\r');
    expect(view.frame()).toContain('← Memories / layout');
    expect(view.frame()).toContain('Read memory');
    expect(calls).toEqual([]);
    const actionsBack = locate(view.frame(), '← Memories');
    await view.mockMouse.click(actionsBack.column + 2, actionsBack.row);
    await view.flush();
    expect(view.frame()).toContain('[Memories (1)]');

    // Open Memory actions -> Read memory -> Memory Detail
    await view.press('\r');
    await view.press('\r');
    await settle();
    expect(calls).toEqual(['read']);
    expect(view.frame()).toContain('# Layout notes');
    expect(view.frame()).toContain('← Memories / layout');
    expect(view.frame()).toContain('Esc back');

    // Click ClickableFooterBar "Esc back" -> returns to Memory actions (with cached preview in right column)
    const escBack = locate(view.frame(), 'Esc back');
    await view.mockMouse.click(escBack.column + 1, escBack.row);
    await view.flush();
    expect(view.frame()).toContain('Read memory');
    expect(view.frame()).toContain('Keep master-detail crisp.');

    // Re-enter Delete memory? (2-column with preview) -> click BreadcrumbBar back to root
    await view.press('\x1b[B'); // Delete memory
    await view.press('\r');
    await settle();
    expect(view.frame()).toContain('Delete memory?');
    expect(view.frame()).toContain('← Memories / layout');
    expect(view.frame()).toContain('│ Keep master-detail crisp.');
    const deleteBack = locate(view.frame(), '← Memories');
    await view.mockMouse.click(deleteBack.column + 2, deleteBack.row);
    await view.flush();
    expect(view.frame()).toContain('[Memories (1)]');

    // Open Memory Detail again and click BreadcrumbBar to jump straight back to root Memories
    await view.press('\r');
    await view.press('\r');
    await settle();
    expect(view.frame()).toContain('← Memories / layout');
    const detailBack = locate(view.frame(), '← Memories');
    await view.mockMouse.click(detailBack.column + 2, detailBack.row);
    await view.flush();
    expect(view.frame()).toContain('[Memories (1)]');

    // Switch to Lessons -> open Lesson actions (2-column) -> View evidence -> click BreadcrumbBar back
    await view.press('\t');
    await view.press('\r');
    expect(view.frame()).toContain('← Lessons / reminder · cart/**');
    expect(view.frame()).toContain('2 detections · 1 triggers · 1 complied · 0 violated');
    expect(view.frame()).toContain('session:99');

    await view.press('\r'); // View evidence
    expect(view.frame()).toContain('Lesson evidence');
    expect(view.frame()).toContain('← Lesson / reminder · cart/**');
    expect(view.frame()).toContain('session:99');

    const evidenceBack = locate(view.frame(), '← Lesson');
    await view.mockMouse.click(evidenceBack.column + 2, evidenceBack.row);
    await view.flush();
    expect(view.frame()).toContain('← Lessons / reminder · cart/**');
    expect(view.frame()).toContain('Disable lesson');

    const lessonActionsBack = locate(view.frame(), '← Lessons');
    await view.mockMouse.click(lessonActionsBack.column + 2, lessonActionsBack.row);
    await view.flush();
    expect(view.frame()).toContain('[Lessons (1) !]');
  } finally {
    await view.unmount();
  }
});

test('full-width ClickableFooterBar prevents left-column wrapping at 120x40 and disabled memory shows StudioProblemCard in Inspector', async () => {
  const at = new Date().toISOString();
  const lesson: Lesson = {
    id: crypto.randomUUID(),
    kind: 'freshReadBeforeEdit',
    scope: {kind: 'path', glob: 'cart/**'},
    level: 'reminder',
    stats: {detections: 2, triggers: 1, complied: 1, violated: 0, lastSeen: at},
    evidenceRefs: ['session:77'],
    createdAt: at,
    updatedAt: at,
  };
  const readCalls: string[] = [];
  const fixture = dialogFixture({
    memories: () => [memory],
    memoryDirectory: () => '/fixture-memory',
    lessons: () => [lesson],
    memoryAction: async action => {
      readCalls.push(action);
      return {callId: 'm', name: 'memory', status: 'ok', content: '# Note'};
    },
  });

  const hosted = await renderSolid(() => <OverlayHost render={() => <MemoryDialog />} />, {
    client: fixture.client,
    width: 120,
    rows: 40,
  });
  try {
    await settle();
    const memFrame = hosted.frame();
    const memFooterLine = memFrame
      .split('\n')
      .find(line => line.includes('Type to filter · ↑/↓ move · Enter select · → actions · Tab tabs · Esc close'));
    expect(memFooterLine).toBeDefined();
    expect(memFooterLine).not.toContain('│');

    // Click Tab tabs in ClickableFooterBar -> switches to Lessons with full-width single-line footer
    const tabBtn = locate(memFrame, 'Tab tabs');
    await hosted.mockMouse.click(tabBtn.column + 1, tabBtn.row);
    await hosted.flush();
    const lessonsFrame = hosted.frame();
    expect(lessonsFrame).toContain('[Lessons (1) !]');
    const lessonsFooterLine = lessonsFrame
      .split('\n')
      .find(line => line.includes('Type to filter · ↑/↓ move · Enter select · → actions · Tab tabs · Esc back'));
    expect(lessonsFooterLine).toBeDefined();
    expect(lessonsFooterLine).not.toContain('│');

    // Click Esc back in Lessons footer -> returns to Memories
    const escBack = locate(lessonsFrame, 'Esc back');
    await hosted.mockMouse.click(escBack.column + 1, escBack.row);
    await hosted.flush();
    expect(hosted.frame()).toContain('[Memories (1)]');
    expect(readCalls).toEqual([]);

    // Click Esc close in Memories footer -> closes overlay
    const escClose = locate(hosted.frame(), 'Esc close');
    await hosted.mockMouse.click(escClose.column + 1, escClose.row);
    await hosted.flush();
    expect(hosted.frame()).not.toContain('Memory');
  } finally {
    await hosted.unmount();
  }

  // Disabled memory directory renders StudioProblemCard in Inspector
  const disabledFixture = dialogFixture({
    memories: () => [],
    memoryDirectory: () => null,
    lessons: () => [],
  });
  const disabledView = await renderSolid(() => <MemoryDialog />, {
    client: disabledFixture.client,
    width: 120,
    rows: 40,
  });
  try {
    await settle();
    const frame = disabledView.frame();
    expect(frame).toContain('⚠ Memories disabled');
    expect(frame).toContain('Enable persistent memory in settings to save notes across');
    expect(frame).toContain('sessions.');
  } finally {
    await disabledView.unmount();
  }
});

test('MemoryDialog fills full-screen 120x40 viewport with ✕ Esc, footerDivider, expanded list, Rich Inspector StudioMetaGrid, zero readMemory calls on highlight, and 40x15 safety', async () => {
  const at = '2026-12-01T00:00:00.000Z';
  const manyMemories: MemoryInfo[] = Array.from({length: 24}, (_, i) => ({
    ...memory,
    name: `note-${String(i + 1).padStart(2, '0')}`,
    description:
      i === 0
        ? 'Persistent project architecture note covering full-height TUI studio layout invariants and zero idle timers.'
        : `Memory entry ${i + 1}`,
    type: i % 2 === 0 ? 'project' : 'feedback',
    usage_count: i === 0 ? 4 : 0,
    unused: i !== 0,
    updated_at: at,
  }));
  const lesson: Lesson = {
    id: crypto.randomUUID(),
    kind: 'freshReadBeforeEdit',
    scope: {kind: 'path', glob: 'cart/**'},
    level: 'reminder',
    stats: {detections: 3, triggers: 2, complied: 2, violated: 0, lastSeen: at},
    evidenceRefs: ['session:11', 'session:12'],
    createdAt: at,
    updatedAt: at,
  };
  const readCalls: string[] = [];
  const fixture = dialogFixture({
    memories: () => manyMemories,
    memoryDirectory: () => '/fixture-memory',
    lessons: () => [lesson],
    memoryAction: async action => {
      readCalls.push(action);
      return {callId: 'm', name: 'memory', status: 'ok', content: '# Full note\nDetails here'};
    },
  });

  const view = await renderSolid(
    () => (
      <OverlayHost
        render={() => (
          <LiveDialog rows={40} fullScreen>
            <MemoryDialog width={120} />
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
    expect(lines[1]).toContain('Memory');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Esc close');
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Expanded full-height list shows >20 memories simultaneously
    expect(frame).toContain('note-01');
    expect(frame).toContain('note-24');

    // Rich Inspector StudioSection + StudioMetaGrid + multiline Summary
    expect(frame).toContain('Memory details');
    expect(frame).toMatch(/Scope\s+project/);
    expect(frame).toMatch(/Usage count\s+used 4 times/);
    expect(frame).toMatch(/Updated\s+2026-12-01/);
    expect(frame).toMatch(/Lessons\s+1 lesson/);
    expect(frame).toMatch(/Folder\s+\/fixture-memory/);
    expect(frame).toContain('Summary');
    expect(frame).toContain('Persistent project architecture note covering');
    expect(frame).toContain('full-height TUI studio layout invariants');
    expect(frame).toContain('Select Read memory to view note content.');

    // Highlighting across multiple memories must trigger 0 readMemory() calls
    await view.press('\x1b[B');
    await view.press('\x1b[B');
    await settle();
    expect(view.frame()).toContain('Memory entry 3');
    expect(readCalls).toEqual([]);

    // Switch to Lessons tab -> keeps 40/40 full-height chrome, Lesson details StudioMetaGrid, and ✕ Esc returns to Memories
    await view.press('\t');
    await settle();
    const lessonsFrame = view.frame();
    const lessonsLines = lessonsFrame.split('\n');
    expect(lessonsLines).toHaveLength(40);
    expect(lessonsLines[1]).toContain('Lessons');
    expect(lessonsLines[1]).toContain('✕ Esc');
    expect(lessonsLines[38]).toContain('─'.repeat(116));
    expect(lessonsLines[39]).toContain('Esc back');
    expect(lessonsFrame).toContain('Lesson details');
    expect(lessonsFrame).toMatch(/Level\s+reminder/);
    expect(lessonsFrame).toMatch(/Scope\s+cart\/\*\*/);

    const lessonsClose = locate(lessonsFrame, '✕ Esc');
    await view.mockMouse.click(lessonsClose.column + 1, lessonsClose.row);
    await view.flush();
    expect(view.frame()).toContain('[Memories (24)]');
    expect(readCalls).toEqual([]);

    // Clicking ✕ Esc on root Memories closes the overlay
    const rootClose = locate(view.frame(), '✕ Esc');
    await view.mockMouse.click(rootClose.column + 1, rootClose.row);
    await view.flush();
    expect(view.frame()).not.toContain('Memory');
  } finally {
    await view.unmount();
  }

  // Narrow 40x15 full-screen stays bounded and omits close chrome / footerDivider
  const narrow = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <MemoryDialog width={40} />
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
  } finally {
    await narrow.unmount();
  }
});
