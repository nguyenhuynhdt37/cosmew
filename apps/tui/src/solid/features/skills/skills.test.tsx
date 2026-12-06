/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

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
