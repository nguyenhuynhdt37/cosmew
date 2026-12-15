/** @jsxImportSource @opentui/solid */
import {describe, expect, spyOn, test} from 'bun:test';

import {ThemeEngine} from '../../theme/engine';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {dialogFixture} from '../../testing/dialog-fixture';
import {renderSolid} from '../../testing/render-solid';
import {SkillsDialog} from './main';

const entry = {
  path: '/fixture/SKILL.md',
  directory: '/fixture',
  shortPath: 'skills/review',
};

function makeFixture() {
  return dialogFixture({
    skills: () => ({
      skills: [
        {...entry, name: 'audit', description: 'Audit state', source: 'project', disableModelInvocation: false},
        {...entry, name: 'review', description: 'Review changes', source: 'user', disableModelInvocation: true},
      ],
      errors: [{code: 'INVALID_SKILL'}],
      warnings: [],
    }),
  });
}

async function clickFrameText(view: Awaited<ReturnType<typeof renderSolid>>, needle: string) {
  const lines = view.frame().split('\n');
  const y = lines.findIndex(line => line.includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = lines[y]!.indexOf(needle) + 1;
  await view.mockMouse.click(x, y);
  await view.flush();
}

test('Vietnamese skills list and visibility selector keep skill names and descriptions readable', async () => {
  const {client} = makeFixture();
  client.updateUserPreferences({uiLanguage: 'vi'});
  const view = await renderSolid(() => <SkillsDialog width={110} onChange={() => {}} />, {
    client,
    width: 110,
    rows: 40,
  });
  try {
    expect(view.frame()).toContain('Tìm kỹ năng…');
    expect(view.frame()).toContain('Audit state');
    expect(view.frame()).toContain('Đã bật ✓');
    await view.press('\r');
    expect(view.frame()).toContain('Hiển thị · /audit');
    expect(view.frame()).toContain('Chỉ người dùng gọi');
  } finally {
    await view.unmount();
  }
});

test('skills render 1-column OpenCode studio: group by source, Space cycles visibility, Enter opens visibility stack, live search filters without /', async () => {
  const fixture = makeFixture();
  const changes: unknown[] = [];
  const view = await renderSolid(() => <SkillsDialog width={110} onChange={value => changes.push(value)} />, {
    client: fixture.client,
    width: 110,
    rows: 40,
  });
  try {
    const initial = view.frame();
    expect(initial).toContain('Search skills…');
    expect(initial).toContain('PROJECT');
    expect(initial).toContain('PERSONAL');
    expect(initial).toContain('audit');
    expect(initial).toContain('Enabled ✓');
    expect(initial).toContain('review');
    expect(initial).toContain('User only · locked');
    expect(initial).toContain('INVALID_SKILL');
    // No 2-column Master-Detail split box borders
    expect(initial).not.toContain('┌');
    expect(initial).not.toContain('│');

    // Space when query is empty cycles visibility directly: on -> name-only
    await view.press(' ');
    expect(view.frame()).toContain('Name only');
    expect(changes).toEqual([{audit: 'name-only'}]);

    // Enter opens 4-mode Visibility stack with Esc backing up 1 step
    await view.press('\r');
    const stackFrame = view.frame();
    expect(stackFrame).toContain('Visibility · /audit');
    expect(stackFrame).toContain('● Name only');
    expect(stackFrame).toContain('User only');
    expect(stackFrame).toContain('Disabled');

    // Down arrow to User only -> Enter applies and returns to Skills list
    await view.press('\x1b[B');
    await view.press('\r');
    expect(view.frame()).toContain('Search skills…');
    expect(view.frame()).toContain('User only');
    expect(changes).toEqual([{audit: 'name-only'}, {audit: 'user-invocable-only'}]);

    // Live search directly without pressing '/' filters to Personal / review
    await view.press('Personal');
    const filtered = view.frame();
    expect(filtered).toContain('review');
    expect(filtered).toContain('User only · locked');
    expect(filtered).not.toContain('Audit state');

    // Enter on locked skill opens details viewer; Esc returns to list
    await view.press('\r');
    expect(view.frame()).toContain('Skill · /review');
    expect(view.frame()).toContain('locked by skill author');
    await view.press('\x1b');
    expect(view.frame()).toContain('review');

    // First Esc clears search query instead of closing dialog
    await view.press('\x1b');
    expect(view.frame()).toContain('Audit state');
    expect(changes).toEqual([{audit: 'name-only'}, {audit: 'user-invocable-only'}]);
  } finally {
    await view.unmount();
  }
});

test('SkillsDialog keeps Space inside live search queries while Ctrl+Space still toggles visibility', async () => {
  const changes: unknown[] = [];
  const fixture = dialogFixture({
    skills: () => ({
      skills: [
        {
          ...entry,
          name: 'alpha-one',
          description: 'my skill tool',
          source: 'project',
          disableModelInvocation: false,
        },
        {
          ...entry,
          name: 'beta-two',
          description: 'other helper',
          source: 'project',
          disableModelInvocation: false,
        },
      ],
      errors: [],
      warnings: [],
    }),
  });
  const view = await renderSolid(() => <SkillsDialog width={100} onChange={c => changes.push(c)} />, {
    client: fixture.client,
    width: 100,
    rows: 30,
  });
  try {
    await view.press('my skill');
    expect(changes).toEqual([]);
    expect(view.frame()).toContain('alpha-one');
    expect(view.frame()).not.toContain('beta-two');
    expect(view.frame()).toContain('ctrl+space');

    // Ctrl+Space toggles even while search query is non-empty
    await view.press('\x00');
    expect(changes).toEqual([{'alpha-one': 'name-only'}]);
    expect(view.frame()).toContain('Name only');
  } finally {
    await view.unmount();
  }
});

test('SkillsDialog surfaces inline flush errors via OpenDialogConfirm without trapping the user and supports retry or discard', async () => {
  const fixture = makeFixture();
  let failFlush = true;
  let closed = 0;
  let latestChanges: Record<string, string> = {};
  const view = await renderSolid(
    () => (
      <SkillsDialog
        width={90}
        onChange={c => {
          latestChanges = c;
        }}
        onFlush={async () => !failFlush}
        onClose={() => closed++}
      />
    ),
    {client: fixture.client, width: 90, rows: 30},
  );
  try {
    await view.press(' '); // audit: name-only
    expect(latestChanges).toEqual({audit: 'name-only'});
    await view.press('\x1b'); // Esc tries to save & close -> fails -> shows OpenDialogConfirm
    await view.flush();
    expect(closed).toBe(0);
    expect(view.frame()).toContain('Could not save skills');
    expect(view.frame()).toContain('Could not save skill visibility changes.');
    expect(view.frame()).toContain('Retry save');
    expect(view.frame()).toContain('Discard changes & close');

    // Esc a second time discards changes & closes cleanly
    await view.press('\x1b');
    expect(latestChanges).toEqual({});
    expect(closed).toBe(1);
  } finally {
    await view.unmount();
  }

  // Retry succeeds when backend recovers
  failFlush = true;
  closed = 0;
  const retryView = await renderSolid(
    () => (
      <SkillsDialog
        width={90}
        onChange={c => {
          latestChanges = c;
        }}
        onFlush={async () => !failFlush}
        onClose={() => closed++}
      />
    ),
    {client: fixture.client, width: 90, rows: 30},
  );
  try {
    await retryView.press(' ');
    await retryView.press('\x1b');
    await retryView.flush();
    expect(retryView.frame()).toContain('Retry save');
    failFlush = false;
    await retryView.press('\r');
    await retryView.flush();
    expect(closed).toBe(1);
  } finally {
    await retryView.unmount();
  }
});

test('SkillsDialog filters source tabs via Tab/Shift+Tab and click, and yields Tab when embedded', async () => {
  const fixture = dialogFixture({
    skills: () => ({
      skills: [
        {
          ...entry,
          shortPath: 'skills/step-2',
          name: 'step-2',
          description: 'Second step check',
          source: 'project',
          disableModelInvocation: false,
        },
        {
          ...entry,
          shortPath: 'skills/review',
          name: 'review',
          description: 'Review changes',
          source: 'user',
          disableModelInvocation: true,
        },
        {
          ...entry,
          shortPath: 'skills/guide',
          name: 'guide',
          description: 'Built-in guide',
          source: 'system',
          disableModelInvocation: false,
        },
      ],
      errors: [],
      warnings: [],
    }),
  });
  const view = await renderSolid(() => <SkillsDialog width={116} onChange={() => {}} />, {
    client: fixture.client,
    width: 116,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('[All (3)]');
    expect(view.frame()).toContain('Project (1)');
    expect(view.frame()).toContain('Personal (1)');
    expect(view.frame()).toContain('Built-in (1)');

    // Standalone Tab / Shift+Tab rotate source tabs
    await view.press('\t');
    expect(view.frame()).toContain('[Project (1)]');
    expect(view.frame()).toContain('step-2');
    expect(view.frame()).not.toContain('Review changes');

    await view.press('\t');
    expect(view.frame()).toContain('[Personal (1)]');
    expect(view.frame()).toContain('review');
    expect(view.frame()).not.toContain('Second step check');

    await view.press('\x1b[Z');
    expect(view.frame()).toContain('[Project (1)]');

    // Mouse click switches tabs directly
    await clickFrameText(view, 'Built-in (1)');
    expect(view.frame()).toContain('[Built-in (1)]');
    expect(view.frame()).toContain('guide');

    await clickFrameText(view, 'All (3)');
    expect(view.frame()).toContain('[All (3)]');

    // Typing digits ('step-2') filters live instead of stealing digits
    await view.press('step-2');
    expect(view.frame()).toContain('step-2');
    expect(view.frame()).not.toContain('Review changes');
  } finally {
    await view.unmount();
  }

  // Embedded mode renders clickable tabs in subheader while yielding Tab to parent Extensions Hub
  const embedded = await renderSolid(() => <SkillsDialog embedded width={110} onChange={() => {}} />, {
    client: fixture.client,
    width: 110,
    rows: 30,
  });
  try {
    expect(embedded.frame()).toContain('[All (3)]');
    await embedded.press('\t');
    expect(embedded.frame()).toContain('[All (3)]');
    await clickFrameText(embedded, 'Personal (1)');
    expect(embedded.frame()).toContain('[Personal (1)]');
  } finally {
    await embedded.unmount();
  }
});

test('SkillsDialog sorts by token budget via Ctrl+S and footer click, flushes on esc click, and creates zero idle timers', async () => {
  const intervalSpy = spyOn(globalThis, 'setInterval');
  let flushed = 0;
  let closed = 0;
  const fixture = dialogFixture({
    skills: () => ({
      skills: [
        {...entry, name: 'aaa-short', description: 'Short', source: 'project', disableModelInvocation: false},
        {
          ...entry,
          name: 'zzz-long',
          description: 'A much longer skill description that consumes significantly more tokens',
          source: 'project',
          disableModelInvocation: false,
        },
      ],
      errors: [],
      warnings: [],
    }),
  });
  const view = await renderSolid(
    () => (
      <SkillsDialog
        width={116}
        onChange={() => {}}
        onFlush={async () => {
          flushed++;
          return true;
        }}
        onClose={() => closed++}
      />
    ),
    {client: fixture.client, width: 116, rows: 30},
  );
  try {
    const initial = view.frame();
    expect(initial).toContain('sort tokens');
    expect(initial).toContain('ctrl+s');
    expect(initial.indexOf('aaa-short')).toBeLessThan(initial.indexOf('zzz-long'));

    // Ctrl+S toggles sort by token budget descending
    await view.press('\x13');
    const sorted = view.frame();
    expect(sorted).toContain('~24t');
    expect(sorted).toContain('sort name');
    expect(sorted.indexOf('zzz-long')).toBeLessThan(sorted.indexOf('aaa-short'));

    // Clicking 'sort name' in raised footer restores alphabetical sort
    await clickFrameText(view, 'sort name');
    expect(view.frame().indexOf('aaa-short')).toBeLessThan(view.frame().indexOf('zzz-long'));

    // Toggle visibility, then click top-right 'esc save' -> flushes and closes cleanly
    await view.press(' ');
    expect(view.frame()).toContain('esc save');
    await clickFrameText(view, 'esc save');
    await view.flush();
    expect(flushed).toBe(1);
    expect(closed).toBe(1);
    expect(intervalSpy).not.toHaveBeenCalled();
  } finally {
    intervalSpy.mockRestore();
    await view.unmount();
  }
});

test('SkillsDialog fills full-screen 120x40 viewport with semantic colors, live token budget, and empty guidance', async () => {
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.initialize();
  const tokens = themeEngine.getActiveTokens();
  const hex = (c: {toInts(): number[]}) =>
    '#' +
    c
      .toInts()
      .slice(0, 3)
      .map(v => v.toString(16).padStart(2, '0'))
      .join('');

  const fixture = dialogFixture({
    skills: () => ({
      skills: [
        {
          path: '/fixture/.cosmew/skills/audit-00/SKILL.md',
          directory: '/fixture/.cosmew/skills/audit-00',
          shortPath: '.cosmew/skills/audit-00/SKILL.md',
          name: 'audit-00',
          description: '123456789',
          source: 'project',
          disableModelInvocation: false,
        },
        {
          ...entry,
          name: 'beta',
          description: 'Restricted',
          source: 'user',
          visibility: 'name-only',
          disableModelInvocation: false,
        },
        ...Array.from({length: 18}, (_, i) => ({
          ...entry,
          name: `audit-${String(i + 2).padStart(2, '0')}`,
          description: `Workflow skill number ${i + 2}`,
          source: 'project' as const,
          disableModelInvocation: false,
        })),
      ],
      errors: [{code: 'ERR_FRONTMATTER', path: '.cosmew/skills/audit-00/SKILL.md'}],
      warnings: [],
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <SkillsDialog width={120} onChange={() => {}} />
      </LiveDialog>
    ),
    {client: fixture.client, themeEngine, width: 120, rows: 40},
  );
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(120);
    expect(frame).toContain('┃');
    expect(frame).toContain('audit-00');
    expect(frame).toContain('audit-18');
    expect(frame).toContain('.cosmew/skills/audit-00/SKILL.md');
    expect(frame).toContain('Shown to you and loaded automatically when relevant.');
    expect(frame).toContain('⚠ ERR_FRONTMATTER');
    expect(frame).not.toContain('┌');

    const spans = view.captureSpans().lines.flatMap(l => l.spans);
    expect(spans.some(s => s.text.includes('Enabled ✓') && hex(s.fg) === tokens.success.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('Name only') && hex(s.fg) === tokens.warning.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('ERR_FRONTMATTER') && hex(s.fg) === tokens.error.toLowerCase())).toBe(true);
  } finally {
    await view.unmount();
  }

  // Empty catalog renders guidance cleanly
  const emptyFixture = dialogFixture({skills: () => ({skills: [], errors: [], warnings: []})});
  const emptyView = await renderSolid(() => <SkillsDialog width={90} onChange={() => {}} />, {
    client: emptyFixture.client,
    width: 90,
    rows: 24,
  });
  try {
    expect(emptyView.frame().replace(/\s+/g, ' ')).toContain('.cosmew/skills/<name>/SKILL.md');
  } finally {
    await emptyView.unmount();
  }
});

describe('SkillsDialog responsive bounds across 40, 80, and 120 columns', () => {
  for (const [width, rows] of [
    [40, 15],
    [80, 24],
    [120, 40],
  ] as const) {
    test(`fits cleanly within ${width}x${rows} without overflow`, async () => {
      const fixture = makeFixture();
      const view = await renderSolid(
        () => (
          <LiveDialog rows={rows} fullScreen>
            <SkillsDialog width={width} onChange={() => {}} />
          </LiveDialog>
        ),
        {client: fixture.client, width, rows},
      );
      try {
        const frame = view.frame();
        const lines = frame.split('\n');
        expect(lines.length).toBeLessThanOrEqual(rows);
        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
        expect(frame).toContain('audit');
        expect(frame).toContain('esc');
        if (width === 40) {
          expect(frame).toContain('Proj (1)');
          expect(frame).toContain('User (1)');
        } else {
          expect(frame).toContain('Project (1)');
          expect(frame).toContain('Personal (1)');
        }
      } finally {
        await view.unmount();
      }
    });
  }
});
