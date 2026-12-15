/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {Box} from '../../ui/primitives/primitives';
import {cleanup} from '../../testing/feature-harnesses/diff-harness';
import type {WorkspaceDiffReport} from '@cosmew/sdk';
import type {SolidRender} from '../../testing/render-solid';
type TerminalMouseEvent =
  {direction: -1 | 1; column: number; row: number} | {kind: 'click'; column: number; row: number};
import {renderFeature, settle} from '../../testing/feature-harnesses/diff-harness';
import {DiffSidePanel} from './panel/main';
import {Diff} from './views/diff-view';
afterEach(cleanup);
const report: WorkspaceDiffReport = {
  workspace: '/fixture',
  gitAvailable: true,
  base: 'uncommitted',
  capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
  files: ['first.ts', 'second.ts'].map(path => ({
    path,
    status: 'modified',
    additions: 60,
    deletions: 0,
    lines: Array.from({length: 60}, (_, at) => ({
      type: 'add' as const,
      oldLine: null,
      newLine: at + 1,
      content: `${path}-row-${at + 1}`,
    })),
  })),
  totalAdditions: 120,
  totalDeletions: 0,
};
function source() {
  let view: SolidRender;
  return {
    attach(next: SolidRender) {
      view = next;
    },
    async emit(event: TerminalMouseEvent) {
      if ('direction' in event)
        await view.mockMouse.scroll(event.column - 1, event.row - 1, event.direction < 0 ? 'up' : 'down');
      else await view.mockMouse.click(event.column - 1, event.row - 1);
      await view.flush();
    },
  };
}
test('panel click selects files, source cycles, wheel scrolls only inside and close works', async () => {
  const input = source();
  let closed = 0;
  function Harness() {
    const [base, setBase] = createSignal(report.base);
    return (
      <Box width={140}>
        <Box width={86} />
        <DiffSidePanel report={{...report, base: base()}} height={24} onChangeBase={setBase} onClose={() => closed++} />
      </Box>
    );
  }
  const view = await renderFeature(() => (
    <>
      <Harness />
    </>
  ));
  input.attach(view);
  await settle();
  await input.emit({kind: 'click', column: 95, row: 5});
  expect(view.frame()).toContain('second.ts-row-1');
  await input.emit({direction: 1, column: 20, row: 12});
  expect(view.frame()).toContain('second.ts-row-1');
  await input.emit({direction: 1, column: 95, row: 12});
  expect(view.frame()).not.toContain('second.ts-row-1\n');
  expect(view.frame()).toContain('second.ts-row-4');
  await input.emit({kind: 'click', column: 120, row: 2});
  expect(view.frame()).toContain('source: Branch');
  await input.emit({kind: 'click', column: 139, row: 1});
  expect(closed).toBe(1);
});
test('dialog click selects a file and detail arrows scroll instead of changing files', async () => {
  const input = source();
  const view = await renderFeature(() => (
    <>
      <Diff report={report} isActive maxLines={4} width={70} />
    </>
  ));
  await settle();
  input.attach(view);
  await input.emit({kind: 'click', column: 4, row: 3});
  expect(view.frame()).toContain('2/2 second.ts');
  await view.press('\r');
  await settle();
  await view.press('\x1b[B');
  await settle();
  expect(view.frame()).toContain('2/2 second.ts');
  expect(view.frame()).toContain('second.ts-row-2');
  await input.emit({direction: 1, column: 4, row: 4});
  expect(view.frame()).toContain('second.ts-row-5');
});

test('200-file list wheel follows selection; body wheel never changes the selected file', async () => {
  const input = source();
  const many: WorkspaceDiffReport = {
    ...report,
    files: Array.from({length: 200}, (_, i) => ({
      ...report.files[0]!,
      path: `file-${i}.ts`,
      lines: Array.from({length: 60}, (_, j) => ({
        type: 'add' as const,
        oldLine: null,
        newLine: j + 1,
        content: `FILE_${i}_ROW_${j + 1}`,
      })),
    })),
  };
  const view = await renderFeature(() => (
    <>
      <DiffSidePanel report={many} height={30} focused />
    </>
  ));
  await settle();
  input.attach(view);
  for (let i = 0; i < 12; i++) await input.emit({direction: 1, column: 10, row: 7});
  expect(view.frame()).toContain('❯ M file-36.ts');
  expect(view.frame()).toContain('37/200');
  expect(view.frame()).toContain('FILE_36_ROW_1');
  await input.emit({direction: 1, column: 10, row: 20});
  expect(view.frame()).toContain('37/200');
  expect(view.frame()).not.toContain('FILE_36_ROW_1\n');
  expect(view.frame()).toContain('FILE_36_ROW_4');
  await input.emit({kind: 'click', column: 10, row: 8});
  expect(view.frame()).not.toContain('37/200');
});

test('dialog detail Enter and Escape consume their key before the host overlay handlers', async () => {
  const {createKeybindings} = await import('../../contexts/keymap');
  let closed = 0;
  let accepted = 0;
  function Harness() {
    createKeybindings({
      Select: {
        'select:cancel': () => {
          closed++;
        },
        'select:accept': () => {
          accepted++;
        },
      },
    });
    return <Diff report={report} isActive width={70} maxLines={4} />;
  }
  const view = await renderFeature(() => <Harness />);
  await view.press('\r');
  expect(view.frame()).not.toContain('❯ M first.ts');
  await view.press('\r');
  expect(view.frame()).toContain('❯ M first.ts');
  expect(accepted).toBe(0);
  await view.press('\r');
  await view.press('\x1b');
  expect(view.frame()).toContain('❯ M first.ts');
  expect(closed).toBe(0);
  await view.press('\x1b');
  expect(closed).toBe(1);
});
