/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';
import {createClientFixture} from '../../../solid/testing';
import {renderSolid} from '../../testing/render-solid';
import {ComposerView, useComposer, type ComposerController, type ComposerOptions} from './index';

const REF = `${import.meta.dir}/../../../../../../docs/delivery/tui-v4/reference/idle-100x30`;
/** Reference rows (1-based as in the capture) of a frame, as text. */
async function reference(name: string, from: number, to: number): Promise<string[]> {
  const rows = new Map(
    (await Bun.file(`${REF}/${name}.txt`).text())
      .split('\n')
      .map(line => /^(\d+)\|(.*)$/.exec(line))
      .filter((m): m is RegExpExecArray => !!m)
      .map(m => [Number(m[1]), m[2]!.replace(/ /g, ' ').trimEnd()] as const),
  );
  return Array.from({length: to - from + 1}, (_, i) => rows.get(from + i) ?? '');
}

let controller: ComposerController;
function Harness(props: ComposerOptions) {
  const state = useComposer({
    ...props,
    get busy() {
      return props.busy;
    },
    inputWidth: 97,
  });
  controller = state;
  return <ComposerView controller={state} width={100} fullscreen />;
}

const withEffort = () => dialogFixture({startSession: () => ({id: 'ref', selection, messages: []})});
function tail(frame: string, count: number): string[] {
  return frame
    .split('\n')
    .slice(-count)
    .map(line => line.trimEnd());
}

