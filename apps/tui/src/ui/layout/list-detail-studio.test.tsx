/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {RGBA} from '@opentui/core';
import {createSignal, For} from 'solid-js';
import {ThemeEngine} from '../../theme/engine';
import {renderSolid} from '../../testing/render-solid';
import {DialogBody, LiveDialog} from '../dialog/dialog-layout';
import {ListDetailStudio} from './list-detail-studio';
import {MasterDetailPane} from './master-detail';
import {Text} from '../primitives/primitives';

const tabs = (selected: string, onSelect: (tab: string) => void) => ({
  items: [
    {id: 'all', label: 'All', count: 3},
    {id: 'running', label: 'Running', count: 0},
  ],
  selected,
  onSelect,
});

test('ListDetailStudio draws title, tabs, summary, pane and footer in one chrome', async () => {
  const view = await renderSolid(
    () => (
      <ListDetailStudio
        title="Demo studio"
        width={100}
        onClose={() => {}}
        tabs={tabs('all', () => {})}
        overview={{total: '3 items'}}
        intro={<Text>Extra controls</Text>}
        footer={[{id: 'close', keys: 'Esc', label: 'close'}]}
      >
        <MasterDetailPane
          width={96}
          rows={24}
          master={() => <Text>master-body</Text>}
          detail={() => <Text>detail-body</Text>}
        />
      </ListDetailStudio>
    ),
    {width: 100, rows: 30},
  );
  try {
    const frame = view.frame();
    for (const text of ['Demo studio', 'All (3)', 'Running (0)', '3 items', 'master-body', 'Esc close']) {
      expect(frame).toContain(text);
    }
    expect(frame.indexOf('Extra controls')).toBeGreaterThan(frame.indexOf('3 items'));
    expect(frame.indexOf('Extra controls')).toBeLessThan(frame.indexOf('master-body'));
  } finally {
    await view.unmount();
  }
});

test('ListDetailStudio shows the empty state instead of the summary and surfaces the message above the footer', async () => {
  const view = await renderSolid(
    () => (
      <ListDetailStudio
        title="Demo studio"
        width={100}
        onClose={() => {}}
        empty={{intro: 'Nothing here yet.'}}
        overview={{total: '0 items'}}
        message="Could not load."
        footer={[{id: 'close', keys: 'Esc', label: 'close'}]}
      >
        <Text>pane</Text>
      </ListDetailStudio>
    ),
    {width: 100, rows: 30},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('Nothing here yet.');
    expect(frame).not.toContain('0 items');
    expect(frame.indexOf('Could not load.')).toBeLessThan(frame.indexOf('Esc close'));
  } finally {
    await view.unmount();
  }
});

test('ListDetailStudio forwards tab selection to the feature', async () => {
  const [selected, setSelected] = createSignal('all');
  const view = await renderSolid(
    () => (
      <ListDetailStudio
        title="Demo studio"
        width={100}
        onClose={() => {}}
        tabs={{...tabs(selected(), setSelected), cycleKeys: true}}
        footer={[]}
      >
        <Text>pane</Text>
      </ListDetailStudio>
    ),
    {width: 100, rows: 30},
  );
  try {
    await view.press('\t');
    expect(selected()).toBe('running');
    await view.press('\x1b[Z');
    expect(selected()).toBe('all');
    await view.press('\x1b[C');
    expect(selected()).toBe('all');
    await view.press('\x1b[D');
    expect(selected()).toBe('all');
    setSelected('hidden-tab');
    await view.press('\t');
    expect(selected()).toBe('running');
  } finally {
    await view.unmount();
  }
});

test('ListDetailStudio can keep the footer to one row on a narrow screen', async () => {
  const [wrap, setWrap] = createSignal(true);
  const view = await renderSolid(
    () => (
      <ListDetailStudio
        title="Demo studio"
        width={28}
        onClose={() => {}}
        wrapFooter={wrap()}
        footer={[
          {id: 'first', label: 'first footer action'},
          {id: 'second', label: 'second footer action'},
        ]}
      >
        <Text>pane</Text>
      </ListDetailStudio>
    ),
    {width: 28, rows: 16},
  );
  try {
    expect(view.frame()).toContain('second footer action');
    setWrap(false);
    await view.flush();
    expect(view.frame()).toContain('first footer action');
    expect(view.frame()).not.toContain('second footer action');
  } finally {
    await view.unmount();
  }
});

