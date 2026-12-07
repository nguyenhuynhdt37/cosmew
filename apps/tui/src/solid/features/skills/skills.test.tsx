/** @jsxImportSource @opentui/solid */
import {describe, expect, spyOn, test} from 'bun:test';

import {ThemeEngine} from '../../../theme/theme';
import {LiveDialog} from '../../ui';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture} from '../../../core/features/picker/test-fixture';

import {renderSolid} from '../../testing/render-solid';
import {SkillsDialog} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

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

test('skills group by source, filter, and cycle visibility with Enter and Space', async () => {
  const fixture = makeFixture();
  const changes: unknown[] = [];
  const view = await renderSolid(() => <SkillsDialog visibleRows={8} onChange={value => changes.push(value)} />, {
    client: fixture.client,
    width: 110,
    rows: 40,
  });
  try {
    expect(view.frame()).toContain('Project');
    expect(view.frame()).toContain('Personal');
    expect(view.frame()).toContain('INVALID_SKILL');
    await view.press('t');
    expect(view.frame()).toContain('tokens');
    await view.press('\r');
    expect(view.frame()).toContain('/audit [Name only]');
    await view.press(' ');
    expect(view.frame()).toContain('/audit [User only]');
    await view.press('Personal');
    expect(view.frame()).toContain('/review [User only · locked]');
    expect(view.frame()).not.toContain('/audit');
    await view.press('\r');
    expect(changes).toEqual([{audit: 'name-only'}, {audit: 'user-invocable-only'}]);
  } finally {
    await view.unmount();
  }
});

describe('SkillsDialog Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const fixture = makeFixture();

      await settle();
      const solid = await renderSolid(() => <SkillsDialog width={width} visibleRows={8} onChange={() => {}} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      try {
        if (width === 40) {
          // Ink shrinks the 2-cell '⌕ ' prefix to 1 cell when a long placeholder wraps at 40 cols;
          // OpenTUI preserves the space. Compare all lines outside that 2-line SearchBox body verbatim.
          const stripSearchBody = (s: string) => s.replace(/│ ⌕[\s\S]*?╰/, '│ ⌕…\n  ╰');
          expect(stripSearchBody(normalize(solid.frame()))).toMatchSnapshot();
        } else {
          expect(normalize(solid.frame())).toMatchSnapshot();
        }
      } finally {
        await solid.unmount();
      }
    });
  }
});