async function mount(props: Partial<ComposerOptions> = {}) {
  const fixture = withEffort();
  fixture.client.createSession();
  fixture.client.setReasoningEffort('low');
  const view = await renderSolid(() => <Harness onSubmit={() => {}} {...props} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  return {view, fixture};
}

test('idle frame matches reference 01-ready rows 24-29 (effort row, rules, placeholder, footer)', async () => {
  const {view} = await mount();
  try {
    const want = await reference('01-ready', 24, 29);
    const got = tail(view.frame(), 6);
    // `low` is shorter than `medium` and stays right aligned two cells from the edge.
    expect(got[0]).toBe(' '.repeat(100 - 2 - '◐ low · /effort'.length) + '◐ low · /effort');
    expect(got.slice(1, 4)).toEqual([want[1]!, '❯ Explain this codebase', want[3]!]);
    expect(got[4]).toContain('shift+tab permissions');
    expect(got[5]).toMatch(/^  ⏸ manual mode on +Context \[----------\] ~0\/100k · 0%$/);
    expect(want[5]).toBe('  ⏸ manual mode on · ← 1 agent');
  } finally {
    await view.unmount();
  }
});

test('footer modes and suffixes: busy adds esc to interrupt, running agents add ← N agent(s)', async () => {
  const {view, fixture} = await mount({busy: true, backgroundShells: 2});
  try {
    expect(tail(view.frame(), 1)[0]).toMatch(
      /^  ⏸ manual mode on · esc to interrupt · 2 shells · ↓ to manage +Context \[----------\] ~0\/100k · 0%$/,
    );
    fixture.client.setPermissionMode('acceptEdits');
    await view.flush();
    expect(tail(view.frame(), 1)[0]).toMatch(
      /^  ⏵⏵ accept edits on \(shift\+tab to cycle\) · esc to interrupt · 2 shells · ↓ to manage +(?:Ctx )?~0\/100k$/,
    );
  } finally {
    await view.unmount();
  }
});

test('? table equals reference 02-shortcuts rows 23-29 cell for cell and replaces footer and spacer row', async () => {
  const {view} = await mount();
  try {
    await view.press('?');
    const got = tail(view.frame(), 8);
    expect(got).toEqual([
      '  ! for shell mode        esc esc to clear input             ctrl+shift+_ to undo',
      '  / for commands          shift+tab to cycle modes           ctrl+z to suspend',
      '  @ for file paths        shift+↑/↓ to change effort         opt+p to switch model',
      '                          ctrl+o to see full transcript      ctrl+s to stash prompt',
      '                          ctrl+t to toggle tasks             ctrl+g to edit in $EDITOR',
      '                          backslash (\\) then enter for       ctrl+v to paste image',
      '                          newline                            ctrl+b to background task',
      '                                                             /keybindings to customize',
    ]);
    const full = view.frame().split('\n');
    expect(full.at(-9)).toBe('─'.repeat(100));
  } finally {
    await view.unmount();
  }
});

test('slash menu equals reference 03b-slash-filter layout: pointer column, 42-cell name column, wrapped description', async () => {
  const {view} = await mount({initialValue: '/'});
  try {
    const lines = view.frame().split('\n');
    const first = lines.findIndex(line => line.startsWith('  ❯ /'));
    expect(first).toBeGreaterThanOrEqual(0);
    // Same columns as the reference: pointer at 2, name at 4, description at 44, rule right below the menu.
    const row = lines[first]!;
    expect(row.indexOf('/')).toBe(4);
    const description = row.slice(44).trim();
    expect(description.length).toBeGreaterThan(0);
    expect(row.slice(0, 44).trim().split(/\s+/)).toHaveLength(2);
    const menu = lines.slice(
      first,
      lines.findIndex((line, i) => i > first && line.startsWith('─')),
    );
    expect(menu.length).toBeLessThanOrEqual(5);
    expect(menu.slice(1).every(line => !line.startsWith('  ❯'))).toBe(true);
    const rule = lines.findIndex((line, i) => i > first && line.startsWith('─'));
    expect(lines[rule + 1]).toBe('❯ /');
  } finally {
    await view.unmount();
  }
});

test('@ menu lists files as "+ path" rows under the pointer column, five rows, no description (reference 04-at)', async () => {
  const fixture = createClientFixture({
    listWorkspaceFiles: () => ['a.txt', 'index.ts', '.git/', 'b.md', 'c.md', 'd.md'],
  });
  const view = await renderSolid(() => <Harness onSubmit={() => {}} initialValue="@" workspaceAccess />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    const lines = view.frame().split('\n');
    const rule = lines.findIndex(line => line.startsWith('─'));
    const menu = lines.slice(0, rule).filter(Boolean);
    expect(menu).toEqual(['  ❯ + a.txt', '    + index.ts', '    + .git/', '    + b.md', '    + c.md']);
    expect((await reference('04-at', 20, 22)).map(line => line.replace(/^ {4}/, '    '))).toEqual(
      menu
        .slice(0, 1)
        .concat(menu.slice(1, 3))
        .map(line => line.replace('❯ ', '  ')),
    );
    expect(menu.join('\n')).not.toContain('Workspace file');
    await view.press('\u001b[B');
    expect(view.frame()).toContain('  ❯ + index.ts');
  } finally {
    await view.unmount();
  }
});

test('multi-line hint, deleted-text hint and ctrl+y restore (reference 07-multiline, 09-ctrl-c-once)', async () => {
  const {view} = await mount({initialValue: 'line one\\'});
  try {
    await view.press('\r');
    const before = view.frame().split('\n');
    const hintRow = before.find(line => line.includes('ctrl+g to edit in'))!;
    expect(hintRow.trimEnd().length).toBe(100 - 18);
    expect(controller.content).toBe('line one\n');
    expect(controller.confirmExit()).toBe(false);
    await view.flush();
    expect(controller.content).toBe('');
    const slot = view
      .frame()
      .split('\n')
      .find(line => line.includes('ctrl+y to paste deleted text'))!;
    expect(slot.trimEnd()).toBe(' '.repeat(100 - 2 - 28) + 'ctrl+y to paste deleted text');
    expect((await reference('09-ctrl-c-once', 24, 24))[0]!.trim()).toBe('ctrl+y to paste deleted text');
    // Clearing does not arm the exit: the next Ctrl+C on the empty input only warns.
    await view.press('\x19');
    expect(controller.content).toBe('line one\n');
    expect(view.frame()).not.toContain('ctrl+y to paste deleted text');
  } finally {
    await view.unmount();
  }
});

test('bash mode: ! prompt, shell footer, no mode text (reference 06-bash-mode)', async () => {
  const {view} = await mount({initialValue: '!'});
  try {
    const got = tail(view.frame(), 6);
    expect(got[2]).toBe('! Type a shell command');
    expect(got[5]).toBe('  ! for shell mode');
    expect(view.frame()).not.toContain('manual mode');
  } finally {
    await view.unmount();
  }
});

test('# keeps the dispatch prefix but uses the normal prompt and footer (reference 06b-hash)', async () => {
  const {view} = await mount({initialValue: '#'});
  try {
    const got = tail(view.frame(), 6);
    expect(got[2]).toBe('❯ #');
    expect(got[5]).toMatch(/^  ⏸ manual mode on +Context \[----------\] ~0\/100k · 0%$/);
  } finally {
    await view.unmount();
  }
});

test('a running turn shows an empty prompt without the startup example', async () => {
  const fixture = withEffort();
  fixture.client.createSession();
  const view = await renderSolid(() => <Harness onSubmit={() => {}} busy />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    expect(tail(view.frame(), 5)[1]).toBe('❯');
  } finally {
    await view.unmount();
  }
});

test('the empty input shows an actionable startup suggestion', async () => {
  const {view} = await mount();
  try {
    expect(view.frame()).toContain('Explain this codebase');
    expect(view.frame()).toContain('tab/→ accept suggestion');
  } finally {
    await view.unmount();
  }
});

test('messages typed while a turn runs show as "❯ text" + Queued hint; Up retracts them atomically', async () => {
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => {
    finish = resolve;
  });
  const waitingInput: {steerId: string; content: string}[] = [];
  const fixture = createClientFixture({
    queuedInput: () => waitingInput,
    retractQueuedEntries: () => waitingInput.splice(0).map(p => ({id: p.steerId, type: 'text', content: p.content})),
    startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
    async *sendTurn() {
      await waiting;
      yield {type: 'textDelta', text: 'done'};
    },
    steerTurn: (_id, content) => {
      waitingInput.push({steerId: 'st', content});
      return {accepted: true, turnId: 't', steerId: 'st'};
    },
  });
  const iterator = fixture.client.sendMessage('original')[Symbol.asyncIterator]();
  const pending = iterator.next();
  const [busy, setBusy] = createSignal(true);
  const view = await renderSolid(() => <Harness onSubmit={() => {}} busy={busy()} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    expect(view.frame()).not.toContain('Queued');
    await view.press('also give it a title');
    await view.press('\r');
    expect(controller.queued).toEqual(['also give it a title']);
    const lines = view.frame().split('\n');
    const at = lines.indexOf('❯ also give it a title');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines[at + 1]).toBe('  ⎿  Queued · ctrl+x ctrl+s to send now');
    expect(lines[at - 1]).toBe('');
    expect(view.frame()).toContain('❯ Press up to edit queued messages');
    await view.press('\u001b[A');
    expect(controller.content).toBe('also give it a title');
    expect(controller.queued).toEqual([]);
    finish();
    await pending;
    await iterator.return?.();
    setBusy(false);
    await view.flush();
    expect(controller.queued).toEqual([]);
  } finally {
    await view.unmount();
  }
});

