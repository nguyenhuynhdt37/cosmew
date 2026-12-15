/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {renderSolid} from '../../testing/render-solid';
import {InputScope} from '../../contexts/input-scope';
import {Box} from '../primitives/primitives';
import {ListPicker} from './list-picker';
import {OptionList} from './option-list';
import {PanelTabs} from '../layout/panel-tabs';
import {Detail} from '../dialog/picker-dialog';

async function mount(tree: () => JSX.Element) {
  const view = await renderSolid(tree, {width: 80, rows: 40});
  return {
    ...view,
    row(text: string) {
      const index = view
        .frame()
        .split('\n')
        .findIndex(line => line.includes(text));
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    },
    async click(column: number, row: number) {
      await view.mockMouse.click(column, row);
      await view.flush();
    },
    async wheel(column: number, row: number, direction: 'up' | 'down') {
      await view.mockMouse.scroll(column, row, direction);
      await view.flush();
    },
  };
}

test('ListPicker hit tests clicks and wheel, keeps explicit Enter activation and disabled protection', async () => {
  const selected: string[] = [];
  const view = await mount(() => (
    <Box width={30}>
      <ListPicker
        filterable={false}
        hint={false}
        items={[
          {id: 'one', label: 'One'},
          {id: 'two', label: 'Two', disabled: true},
          {id: 'three', label: 'Three'},
        ]}
        onSelect={item => selected.push(item.id)}
      />
    </Box>
  ));
  await view.click(2, view.row('Two'));
  expect(view.frame()).toContain('❯ Two');
  expect(selected).toEqual([]);
  await view.press('\r');
  expect(selected).toEqual([]);
  await view.wheel(39, view.row('Two'), 'down');
  expect(view.frame()).toContain('❯ Two');
  await view.wheel(2, view.row('Two'), 'down');
  expect(view.frame()).toContain('❯ Three');
  await view.press('\r');
  expect(selected).toEqual(['three']);
});

test('OptionList clicks the entire wrapping description without granting an action', async () => {
  const [cursor, setCursor] = createSignal(0);
  const view = await mount(() => (
    <OptionList
      width={26}
      cursor={cursor()}
      onCursorChange={setCursor}
      items={[
        {id: 'deny', label: 'Deny'},
        {id: 'allow', label: 'Allow', description: 'A long description that wraps across several terminal rows.'},
      ]}
    />
  ));
  await view.click(7, view.row('rows.'));
  expect(view.frame()).toContain('❯ 2. Allow');
  await view.wheel(7, view.row('rows.'), 'up');
  expect(view.frame()).toContain('❯ 1. Deny');
});

test('inactive and background controls ignore mouse input', async () => {
  const changes: number[] = [];
  const [active, setActive] = createSignal(false);
  const [scoped, setScoped] = createSignal(true);
  const view = await mount(() => (
    <InputScope active={scoped()}>
      <OptionList
        isActive={active()}
        cursor={0}
        onCursorChange={index => changes.push(index)}
        items={[
          {id: 'one', label: 'One'},
          {id: 'two', label: 'Two'},
        ]}
      />
    </InputScope>
  ));
  await view.click(3, view.row('Two'));
  await view.wheel(3, view.row('Two'), 'down');
  setActive(true);
  setScoped(false);
  await view.flush();
  await view.click(3, view.row('Two'));
  expect(changes).toEqual([]);
});

test('PanelTabs measures each tab and ignores title, gaps and inactive tabs', async () => {
  const changes: string[] = [];
  const [active, setActive] = createSignal(true);
  const view = await mount(() => (
    <PanelTabs
      title="Help"
      tabs={['One', 'Two']}
      selected="One"
      isActive={active()}
      onSelect={value => changes.push(value)}
    />
  ));
  expect(view.frame()).toBe('Help [One]  Two');
  await view.click(1, 0);
  await view.click(10, 0);
  expect(changes).toEqual([]);
  await view.click(12, 0);
  expect(changes).toEqual(['Two']);
  setActive(false);
  await view.flush();
  await view.click(6, 0);
  expect(changes).toEqual(['Two']);
});

test('Detail wheel scrolls only over output and preserves keyboard navigation', async () => {
  const view = await mount(() => (
    <Box width={20} flexDirection="column">
      <Detail text={'first\nsecond\nthird\nfourth'} visibleRows={2} />
    </Box>
  ));
  await view.wheel(29, 0, 'down');
  expect(view.frame()).toContain('first');
  await view.wheel(2, 0, 'down');
  expect(view.frame()).not.toContain('first');
  expect(view.frame()).toContain('third');
  await view.press('\x1b[B');
  expect(view.frame()).toContain('fourth');
});
