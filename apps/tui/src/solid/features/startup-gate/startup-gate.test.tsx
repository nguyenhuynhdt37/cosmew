/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import type {JSX} from '@opentui/solid';
import {createClientFixture} from '../../../ink/testing';
import {renderSolid} from '../../testing/render-solid';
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
  expect(frame).toContain('Quick safety check:');
  expect(frame).toContain('Cosmew will be able to read, edit, and execute files here.');
  expect(frame).toContain('Consent is remembered for this workspace');
  expect(frame).toContain('❯ No, exit');
  expect(frame).toContain('Enter to confirm · Esc to cancel');
  // Spec 5 order: title, path, paragraph, access line, dim consent block, "Security guide", choices, footer.
  const order = [
    'Accessing workspace:',
    '/fixture',
    'Quick safety check',
    'Cosmew will be able',
    'Consent is remembered',
    'Security guide',
    '❯ No, exit',
    'Yes, I trust this folder',
    'Enter to confirm',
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
    const paragraph = frame.slice(frame.indexOf(' Quick safety check:'), frame.indexOf(' Cosmew will'));
    for (const line of paragraph.split('\n').filter(line => line.trim())) {
      expect(line.startsWith(' ')).toBe(true);
      expect(line.startsWith('  ')).toBe(false);
    }
    expect(frame).toContain('\n\n ❯ No, exit');
    expect(frame).toContain('Yes, I trust this folder\n\n Enter to confirm · Esc to cancel');
    await view.unmount();
  }
});

for (const width of [40, 80, 120])
  test(`trust frame matches Ink at ${width} columns`, async () => {
    const {createElement} = await import('react');
    const {spyOn} = await import('bun:test');
    const terminal = await import('../../../ink/hooks/use-terminal-size');
    const size = spyOn(terminal, 'useTerminalSize').mockReturnValue({columns: width, rows: 60});
    const {StartupGate: InkGate, useStartupGate: useInkGate} = await import('../../../ink/features/startup-gate');
    const {renderInk: renderReact, settle} = await import('../../../ink/testing');
    function ReactGate() {
      const state = useInkGate({onReady() {}, onExit() {}});
      return createElement(InkGate, {state, width});
    }
    const fixture = createClientFixture();
    const ink = renderReact(createElement(ReactGate), {fixture});
    const solid = await renderSolid(
      () => {
        const state = useStartupGate({onReady() {}, onExit() {}});
        return <StartupGate state={state} width={width} />;
      },
      {client: fixture.client, width, rows: 60},
    );
    try {
      await settle();
      expect(solid.frame()).toBe(ink.lastFrame() ?? '');
    } finally {
      size.mockRestore();
      ink.unmount();
      await solid.unmount();
    }
  });