test('Ctrl+X Ctrl+S sends queued messages through the host bridge, or reports Not implemented', async () => {
  let sendNow = 0;
  const {view} = await mount({onSendQueuedNow: () => sendNow++});
  try {
    await view.press('\x18');
    await view.press('\x13');
    expect(sendNow).toBe(1);
    // Ctrl+S alone is still the stash key, never the chord.
    await view.press('draft');
    await view.press('\x13');
    expect(sendNow).toBe(1);
    expect(controller.content).toBe('');
  } finally {
    await view.unmount();
  }
  const bare = await mount();
  try {
    await bare.view.press('\x18');
    await bare.view.press('\x13');
    expect(controller.notice).toContain('Not implemented: sending queued messages now');
  } finally {
    await bare.view.unmount();
  }
});

test('Esc Esc: empty input calls the rewind bridge, text is cleared and recoverable with Ctrl+Y', async () => {
  let rewinds = 0;
  const {view} = await mount({onRewind: () => rewinds++, initialValue: 'half typed'});
  try {
    expect(controller.interrupt()).toBe(true);
    expect(controller.interrupt()).toBe(true);
    await view.flush();
    expect(rewinds).toBe(0);
    expect(controller.content).toBe('');
    expect(view.frame()).toContain('ctrl+y to paste deleted text');
    await view.press('\x19');
    expect(controller.content).toBe('half typed');
    controller.setDraft({...controller.draft, value: '', cursor: 0, pastes: []});
    await view.flush();
    expect(controller.interrupt()).toBe(true);
    expect(controller.interrupt()).toBe(true);
    expect(rewinds).toBe(1);
  } finally {
    await view.unmount();
  }
  const bare = await mount();
  try {
    expect(controller.interrupt()).toBe(true);
    expect(controller.interrupt()).toBe(true);
    await bare.view.flush();
    expect(controller.notice).toContain('Not implemented: conversation rewind');
  } finally {
    await bare.view.unmount();
  }
});

test('Ctrl+G, Ctrl+Z and Ctrl+V call their host bridges; none of them types or sends text', async () => {
  const calls: string[] = [];
  const sent: string[] = [];
  const {view} = await mount({
    initialValue: 'keep',
    onSubmit: text => {
      sent.push(text);
    },
    onEditor: () => calls.push('editor'),
    onSuspend: () => calls.push('suspend'),
    onPasteImage: () => calls.push('image'),
  });
  try {
    for (const code of ['\x07', '\x1a', '\x16']) await view.press(code);
    expect(calls).toEqual(['editor', 'suspend', 'image']);
    expect(controller.content).toBe('keep');
    expect(sent).toEqual([]);
  } finally {
    await view.unmount();
  }
});
