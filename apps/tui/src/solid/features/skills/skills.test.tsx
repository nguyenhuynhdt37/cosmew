/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import {renderInk, settle} from '../../../ink/testing';
import {dialogFixture} from '../../../ink/features/picker/test-fixture';
import {SkillsDialog as InkSkillsDialog} from '../../../ink/features/skills';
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
    expect(view.frame()).toContain('/audit [name-only]');
    await view.press(' ');
    expect(view.frame()).toContain('/audit [user-only]');
    await view.press('Personal');
    expect(view.frame()).toContain('/review [user-only · locked]');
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
      const ink = renderInk(createElement(InkSkillsDialog, {width, visibleRows: 8, onChange: () => {}}), {fixture});
      Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
      ink.stdout.emit('resize');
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
          expect(stripSearchBody(normalize(solid.frame()))).toBe(stripSearchBody(normalize(ink.lastFrame() ?? '')));
        } else {
          expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
        }
      } finally {
        ink.unmount();
        await solid.unmount();
      }
    });
  }
});
