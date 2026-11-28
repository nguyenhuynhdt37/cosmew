/** @jsxImportSource @opentui/solid */
import {afterEach, describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import {buildKeymap, keymapStore} from '../../../ink/hooks/keymap';
import {renderInk, settle} from '../../../ink/testing';
import {TaskOutput as InkTaskOutput} from '../../../ink/features/background-tasks/output';
import {renderSolid} from '../../testing/render-solid';
import {TaskOutput} from './output';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

afterEach(() => {
  keymapStore.reset();
});

test('long Unicode output is sanitized and paged by terminal rows rather than raw lines', async () => {
  const view = await renderSolid(
    () => (
      <TaskOutput
        text={'中'.repeat(200) + '\nLATEST\x1b]52;c;hidden\x07'}
        width={20}
        visibleRows={2}
        onBack={() => {}}
      />
    ),
    {width: 20, rows: 20},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('LATEST');
    expect(frame).not.toContain('hidden');
    expect(frame.split('\n')).toHaveLength(3);
    for (const row of frame.split('\n')) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(20);
  } finally {
    await view.unmount();
  }
});

test('follow action and its hint honor live user key remapping', async () => {
  const text = Array.from({length: 10}, (_, i) => `line-${i}`).join('\n');
  const view = await renderSolid(() => <TaskOutput text={text} width={40} visibleRows={2} onBack={() => {}} />, {
    width: 40,
    rows: 20,
  });
  try {
    await view.press('\x1b[A');
    expect(view.frame()).not.toContain('line-9');
    keymapStore.set(
      buildKeymap(JSON.stringify({bindings: [{context: 'Select', bindings: {end: null, f: 'select:last'}}]})),
    );
    await view.flush();
    expect(view.frame()).toContain('f follow');
    await view.press('\x1b[F');
    expect(view.frame()).not.toContain('line-9');
    await view.press('f');
    expect(view.frame()).toContain('line-9');
    expect(view.frame()).toContain('following');
  } finally {
    await view.unmount();
  }
});

describe('TaskOutput Ink/Solid frame equivalence', () => {
  const text = Array.from({length: 10}, (_, i) => `line-${i}`).join('\n');
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const ink = renderInk(createElement(InkTaskOutput, {text, width, visibleRows: 4, onBack: () => {}}));
      Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
      ink.stdout.emit('resize');
      await settle();
      const solid = await renderSolid(
        () => <TaskOutput text={text} width={width} visibleRows={4} onBack={() => {}} />,
        {
          width,
          rows: 20,
        },
      );
      try {
        expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
      } finally {
        ink.unmount();
        await solid.unmount();
      }
    });
  }
});
