/** @jsxImportSource @opentui/solid */
import {afterEach, describe, expect, test} from 'bun:test';

import {buildKeymap} from '../../keymap/keymap';
import {keymapStore} from '../../keymap/store';
import {settle} from '../../testing/wait';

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
      await settle();
      const solid = await renderSolid(
        () => <TaskOutput text={text} width={width} visibleRows={4} onBack={() => {}} />,
        {
          width,
          rows: 20,
        },
      );
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });
  }
});

test('TaskOutput Top and Follow pills respond to primary mouse clicks and ignore right/modified clicks', async () => {
  const locate = (frame: string, needle: string) => {
    const lines = frame.split('\n');
    for (let row = 0; row < lines.length; row++) {
      const index = lines[row]!.indexOf(needle);
      if (index >= 0) return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
    throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
  };
  const text = Array.from({length: 12}, (_, i) => `line-${i}`).join('\n');
  const view = await renderSolid(() => <TaskOutput text={text} width={50} visibleRows={4} onBack={() => {}} />, {
    width: 50,
    rows: 20,
  });
  try {
    expect(view.frame()).toContain('line-11');
    expect(view.frame()).toContain('[↑ Top]');
    expect(view.frame()).not.toContain('[⇣ Follow]');

    // Right click and Shift+click are ignored
    const topPos = locate(view.frame(), '[↑ Top]');
    await view.mockMouse.click(topPos.column + 2, topPos.row, 2);
    await view.mockMouse.click(topPos.column + 2, topPos.row, 0, {modifiers: {shift: true}});
    await view.flush();
    expect(view.frame()).toContain('line-11');

    // Primary click jumps to top and exposes [⇣ Follow]
    await view.mockMouse.click(topPos.column + 2, topPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('line-0');
    expect(view.frame()).toContain('[⇣ Follow]');
    expect(view.frame()).not.toContain('[↑ Top]');

    // Primary click on [⇣ Follow] returns to tail and resumes following
    const followPos = locate(view.frame(), '[⇣ Follow]');
    await view.mockMouse.click(followPos.column + 2, followPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('line-11');
    expect(view.frame()).toContain('following');
    expect(view.frame()).not.toContain('[⇣ Follow]');
  } finally {
    await view.unmount();
  }
});
