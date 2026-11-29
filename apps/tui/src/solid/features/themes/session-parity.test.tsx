import {expect, test} from 'bun:test';
import {ThemeEngine} from '../../../theme/theme';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';
import {openSolid} from '../../testing/solid-session';
import {settle} from '../../testing/wait';
import type {Message} from '@cosmew/contracts';
import type {Renderable} from '@opentui/core';

test('a 40×15 terminal in sync mode keeps the switch, both slots and the list on screen', async () => {
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await engine.setSync({enabled: true});
  const {client} = dialogFixture({startSession: () => ({id: 'small', selection, messages: []})});
  client.trustWorkspace();
  client.createSession();
  const ui = await openSolid(client, {width: 40, rows: 15, themeEngine: engine});
  try {
    await ui.press('/theme');
    await ui.press('\r');
    await ui.waitFor('Night theme');
    const frame = ui.frame();
    expect(frame).toContain('Theme');
    expect(frame).toContain('Sync with system');
    expect(frame).toContain('Day theme');
    expect(frame).toContain('❯ Night theme: Dark default');
    expect(frame).toMatch(/❯ ✔ Dark default/);
    expect(frame).toContain('Preview · Dark default');
    for (const line of frame.split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await ui.close();
  }
});

function history(count: number): Message[] {
  return Array.from({length: count / 2}, (_, turn): Message[] => [
    {role: 'user', content: `prompt ${turn}`},
    {
      role: 'assistant',
      content: `## Answer ${turn}\n\n` + Array.from({length: 20}, (_, row) => `- **row ${row}** \`code\``).join('\n'),
    },
  ]).flat();
}

test('moving through themes over a long transcript never re-themes the app behind the dialog', async () => {
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  const {client} = dialogFixture({startSession: () => ({id: 'themes', selection, messages: history(200)})});
  client.trustWorkspace();
  client.createSession();
  const ui = await openSolid(client, {width: 110, rows: 40, themeEngine: engine});
  try {
    // Solid retains component instances: count actual native foreground writes on
    // existing transcript nodes, rather than React component-function invocations.
    let itemRenderCount = 0;
    const observe = (node: Renderable) => {
      let owner: object | null = Object.getPrototypeOf(node);
      let descriptor: PropertyDescriptor | undefined;
      while (owner && !descriptor) {
        descriptor = Object.getOwnPropertyDescriptor(owner, 'fg');
        owner = Object.getPrototypeOf(owner);
      }
      if (descriptor?.get && descriptor.set) {
        const field = descriptor;
        Object.defineProperty(node, 'fg', {
          configurable: true,
          get() {
            return field.get!.call(this);
          },
          set(value: unknown) {
            itemRenderCount++;
            field.set!.call(this, value);
          },
        });
      }
      for (const child of node.getChildren()) observe(child);
    };
    for (const child of ui.renderer.root.getChildren()) observe(child);
    await ui.press('/theme');
    await ui.press('\r');
    await ui.waitFor('Preview ·');
    let notified = 0;
    const stop = engine.subscribe(() => notified++);
    const committed = engine.getCommittedAppearance().theme;
    const rendersBefore = itemRenderCount;
    const timings: number[] = [];
    for (let n = 0; n < 10; n++) {
      const before = ui.frame();
      timings.push(await ui.pressToFrame('\x1b[B', frame => frame !== before));
      expect(engine.isPreviewing()).toBe(false);
    }
    stop();
    expect(notified).toBe(0);
    expect(itemRenderCount - rendersBefore).toBe(0);
    expect(engine.getCommittedAppearance().theme).toBe(committed);
    expect(Math.max(...timings)).toBeLessThan(250);
    await engine.setTheme('github-light');
    await settle();
    expect(itemRenderCount - rendersBefore).toBeGreaterThan(0);
  } finally {
    await ui.close();
  }
});