test('SkillsDialog surfaces inline flush errors on Esc without trapping the user and supports retry or discard', async () => {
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
    await view.press('\x1b'); // Esc tries to save & close -> fails -> shows inline error
    await view.flush();
    expect(closed).toBe(0);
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

test('SkillsDialog subtracts SearchBox and diagnostic banner height and paints semantic visibility colors', async () => {
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.initialize();
  const tokens = themeEngine.getActiveTokens();
  const fixture = dialogFixture({
    skills: () => ({
      skills: Array.from({length: 12}, (_, i) => ({
        ...entry,
        name: `skill-${String(i).padStart(2, '0')}`,
        description: `Desc ${i}`,
        source: 'project' as const,
        disableModelInvocation: false,
      })),
      errors: [{code: 'ERR_1'}, {code: 'ERR_2'}],
      warnings: [{code: 'WARN_1'}],
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={18}>
        <SkillsDialog width={80} onChange={() => {}} />
      </LiveDialog>
    ),
    {client: fixture.client, themeEngine, width: 80, rows: 18},
  );
  try {
    expect(view.frame().split('\n').length).toBeLessThanOrEqual(18);
    const hex = (c: {toInts(): number[]}) =>
      '#' +
      c
        .toInts()
        .slice(0, 3)
        .map(v => v.toString(16).padStart(2, '0'))
        .join('');
    // Second skill row (not selected) is Enabled -> success color; ERR_1 -> error color
    const spans = view.captureSpans().lines.flatMap(l => l.spans);
    expect(spans.some(s => s.text.includes('/skill-01 [Enabled]') && hex(s.fg) === tokens.success.toLowerCase())).toBe(
      true,
    );
    expect(spans.some(s => s.text.includes('ERR_1') && hex(s.fg) === tokens.error.toLowerCase())).toBe(true);
  } finally {
    await view.unmount();
  }
});

async function clickFrameText(view: Awaited<ReturnType<typeof renderSolid>>, needle: string) {
  const lines = view.frame().split('\n');
  const y = lines.findIndex(line => line.includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = lines[y]!.indexOf(needle) + 1;
  await view.mockMouse.click(x, y);
  await view.flush();
}

test('Skills Studio filters sources via StudioTabs 1-4, Tab/Shift+Tab, and click without stealing digits while typing a search query', async () => {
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

    // Keys 2/3/4/1 switch source tabs when search query is empty
    await view.press('2');
    expect(view.frame()).toContain('[Project (1)]');
    expect(view.frame()).toContain('/step-2');
    expect(view.frame()).not.toContain('/review');
    expect(view.frame()).not.toContain('/guide');

    await view.press('3');
    expect(view.frame()).toContain('[Personal (1)]');
    expect(view.frame()).toContain('/review');
    expect(view.frame()).not.toContain('/step-2');

    await view.press('4');
    expect(view.frame()).toContain('[Built-in (1)]');
    expect(view.frame()).toContain('/guide');
    expect(view.frame()).not.toContain('/review');

    await view.press('1');
    expect(view.frame()).toContain('[All (3)]');

    // Mouse click on StudioTabs switches source tabs
    await clickFrameText(view, 'Personal (1)');
    expect(view.frame()).toContain('[Personal (1)]');
    expect(view.frame()).toContain('/review');

    await clickFrameText(view, 'All (3)');
    expect(view.frame()).toContain('[All (3)]');

    // Standalone Tab / Shift+Tab rotate tabs
    await view.press('\t');
    expect(view.frame()).toContain('[Project (1)]');
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('[All (3)]');

    // Typing a query containing digits ('step-2') must NOT trigger tab switch
    await view.press('step-2');
    expect(view.frame()).toContain('[All (3)]');
    expect(view.frame()).toContain('⌕ step-2▏');
    expect(view.frame()).toContain('/step-2');
    expect(view.frame()).not.toContain('/review');

    // Esc clears filter, restoring 1-4 shortcuts
    await view.press('\x1b');
    await view.press('3');
    expect(view.frame()).toContain('[Personal (1)]');
  } finally {
    await view.unmount();
  }
});

test('Skills Studio renders semantic StudioOverview counts/tokens and StudioEmptyState when empty', async () => {
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.initialize();
  const tokens = themeEngine.getActiveTokens();
  const fixture = dialogFixture({
    skills: () => ({
      skills: [
        {...entry, name: 'alpha', description: '123456789', source: 'project', disableModelInvocation: false},
        {
          ...entry,
          name: 'beta',
          description: 'Restricted',
          source: 'user',
          visibility: 'name-only',
          disableModelInvocation: false,
        },
        {
          ...entry,
          name: 'gamma',
          description: 'Turned off',
          source: 'system',
          visibility: 'off',
          disableModelInvocation: false,
        },
      ],
      errors: [],
      warnings: [],
    }),
  });
  const view = await renderSolid(() => <SkillsDialog width={116} onChange={() => {}} />, {
    client: fixture.client,
    themeEngine,
    width: 116,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('3 skills · 1 enabled · 1 restricted · 1 disabled · ~3 tokens');
    const hex = (c: {toInts(): number[]}) =>
      '#' +
      c
        .toInts()
        .slice(0, 3)
        .map(v => v.toString(16).padStart(2, '0'))
        .join('');
    const spans = view.captureSpans().lines.flatMap(l => l.spans);
    expect(spans.some(s => s.text.includes('1 enabled') && hex(s.fg) === tokens.success.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('1 restricted') && hex(s.fg) === tokens.warning.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('~3 tokens') && hex(s.fg) === tokens.info.toLowerCase())).toBe(true);

    // Toggling alpha from on -> name-only updates overview counts & active token budget live
    await view.press(' ');
    expect(view.frame()).toContain('3 skills · 2 restricted · 1 disabled · ~0 tokens');
  } finally {
    await view.unmount();
  }

  const emptyFixture = dialogFixture({
    skills: () => ({skills: [], errors: [], warnings: []}),
  });
  const emptyView = await renderSolid(() => <SkillsDialog width={90} onChange={() => {}} />, {
    client: emptyFixture.client,
    width: 90,
    rows: 24,
  });
  try {
    expect(emptyView.frame().replace(/\s+/g, ' ')).toContain(
      'Skills give Cosmew reusable workflows. Add .cosmew/skills/<name>/SKILL.md to create one.',
    );
  } finally {
    await emptyView.unmount();
  }
});

test('Skills Studio ClickableFooterBar clicks sort and save-and-close with zero idle timers', async () => {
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
    expect(initial).toContain('↑/↓ move · Space toggle · → actions · t sort · Esc save and close');
    expect(initial.indexOf('/aaa-short')).toBeLessThan(initial.indexOf('/zzz-long'));

    // Click 't sort' on ClickableFooterBar -> sorts by token size descending
    await clickFrameText(view, 't sort');
    const sorted = view.frame();
    expect(sorted).toContain('· ~24t');
    expect(sorted.indexOf('/zzz-long')).toBeLessThan(sorted.indexOf('/aaa-short'));

    // Toggle highlighted skill, then click 'Esc save and close' -> flushes and closes
    await view.press(' ');
    await clickFrameText(view, 'Esc save and close');
    await view.flush();
    expect(flushed).toBe(1);
    expect(closed).toBe(1);
    expect(intervalSpy).not.toHaveBeenCalled();
  } finally {
    intervalSpy.mockRestore();
    await view.unmount();
  }
});

test('Skills Studio fills full-screen 120x40 viewport with expanded list, footerDivider, Rich Inspector StudioMetaGrid, and ✕ Esc flush-on-close', async () => {
  let flushed = 0;
  let closed = 0;
  const fixture = dialogFixture({
    skills: () => ({
      skills: [
        {
          path: '/fixture/.cosmew/skills/audit-00/SKILL.md',
          directory: '/fixture/.cosmew/skills/audit-00',
          shortPath: '.cosmew/skills/audit-00/SKILL.md',
          name: 'audit-00',
          description: 'Run thorough security and architectural checks across workspace files before shipping.',
          source: 'project',
          disableModelInvocation: false,
        },
        {
          path: '/fixture/.cosmew/skills/audit-01/SKILL.md',
          directory: '/fixture/.cosmew/skills/audit-01',
          shortPath: '~/.cosmew/skills/audit-01/SKILL.md',
          name: 'audit-01',
          description: 'Manual user-only release checklist.',
          source: 'user',
          disableModelInvocation: true,
        },
        ...Array.from({length: 18}, (_, i) => ({
          ...entry,
          name: `audit-${String(i + 2).padStart(2, '0')}`,
          description: `Workflow skill number ${i + 2}`,
          source: 'project' as const,
          disableModelInvocation: false,
        })),
      ],
      errors: [{code: 'WARN_FRONTMATTER', path: '.cosmew/skills/audit-00/SKILL.md'}],
      warnings: [],
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <SkillsDialog
          width={120}
          onChange={() => {}}
          onFlush={async () => {
            flushed++;
            return true;
          }}
          onClose={() => closed++}
        />
      </LiveDialog>
    ),
    {client: fixture.client, width: 120, rows: 40},
  );
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('Skills');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Esc save and close');
    // Inspector border stretches down to the rows immediately above footerDivider.
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Expanded fullScreen visibleRows renders many more than 16 skills at once.
    expect(frame).toContain('/audit-00 [Enabled]');
    expect(frame).toContain('/audit-18 [Enabled]');

    // Rich Inspector renders StudioSection + StudioMetaGrid + Description + Visibility mode + diagnostics.
    expect(frame).toContain('Details');
    expect(frame).toMatch(/Visibility\s+Enabled/);
    expect(frame).toMatch(/Source\s+Project/);
    expect(frame).toMatch(/Size\s+~\d+ tokens/);
    expect(frame).toMatch(/Model call\s+Allowed/);
    expect(frame).toMatch(/File path\s+\.cosmew\/skills\/audit-00\/SKILL\.md/);
    expect(frame).toContain('Description');
    expect(frame).toContain('Run thorough security and architectural');
    expect(frame).toContain('Visibility mode');
    expect(frame).toContain('Shown to you and loaded automatically when relevant.');
    expect(frame).toContain('⚠ WARN_FRONTMATTER');

    // Switch to user tab to inspect locked skill (Model call: User only).
    await view.press('3');
    const userFrame = view.frame();
    expect(userFrame).toMatch(/Model call\s+User only/);
    expect(userFrame).toContain('Locked by skill author (disableModelInvocation).');

    // Return to Project tab, toggle visibility, and click top-right ✕ Esc -> must flush changes before closing.
    await view.press('2');
    await view.press(' ');
    await clickFrameText(view, '✕ Esc');
    await view.flush();
    expect(flushed).toBe(1);
    expect(closed).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('Skills Studio stays safe and hides full-screen close chrome and footerDivider at 40x15', async () => {
  const fixture = makeFixture();
  const view = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <SkillsDialog width={40} onChange={() => {}} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(frame).not.toContain('✕ Esc');
    expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
    expect(lines[14]).toContain('Esc save and close');
    expect(frame).toContain('[All(2)] Proj(1) User(1) Sys(0)');
  } finally {
    await view.unmount();
  }
});
