/** @jsxImportSource @opentui/solid */
import {expect, test, spyOn} from 'bun:test';
import {createEffect, createSignal, Show} from 'solid-js';
import {createElement} from 'react';
import {FutrynError} from '@cosmew/contracts';
import {PickerDialog, TextEntry, Detail, useDialogTask, useDialogRefresh, describeDialogError} from '.';
import {renderSolid} from '../../testing/render-solid';
import {useOverlay} from '../../contexts/overlay';
import {TextLine} from '../../ui';
import {dialogFixture} from '../../../ink/features/picker/test-fixture';
import {renderInk, settle} from '../../../ink/testing';
import * as inkSize from '../../../ink/hooks/use-terminal-size';
import {PickerDialog as InkPicker, TextEntry as InkEntry, Detail as InkDetail} from '../../../ink/features/picker';

const enter = '\r';
const down = '\x1b[B';

test('picker filters narrow Unicode content and strips terminal injection', async () => {
  const selected: string[] = [];
  const view = await renderSolid(
    () => (
      <PickerDialog
        title="Pick"
        width={20}
        items={[
          {id: 'x', label: '你好 hello\x1b]52;c;bad\x07'},
          {id: 'y', label: 'Beta'},
        ]}
        onSelect={item => selected.push(item.id)}
      />
    ),
    {width: 20},
  );
  try {
    expect(view.frame()).not.toContain('bad');
    await view.press('Beta');
    await view.press(enter);
    expect(selected).toEqual(['y']);
  } finally {
    await view.unmount();
  }
  const small = await renderSolid(() => <PickerDialog title="Small" width={8} items={[]} onSelect={() => {}} />, {
    width: 8,
  });
  try {
    expect(small.frame()).toContain('▔');
    expect(small.frame()).not.toContain('╭');
  } finally {
    await small.unmount();
  }
});

test('hidden entry masks pasted secrets, deletes a Unicode code point, submits once and clears', async () => {
  const submitted: string[] = [];
  const view = await renderSolid(() => <TextEntry label="API key" hidden onSubmit={value => submitted.push(value)} />);
  try {
    await view.press('private🔐');
    expect(view.frame()).not.toContain('private');
    expect(view.frame()).toContain('••••••••');
    await view.press('\x7f');
    await view.press(enter);
    await view.press(enter);
    expect(submitted).toEqual(['private']);
    expect(view.frame()).not.toContain('private');
  } finally {
    await view.unmount();
  }
});

test('entry supports masks, length bounds, empty submissions and control-key isolation', async () => {
  const submitted: string[] = [];
  const view = await renderSolid(() => (
    <TextEntry
      label="Value"
      initialValue="ab"
      maxLength={3}
      mask={value => '*'.repeat(value.length)}
      allowEmpty
      onSubmit={value => submitted.push(value)}
    />
  ));
  try {
    await view.press('\t');
    await view.press('cde');
    expect(view.frame()).toContain('Value: ***▏');
    await view.press(enter);
    await view.press(enter);
    expect(submitted).toEqual(['abc', '']);
  } finally {
    await view.unmount();
  }
});