test('ListDetailStudio can hide the tab hint without hiding the tabs', async () => {
  const view = await renderSolid(
    () => (
      <ListDetailStudio
        title="Demo studio"
        width={100}
        onClose={() => {}}
        tabs={{...tabs('all', () => {}), hint: 'Switch tabs', showHint: false}}
        footer={[]}
      >
        <Text>pane</Text>
      </ListDetailStudio>
    ),
    {width: 100, rows: 30},
  );
  try {
    expect(view.frame()).toContain('All (3)');
    expect(view.frame()).not.toContain('Switch tabs');
  } finally {
    await view.unmount();
  }
});

test('ListDetailStudio can keep the message in the body above the footer divider', async () => {
  const view = await renderSolid(
    () => (
      <LiveDialog rows={20} fullScreen>
        <ListDetailStudio
          title="Demo studio"
          width={60}
          onClose={() => {}}
          message="Could not load."
          messagePlacement="body"
          footer={[{id: 'close', keys: 'Esc', label: 'close'}]}
        >
          <Text>pane</Text>
        </ListDetailStudio>
      </LiveDialog>
    ),
    {width: 60, rows: 20},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('Could not load.');
    expect(frame.indexOf('Could not load.')).toBeLessThan(frame.indexOf('─'.repeat(56)));
  } finally {
    await view.unmount();
  }
});

test('ListDetailStudio keeps the dialog chrome and error message outside the scrolling body', async () => {
  const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await theme.setTheme('dark');
  const view = await renderSolid(
    () => (
      <LiveDialog rows={20} fullScreen>
        <ListDetailStudio
          title="Demo studio"
          width={60}
          frame="dialog"
          onClose={() => {}}
          overview={{total: 'Summary'}}
          message="Could not save."
          messageTone="error"
          footer={[{id: 'close', keys: 'Esc', label: 'close'}]}
        >
          <DialogBody>
            <For each={Array.from({length: 30}, (_, index) => index + 1)}>
              {row => <Text>{`Body row ${row}`}</Text>}
            </For>
          </DialogBody>
        </ListDetailStudio>
      </LiveDialog>
    ),
    {themeEngine: theme, width: 60, rows: 20},
  );
  try {
    const frame = view.frame();
    expect(frame.startsWith('─'.repeat(60))).toBe(true);
    const lines = frame.split('\n');
    const summary = lines.findIndex(line => line.includes('Summary'));
    const divider = lines.findIndex(line => line.trim() === '─'.repeat(58));
    const message = lines.findIndex(line => line.includes('Could not save.'));
    expect(summary).toBeGreaterThan(0);
    expect(lines[summary + 1]).toContain('Body row 1');
    expect(divider).toBeGreaterThan(summary);
    expect(message).toBeGreaterThan(divider);
    expect(lines[message + 1]).toContain('Esc close');
    const error = view
      .captureSpans()
      .lines.flatMap(line => line.spans)
      .find(span => span.text.includes('Could not save.'));
    expect(error?.fg.toInts()).toEqual(RGBA.fromHex(theme.getActiveTokens().error).toInts());
    await view.press('\x1b[6~');
    const scrolled = view.frame().split('\n');
    expect(scrolled[summary]).toBe(lines[summary]);
    expect(scrolled[summary + 1]).not.toBe(lines[summary + 1]);
    expect(scrolled.slice(divider)).toEqual(lines.slice(divider));
  } finally {
    await view.unmount();
  }
});

test('ListDetailStudio Tab cycling steps over action tabs instead of triggering them', async () => {
  const [selected, setSelected] = createSignal('all');
  let triggered = 0;
  const view = await renderSolid(
    () => (
      <ListDetailStudio
        title="Demo studio"
        width={100}
        onClose={() => {}}
        tabs={{
          items: [
            {id: 'all', label: 'All'},
            {id: 'running', label: 'Running'},
            {id: 'new', label: '+ New', skipCycle: true},
          ],
          selected: selected(),
          onSelect: tab => {
            if (tab === 'new') triggered++;
            else setSelected(tab);
          },
          cycleKeys: true,
        }}
        footer={[]}
      >
        <Text>pane</Text>
      </ListDetailStudio>
    ),
    {width: 100, rows: 30},
  );
  try {
    for (let i = 0; i < 5; i++) await view.press('\t');
    expect(triggered).toBe(0);
    expect(selected()).toBe('running');
    for (let i = 0; i < 3; i++) await view.press('\x1b[Z');
    expect(triggered).toBe(0);
  } finally {
    await view.unmount();
  }
});
