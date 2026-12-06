/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import type {JSX} from '@opentui/solid';
import {createClientFixture} from '../../../solid/testing';
import {renderSolid} from '../../testing/render-solid';
import {settle} from '../../testing/wait';
import {LiveDialog} from '../../ui';
const views: Awaited<ReturnType<typeof renderSolid>>[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});
async function renderGate(tree: () => JSX.Element, options: {fixture?: ReturnType<typeof createClientFixture>} = {}) {
  const fixture = options.fixture ?? createClientFixture();
  const view = await renderSolid(tree, {client: fixture.client, width: 80, rows: 40});
  views.push(view);
  return {...view, lastFrame: view.frame, fixture};
}
import {StartupGate, useStartupGate} from './index';

test('trust frame defaults to refusal and never probes or enables tools on Enter', async () => {
  let exits = 0;
  let probes = 0;
  let ready = 0;
  function Gate() {
    const state = useStartupGate({
      onReady: () => ready++,
      onExit: () => exits++,
    });
    return <StartupGate state={state} width={80} />;
  }
  const view = await renderGate(() => <Gate />);
  view.fixture.ports.validateAccount = async () => {
    probes++;
    throw Error('Unexpected probe');
  };
  await view.flush();
  const frame = view.lastFrame()!;
  expect(frame).toContain('─'.repeat(80));
  expect(frame).toContain('Accessing workspace:');
  expect(frame).toContain('Trust enables workspace tools.');
  expect(frame).toContain('Tools can read, edit, and run files.');
  expect(frame).toContain('Trust grants no tool permissions.');
  expect(frame).toContain('❯ No, exit');
  expect(frame).toContain('↑/↓ choose · Enter confirm · Esc exit');
  const order = [
    'Accessing workspace:',
    'Step 1 of 1',
    '/fixture',
    'Trust enables workspace tools',
    'Tools can read, edit, and run files',
    'Trust grants no tool permissions',
    'Cosmew remembers workspace consent',
    '❯ No, exit',
    'Yes, I trust this folder',
    '↑/↓ choose · Enter confirm',
  ];
  expect(order.map(text => frame.indexOf(text))).toEqual(
    [...order.map(text => frame.indexOf(text))].sort((a, b) => a - b),
  );
  expect(order.every(text => frame.includes(text))).toBe(true);
  expect(frame).not.toContain('╭');
  expect(view.fixture.client.toolsEnabled()).toBe(false);
  await view.press('\r');
  await view.flush();
  expect(exits).toBe(1);
  expect(probes).toBe(0);
  expect(ready).toBe(0);
});

test('trust selection persists for this workspace; later mounts skip the folder prompt', async () => {
  let ready = 0;
  function Gate() {
    const state = useStartupGate({onReady: () => ready++, onExit: () => {}});
    return <StartupGate state={state} width={36} />;
  }
  const view = await renderGate(() => <Gate />);
  await view.flush();
  await view.press('\u001b[B');
  await view.flush();
  expect(view.lastFrame()).toContain('❯ Yes, I trust this folder');
  await view.press('\r');
  await view.flush();
  expect(view.lastFrame()).not.toContain('Accessing workspace:');
  expect(view.fixture.client.toolsEnabled()).toBe(true);
  expect(view.fixture.client.workspaceTrusted()).toBe(true);
  expect(ready).toBe(1);
  await view.unmount();
  expect(view.fixture.client.toolsEnabled()).toBe(false);
  const second = await renderGate(() => <Gate />, {fixture: view.fixture});
  await view.flush();
  expect(second.lastFrame()).not.toContain('Accessing workspace:');
  expect(ready).toBe(2);
  await second.unmount();
});

test('trust copy wraps without leading whitespace and separates choices and footer at 80/36 columns', async () => {
  for (const width of [80, 36]) {
    function Gate() {
      const state = useStartupGate({onReady() {}, onExit() {}});
      return <StartupGate state={state} width={width} />;
    }
    const view = await renderGate(() => <Gate />);
    await view.flush();
    const frame = view.lastFrame()!;
    const paragraph = frame.slice(frame.indexOf(' Trust enables'), frame.indexOf(' Tools can'));
    for (const line of paragraph.split('\n').filter(line => line.trim())) {
      expect(line.startsWith(' ')).toBe(true);
      expect(line.startsWith('  ')).toBe(false);
    }
    expect(frame).toContain('\n ❯ No, exit');
    expect(frame).toContain('Yes, I trust this folder\n ↑/↓ choose · Enter confirm');
    expect(frame.replace(/\s+/g, ' ')).toContain('↑/↓ choose · Enter confirm · Esc exit');
    await view.unmount();
  }
});

for (const width of [40, 80, 120])
  test(`trust frame matches Ink at ${width} columns`, async () => {
    const {settle} = await import('../../testing/wait');

    const fixture = createClientFixture();

    const solid = await renderSolid(
      () => {
        const state = useStartupGate({onReady() {}, onExit() {}});
        return <StartupGate state={state} width={width} />;
      },
      {client: fixture.client, width, rows: 60},
    );
    try {
      await settle();
      expect(solid.frame()).toMatchSnapshot();
    } finally {
      await solid.unmount();
    }
  });

test('trust choices respond to number keys 1/2, mouse clicks, and compact rows < 18', async () => {
  let ready = 0;
  let exits = 0;
  const {client} = createClientFixture();
  const compact = await renderSolid(
    () => {
      const state = useStartupGate({
        onReady: () => ready++,
        onExit: () => exits++,
      });
      return (
        <LiveDialog rows={15}>
          <StartupGate state={state} width={60} />
        </LiveDialog>
      );
    },
    {client, width: 60, rows: 15},
  );
  try {
    await settle();
    expect(compact.frame()).toContain('Cosmew remembers workspace consent.\n ❯ No, exit');

    // Number keys 1/2 move selection
    await compact.press('2');
    expect(compact.frame()).toContain('❯ Yes, I trust this folder');
    await compact.press('1');
    expect(compact.frame()).toContain('❯ No, exit');

    // Clicking an unfocused option moves highlight first without prematurely trusting; clicking it again confirms.
    const yesRow = compact
      .frame()
      .split('\n')
      .findIndex(line => line.includes('Yes, I trust this folder'));
    expect(yesRow).toBeGreaterThanOrEqual(0);
    await compact.mockMouse.click(4, yesRow);
    await compact.flush();
    expect(compact.frame()).toContain('❯ Yes, I trust this folder');
    expect(ready).toBe(0);

    await compact.mockMouse.click(4, yesRow);
    await compact.flush();
    expect(ready).toBe(1);
    expect(exits).toBe(0);
  } finally {
    await compact.unmount();
  }
});