test('detail scrolls within bounds and sanitizes terminal injection', async () => {
  let backs = 0;
  const view = await renderSolid(() => (
    <Detail text={'one\ntwo\nthree\x1b]52;c;bad\x07'} visibleRows={2} onBack={() => backs++} />
  ));
  try {
    await view.press('\x1b[A');
    expect(view.frame()).toContain('1–2/3');
    await view.press(down);
    expect(view.frame()).toContain('three');
    expect(view.frame()).not.toContain('bad');
    await view.press(down);
    expect(view.frame()).toContain('2–3/3');
    await view.press(enter);
    expect(backs).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('dialog tasks serialize work, abort on unmount and suppress late raw errors', async () => {
  let signal: AbortSignal | undefined;
  let release!: () => void;
  let calls = 0;
  function Probe() {
    const task = useDialogTask();
    return (
      <PickerDialog
        title="Task"
        message={task.message()}
        items={[{id: 'run', label: 'Run'}]}
        onSelect={() =>
          void task.run(async s => {
            calls++;
            signal = s;
            await new Promise<void>(resolve => {
              release = resolve;
            });
            throw new Error('secret-response');
          })
        }
      />
    );
  }
  const view = await renderSolid(() => <Probe />);
  await view.press(enter);
  await view.press(enter);
  expect(calls).toBe(1);
  const finalFrame = view.frame();
  await view.unmount();
  expect(signal?.aborted).toBe(true);
  release();
  await Bun.sleep(0);
  expect(finalFrame).not.toContain('secret-response');
  expect(describeDialogError(new FutrynError('TRANSPORT'))).toBe(
    'TRANSPORT: Action failed; review current state and retry.',
  );
  expect(describeDialogError(new Error('token-secret'))).not.toContain('token-secret');
});

test('dialog refresh ignores streaming deltas, responds to permission changes and disposes observers', async () => {
  const {client} = dialogFixture();
  let updates = 0;
  function Probe() {
    const refresh = useDialogRefresh();
    createEffect(() => {
      refresh.revision();
      updates++;
    });
    return <Detail text="Stable dialog" />;
  }
  const view = await renderSolid(() => <Probe />, {client});
  const before = updates;
  for (let n = 0; n < 1000; n++) client.emitReactiveEvent('streaming');
  await view.flush();
  expect(updates).toBe(before);
  client.emitReactiveEvent('permission');
  await view.flush();
  expect(updates).toBeGreaterThan(before);
  await view.unmount();
  const after = updates;
  client.emitReactiveEvent('done');
  await Bun.sleep(0);
  expect(updates).toBe(after);
});

for (const width of [40, 80, 120]) {
  test(`picker matches Ink at ${width} columns, including pointer, current marker and description`, async () => {
    const size = spyOn(inkSize, 'useTerminalSize').mockReturnValue({columns: width, rows: 40});
    const items = [
      {id: 'a', label: 'Alpha', description: 'Fast', current: true},
      {id: 'b', label: 'Beta'},
    ];
    const ink = renderInk(createElement(InkPicker, {title: 'Choose model', width, items, onSelect: () => {}}));
    const selected: string[] = [];
    const solid = await renderSolid(
      () => <PickerDialog title="Choose model" width={width} items={items} onSelect={item => selected.push(item.id)} />,
      {width},
    );
    try {
      await settle();
      expect(solid.frame()).toBe((ink.lastFrame() ?? '').trimEnd());
      expect(solid.frame()).toContain('▔'.repeat(width));
      expect(solid.frame()).toContain('❯ ✔ Alpha  Fast');
      expect(solid.frame().replace(/\s+/g, ' ')).toContain('↑/↓ to navigate · Enter to select · Esc to close');
      ink.stdin.write(down);
      await solid.press(down);
      await settle();
      expect(solid.frame()).toBe((ink.lastFrame() ?? '').trimEnd());
      expect(solid.frame()).toMatch(/❯ +Beta/);
      expect(selected).toEqual([]);
      await solid.press(enter);
      expect(selected).toEqual(['b']);
    } finally {
      size.mockRestore();
      ink.unmount();
      await solid.unmount();
    }
  });
  for (const kind of ['entry', 'detail'] as const)
    test(`${kind} matches Ink at ${width} columns`, async () => {
      const ink = renderInk(
        kind === 'entry'
          ? createElement(InkEntry, {label: 'API key', hidden: true, initialValue: 'private🔐', onSubmit: () => {}})
          : createElement(InkDetail, {text: 'one\ntwo\nthree', visibleRows: 2}),
      );
      const solid = await renderSolid(
        () =>
          kind === 'entry' ? (
            <TextEntry label="API key" hidden initialValue="private🔐" onSubmit={() => {}} />
          ) : (
            <Detail text={'one\ntwo\nthree'} visibleRows={2} />
          ),
        {width},
      );
      try {
        await settle();
        expect(solid.frame()).toBe((ink.lastFrame() ?? '').trimEnd());
      } finally {
        ink.unmount();
        await solid.unmount();
      }
    });
}

test('picker restores the previous highlight when a dialog title is reopened and resets filtering on title change', async () => {
  const [title, setTitle] = createSignal('First');
  function Probe() {
    const router = useOverlay();
    router.selections.set('First', 'b');
    return (
      <>
        <TextLine>Host</TextLine>
        <Show when={title()}>
          <PickerDialog
            title={title()}
            items={[
              {id: 'a', label: 'Alpha'},
              {id: 'b', label: 'Beta'},
            ]}
            onSelect={() => {}}
          />
        </Show>
      </>
    );
  }
  const view = await renderSolid(() => <Probe />);
  try {
    expect(view.frame()).toContain('❯ Beta');
    await view.press('Beta');
    setTitle('Second');
    await view.flush();
    expect(view.frame()).not.toContain('Search: Beta');
    expect(view.frame()).toContain('Alpha');
  } finally {
    await view.unmount();
  }
});
