/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {cleanup} from '../../testing/feature-harnesses/diff-harness';
import type {WorkspaceDiffReport} from '@cosmew/sdk';
import {renderFeature, settle, waitForFrame} from '../../testing/feature-harnesses/diff-harness';
import {DiffSidePanel} from './panel/main';
import {Diff} from './views/diff-view';
import {DiffView} from '../../ui/content/diff';
afterEach(cleanup);
const many: WorkspaceDiffReport = {
  workspace: '/fixture',
  gitAvailable: true,
  totalAdditions: 200,
  totalDeletions: 0,
  files: Array.from({length: 200}, (_, i) => ({
    path: `src/file-${String(i).padStart(3, '0')}.ts`,
    status: 'modified',
    additions: 1,
    deletions: 0,
    lines: [{type: 'add', oldLine: null, newLine: 1, content: `BODY_${i}`}],
  })),
};
for (const dialog of [false, true])
  test(`${dialog ? 'dialog' : 'panel'} selection follows paging and edges through 200 files`, async () => {
    const view = await renderFeature(() =>
      dialog ? <Diff report={many} width={70} isActive /> : <DiffSidePanel report={many} height={30} focused />,
    );
    await settle();
    expect(view.frame()).toContain('❯ M src/file-000.ts');
    await view.press('\x1b[6~');
    await settle();
    expect(view.frame()).toContain('BODY_8');
    expect(view.frame()).toContain('9/200');
    await view.press('\x1b[5~');
    await waitForFrame(view, frame => frame.includes('❯ M src/file-000.ts'));
    await view.press('G');
    await settle();
    expect(view.frame()).toContain('❯ M src/file-199.ts');
    expect(view.frame()).toContain('BODY_199');
    expect(view.frame()).toContain('200/200');
    await view.press('k');
    await settle();
    expect(view.frame()).toContain('❯ M src/file-198.ts');
    await view.press('g');
    await settle();
    expect(view.frame()).toContain('BODY_0');
    await view.press('\x1b[F');
    await waitForFrame(view, frame => frame.includes('❯ M src/file-199.ts'));
    await view.press('\x1b[H');
    await waitForFrame(view, frame => frame.includes('❯ M src/file-000.ts'));
    expect(view.frame()).not.toContain('opt+↓');
  });
test('300 character lines wrap with a blank gutter and no repeated sign, including wide cells', async () => {
  const content = '界😀'.repeat(75);
  const view = await renderFeature(() => <DiffView diff={`@@ -0,0 +138,1 @@\n+${content}`} width={40} />);
  await settle();
  const rows = view.frame()!.split('\n');
  expect(rows[0]).toStartWith(' 138 +');
  expect(rows.slice(1).every(row => row.startsWith('      ') && !row.includes('+'))).toBe(true);
  expect(rows.every(row => Bun.stringWidth(row) <= 40)).toBe(true);
  expect(rows.join('').replace(/\s|138|\+/g, '')).toBe(content);
});

test('generated group toggles without hiding ordinary files or leaving selection offscreen', async () => {
  const report = {
    ...many,
    files: [many.files[0]!, ...many.files.slice(1, 15).map(file => ({...file, path: `tests/generated/${file.path}`}))],
  };
  const view = await renderFeature(() => <DiffSidePanel report={report} height={30} focused />);
  await settle();
  expect(view.frame()).toContain('14 tests/generated (hide)');
  await view.press('t');
  await settle();
  expect(view.frame()).toContain('14 tests/generated (show)');
  expect(view.frame()).not.toContain('tests/generated/src/');
  await view.press('t');
  await settle();
  expect(view.frame()).toContain('14 tests/generated (hide)');
});
test('body viewport wraps a 300 character line without mounting thousands of rows', async () => {
  const diff =
    `@@ -0,0 +1,3001 @@\n+${'x'.repeat(300)}\n` + Array.from({length: 3000}, (_, i) => `+LINE_${i}`).join('\n');
  const view = await renderFeature(() => <DiffView diff={diff} width={40} viewportRows={5} offset={2} />);
  await settle();
  expect(view.frame()!.split('\n')).toHaveLength(5);
  expect(view.frame()).not.toContain('+');
  expect(view.frame()).not.toContain('LINE_');
  await view.rerender(() => <DiffView diff={diff} width={40} viewportRows={5} offset={3000} />);
  await settle();
  expect(view.frame()).toContain('LINE_299');
});

test('selection keeps two visible neighbours when returning toward the start', async () => {
  const view = await renderFeature(() => <DiffSidePanel report={many} height={30} focused />);
  await settle();
  await view.press('\x1b[6~');
  await settle();
  await view.press('\x1b[6~');
  await settle();
  await view.press('k');
  await settle();
  await view.press('k');
  await settle();
  expect(view.frame()).toContain('❯ M src/file-014.ts');
  expect(view.frame()).not.toContain('src/file-009.ts');
  expect(view.frame()).toContain('↑ 11 more above');
  expect(view.frame()).toContain('  M src/file-012.ts');
  expect(view.frame()).toContain('  M src/file-016.ts');
  expect(view.frame()).toContain('↑/k · PgUp');
});

test('wrapped diff source retains spaces and keeps joined emoji intact', async () => {
  const source = ' '.repeat(30) + '👩‍💻'.repeat(30) + ' '.repeat(32) + 'end';
  const view = await renderFeature(() => <DiffView diff={`@@ -0,0 +1,1 @@\n+${source}`} width={20} />);
  await settle();
  const rows = view.frame()!.split('\n');
  expect(
    rows.map((row, i) => (row + (i < rows.length - 1 ? ' '.repeat(20 - Bun.stringWidth(row)) : '')).slice(4)).join(''),
  ).toBe(source);
  expect(rows.every(row => Bun.stringWidth(row) <= 20 && !row.endsWith('‍') && !row.slice(4).startsWith('💻'))).toBe(
    true,
  );
});

test('workspace hunk headers and the end of a large file remain reachable', async () => {
  const content = 'x'.repeat(1000);
  const file = {
    ...many.files[0]!,
    lines: [
      {type: 'hunk' as const, oldLine: null, newLine: null, content: '@@ -0,0 +1,301 @@ function original()'},
      ...Array.from({length: 301}, (_, i) => ({
        type: 'add' as const,
        oldLine: null,
        newLine: i + 1,
        content: i === 300 ? 'LAST_WORKSPACE_LINE' : content,
      })),
    ],
  };
  const view = await renderFeature(() => <DiffSidePanel report={{...many, files: [file]}} focused />);
  await settle();
  expect(view.frame()).toContain('@@ -0,0 +1,301 @@ function original()');
  await view.press('\r');
  await settle();
  await view.press('\x1b[F');
  await settle();
  expect(view.frame()).toContain('LAST_WORKSPACE_LINE');
});
