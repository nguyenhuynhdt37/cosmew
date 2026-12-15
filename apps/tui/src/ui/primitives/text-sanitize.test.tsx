/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {renderSolid} from '../../testing/render-solid';
import {Text} from './primitives';

// File names, branch names and tool output are untrusted: a repository can name a file with terminal
// control sequences. Every Text must render them inert (no ESC/BEL/C1 bytes reach the terminal).
const hostile = 'a\x1b[2J\x1b]0;pwned\x07b\x9bc\u202ed';

test('Text strips terminal control sequences from plain string children', async () => {
  const view = await renderSolid(() => <Text>{hostile}</Text>, {width: 40, rows: 3});
  const frame = view.frame();
  expect(frame).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e]/);
  expect(frame).toContain('abcd');
  await view.unmount();
});

test('Text strips control sequences from interpolated and nested children', async () => {
  const path = `src/${hostile}.ts`;
  const view = await renderSolid(
    () => (
      <Text>
        <Text bold>{`1/2 ${path}`}</Text>
        <Text>{` ← ${hostile}`}</Text>
      </Text>
    ),
    {width: 60, rows: 3},
  );
  const frame = view.frame();
  expect(frame).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e]/);
  expect(frame).toContain('1/2 src/abcd.ts');
  await view.unmount();
});
