/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {dialogFixture, model, selection} from '../../testing/dialog-fixture';
import {createClientFixture} from '../../testing/client-fixture';
import {InputScope} from '../../contexts/input-scope';
import {useUiLanguage} from '../../contexts/ui-language';
import {SolidShell} from '../../shell/shell';
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {Composer, ComposerView} from './main';
import {useComposer, type ComposerController, type ComposerOptions} from './hooks/use-composer';

let controller: ComposerController;
function Harness(props: ComposerOptions & {width?: number}) {
  const state = useComposer({
    ...props,
    get onSubmit() {
      return props.onSubmit;
    },
    get onCommand() {
      return props.onCommand;
    },
    get onRemember() {
      return props.onRemember;
    },
    get onShellResult() {
      return props.onShellResult;
    },
    get onNotice() {
      return props.onNotice;
    },
    get onToggleTasks() {
      return props.onToggleTasks;
    },
    get busy() {
      return props.busy;
    },
    get isActive() {
      return props.isActive;
    },
    get workspaceAccess() {
      return props.workspaceAccess;
    },
    get inputWidth() {
      return (props.width ?? 48) - 7;
    },
  });
  controller = state;
  return <ComposerView controller={state} width={props.width ?? 48} />;
}

async function key(view: SolidRender, input: string) {
  await view.press(input);
}

test('changing the language refreshes compact composer hints without replacing the draft', async () => {
  const {client} = createClientFixture();
  let setLanguage!: ReturnType<typeof useUiLanguage>['setLanguage'];
  function LocalizedComposer() {
    setLanguage = useUiLanguage().setLanguage;
    return <Composer width={40} onSubmit={() => {}} />;
  }
  const view = await renderSolid(() => <LocalizedComposer />, {client, width: 40, rows: 15});
  try {
    expect(view.frame()).toContain('Suggestion · Explain this codebase');
    await setLanguage('vi');
    await view.flush();
    expect(view.frame()).toContain('Gợi ý · Giải thích mã nguồn này');
    expect(view.frame()).toContain('hỏi quyền');
    await view.mockInput.typeText('Đang soạn dở');
    await setLanguage('en');
    await view.flush();
    expect(view.frame()).toContain('Đang soạn dở');
    expect(view.frame()).toContain('manual mode on');
  } finally {
    await view.unmount();
  }
});

test('Composer renders full-width rules, placeholder, mode footer and edits a Unicode draft in place', async () => {
  const sent: string[] = [];
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => (
      <Composer
        width={48}
        placeholder="Describe a change"
        onSubmit={text => {
          sent.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    expect(view.frame()).toContain('─'.repeat(48));
    expect(view.frame()).toContain('Describe a change');
    expect(view.frame()).toContain('⏸ manual mode on');
    await key(view, 'hello');
    await key(view, '\u001b[D');
    await key(view, 'X');
    await key(view, '\r');
    expect(sent).toEqual(['hellXo']);
    expect(view.frame()).toContain('Describe a change');
    expect(view.frame()).not.toContain('\u001b');
  } finally {
    await view.unmount();
  }
});

test('backslash Enter, Shift+Enter, Alt+Enter and Ctrl+J insert newlines, not turns', async () => {
  const sent: string[] = [];
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => (
      <Harness
        onSubmit={text => {
          sent.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    await key(view, 'one\\');
    await key(view, '\r');
    await key(view, 'two');
    await key(view, '\u001b[13;2u');
    await key(view, 'three');
    await key(view, '\u001b\r');
    await key(view, 'four');
    await key(view, '\n');
    await key(view, 'five');
    expect(sent).toEqual([]);
    expect(controller.content).toBe('one\ntwo\nthree\nfour\nfive');
    await key(view, '\r');
    expect(sent).toEqual(['one\ntwo\nthree\nfour\nfive']);
  } finally {
    await view.unmount();
  }
});

test('Ctrl+A/E/K/U/W and Shift selection keep edits inside the draft', async () => {
  const fixture = createClientFixture();
  const view = await renderSolid(() => <Harness initialValue="hello world tail" onSubmit={() => {}} />, {
    client: fixture.client,
    width: 48,
  });
  try {
    await key(view, '\u0001');
    expect(controller.draft.cursor).toBe(0);
    await key(view, '\u0005');
    await key(view, '\u0017');
    expect(controller.content).toBe('hello world ');
    await key(view, '\u001b[D');
    await key(view, '\u000b');
    expect(controller.content).toBe('hello world');
    await key(view, '\u001b[1;2D');
    await key(view, 'X');
    expect(controller.content).toBe('hello worlX');
    await key(view, '\u0015');
    expect(controller.content).toBe('');
  } finally {
    await view.unmount();
  }
});

test('history restores unsent draft; Ctrl+R opens a filter panel that only changes the draft on Enter', async () => {
  const sent: string[] = [];
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => (
      <Harness
        initialValue="draft"
        initialHistory={['alpha one', 'beta', 'alpha two']}
        onSubmit={text => {
          sent.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 60},
  );
  try {
    await key(view, '\u001b[A');
    expect(controller.content).toBe('alpha two');
    await key(view, '\u001b[B');
    expect(controller.content).toBe('draft');
    await key(view, '\u0012');
    expect(view.frame()).toContain('Search prompts');
    expect(view.frame()).toContain('Session');
    // Tìm kiếm bắt đầu từ nội dung đã gõ; xóa hết để thấy toàn bộ lịch sử.
    expect(view.frame()).toContain('⌕ draft');
    for (let i = 0; i < 5; i++) await key(view, '\x7f');
    expect(view.frame()).toContain('Filter history…');
    await key(view, 'alpha');
    expect(controller.content).toBe('draft');
    expect(view.frame()).toContain('❯ alpha two');
    // Mũi tên ↓ đi xuống mục cũ hơn; mũi tên ↑ đi lên mục mới hơn.
    await key(view, '\u001b[B');
    expect(view.frame()).toContain('❯ alpha one');
    await key(view, '\u001b[A');
    expect(view.frame()).toContain('❯ alpha two');
    // Ctrl+R lặp nhảy sang mục kế tiếp và quay vòng khi tới cuối danh sách.
    await key(view, '\u0012');
    expect(view.frame()).toContain('❯ alpha one');
    await key(view, '\u0012');
    expect(view.frame()).toContain('❯ alpha two');
    controller.interrupt();
    await view.flush();
    expect(controller.search).toBeNull();
    expect(controller.content).toBe('draft');
    await key(view, '\u0012');
    for (let i = 0; i < 5; i++) await key(view, '\x7f');
    await key(view, 'beta');
    await key(view, '\r');
    expect(sent).toEqual([]);
    expect(controller.search).toBeNull();
    expect(controller.content).toBe('beta');
    await key(view, '\r');
    expect(sent).toEqual(['beta']);
  } finally {
    await view.unmount();
  }
});

test('history panel cycles scope and Ctrl+C closes it keeping the draft', async () => {
  const fixture = createClientFixture();
  const view = await renderSolid(() => <Harness initialValue="mine" initialHistory={['one']} onSubmit={() => {}} />, {
    client: fixture.client,
    width: 60,
  });
  try {
    await key(view, '\u0012');
    expect(controller.search?.scope).toBe('session');
    await key(view, '\t');
    expect(controller.search?.scope).toBe('project');
    expect(view.frame()).toContain('Project');
    expect(controller.content).toBe('mine');
    expect(controller.confirmExit()).toBe(false);
    await view.flush();
    expect(controller.search).toBeNull();
    expect(controller.content).toBe('mine');
  } finally {
    await view.unmount();
  }
});

test('restored SDK session user messages seed composer history', async () => {
  const fixture = createClientFixture({
    startSession: () => ({
      id: 'session',
      selection: {accountId: 'a', modelId: 'm'},
      messages: [
        {role: 'user', content: 'saved request'},
        {role: 'assistant', content: 'answer'},
      ],
    }),
  });
  fixture.client.createSession();
  const view = await renderSolid(() => <Harness onSubmit={() => {}} />, {client: fixture.client, width: 48});
  try {
    await key(view, '\u001b[A');
    expect(controller.content).toBe('saved request');
  } finally {
    await view.unmount();
  }
});

test('bracketed paste never executes embedded shell, commands or control shortcuts and sends full text', async () => {
  const sent: string[] = [];
  const content = 'intro\n!echo evil\n/help\n$skill\nlast';
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => (
      <Harness
        onSubmit={text => {
          sent.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    await view.mockInput.pasteBracketedText(content);
    await view.flush();
    expect(sent).toEqual([]);
    expect(view.frame()).toContain('[Pasted text #1 +4 lines]');
    expect(controller.content).toBe(content);
    await key(view, '\r');
    expect(sent).toEqual([content]);
  } finally {
    await view.unmount();
  }
});

test('a pasted absolute path is submitted as a prompt and slash commands are dispatched as typed', async () => {
  const content = '/Users/huynh/Documents/report.docx phân tích';
  const sent: string[] = [];
  const commands: string[] = [];
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV0sAAAAASUVORK5CYII=';
  const fixture = createClientFixture({
    prepareImage: async () => ({mime: 'image/png', data: png, name: 'screenshot.png'}),
  });
  const view = await renderSolid(
    () => (
      <Harness
        onSubmit={text => {
          sent.push(text);
        }}
        onCommand={text => {
          commands.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    await view.mockInput.pasteBracketedText(content);
    await view.flush();
    await key(view, '\r');
    expect(sent).toEqual([content]);
    expect(commands).toEqual([]);

    for (const command of ['/clear', '/unknown']) {
      await key(view, command);
      await key(view, '\r');
    }
    expect(sent).toEqual([content]);
    expect(commands).toEqual(['/clear', '/unknown']);

    await fixture.client.attachImage({mediaType: 'image/png', data: png});
    await view.mockInput.pasteBracketedText(content);
    await view.flush();
    await key(view, '\r');
    expect(sent).toEqual([content, content]);
  } finally {
    await view.unmount();
  }
});

test('a complete alias is dispatched as typed (the host maps /cost to its Stats tab); arguments and explicit unknown commands are retained', async () => {
  const commands: string[] = [];
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => (
      <Harness
        onSubmit={() => {
          throw Error('not a prompt');
        }}
        onCommand={text => {
          commands.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    await key(view, '/cost');
    await key(view, '\r');
    expect(commands).toEqual(['/cost']);
    await key(view, '/compact keep API');
    await key(view, '\r');
    expect(commands).toEqual(['/cost', '/compact keep API']);
    await key(view, '/does-not-exist args');
    await key(view, '\r');
    expect(commands.at(-1)).toBe('/does-not-exist args');
  } finally {
    await view.unmount();
  }
});

test('file suggestions stay gated before consent, replace only mention, and keep suffix', async () => {
  let reads = 0;
  const fixture = createClientFixture({
    listWorkspaceFiles: () => {
      reads++;
      return ['src/main.ts', 'src/test.ts'];
    },
  });
  const [workspaceAccess, setWorkspaceAccess] = createSignal(false);
  const view = await renderSolid(
    () => <Harness initialValue="read @src tail" workspaceAccess={workspaceAccess()} onSubmit={() => {}} />,
    {client: fixture.client, width: 48},
  );
  try {
    controller.setDraft({...controller.draft, cursor: 9});
    await view.flush();
    expect(reads).toBe(0);
    setWorkspaceAccess(true);
    await view.flush();
    await key(view, '\t');
    expect(reads).toBeGreaterThan(0);
    expect(controller.content).toBe('read @src/main.ts tail');
    expect(controller.draft.cursor).toBe('read @src/main.ts '.length);
  } finally {
    await view.unmount();
  }
});

test('skill slash and dollar completion come from the public SDK catalog', async () => {
  let catalogReads = 0;
  const fixture = createClientFixture({
    skills: () => {
      catalogReads++;
      return {
        skills: [
          {
            name: 'reviewer',
            description: 'Review changes',
            source: 'user',
            path: '/skills/reviewer/SKILL.md',
            shortPath: 'reviewer',
            directory: '/skills/reviewer',
            disableModelInvocation: false,
          },
        ],
        errors: [],
        warnings: [],
      };
    },
  });
  fixture.client.setToolsEnabled(true);
  const sent: string[] = [];
  const view = await renderSolid(
    () => (
      <Harness
        onSubmit={text => {
          sent.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    await key(view, '$re');
    await key(view, 'v');
    expect(catalogReads).toBe(1);
    await key(view, '\t');
    expect(controller.content).toBe('$reviewer ');
    await key(view, '\r');
    expect(sent).toEqual(['$reviewer']);
    await key(view, '/reviewer');
    await key(view, '\r');
    expect(sent.at(-1)).toBe('/reviewer');
  } finally {
    await view.unmount();
  }
});

test('unavailable memory writes and failed submission preserve the exact full draft', async () => {
  const fixture = createClientFixture();
  const [failThrow, setFailThrow] = createSignal(false);
  const view = await renderSolid(
    () => (
      <Harness
        initialValue="#remember this"
        onSubmit={() => {
          if (failThrow()) throw new Error('failure with private output');
          return false;
        }}
      />
    ),
    {client: fixture.client, width: 60},
  );
  try {
    await key(view, '\r');
    expect(controller.content).toBe('#remember this');
    expect(view.frame()).toContain('Not implemented');
    controller.setDraft({...controller.draft, value: 'keep me', cursor: 7});
    await view.flush();
    await key(view, '\r');
    expect(controller.content).toBe('keep me');
    setFailThrow(true);
    await view.flush();
    await key(view, '\r');
    expect(controller.content).toBe('keep me');
    expect(view.frame()).not.toContain('private output');
  } finally {
    await view.unmount();
  }
});

test('input and paste are disabled behind an overlay scope, preserving mounted state', async () => {
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => (
      <InputScope active={false}>
        <Harness
          initialValue="draft"
          onSubmit={() => {
            throw Error('inactive');
          }}
        />
      </InputScope>
    ),
    {client: fixture.client, width: 48},
  );
  try {
    await key(view, 'new');
    await view.mockInput.pasteBracketedText('a\nb\nc\nd\ne');
    await view.flush();
    await key(view, '\r');
    expect(controller.content).toBe('draft');
  } finally {
    await view.unmount();
  }
});

test('resize wraps wide text into bounded input rows while keeping the caret visible', async () => {
  const fixture = createClientFixture();
  const [width, setWidth] = createSignal(48);
  const view = await renderSolid(
    () => <Harness initialValue={'你好世界'.repeat(20)} width={width()} onSubmit={() => {}} />,
    {client: fixture.client, width: 48},
  );
  try {
    setWidth(20);
    await view.resize(20);
    expect(view.frame()).toContain('─'.repeat(20));
    expect(controller.content).toBe('你好世界'.repeat(20));
    const lines = view.frame().split('\n');
    const top = lines.indexOf('─'.repeat(20));
    const bottom = lines.indexOf('─'.repeat(20), top + 1);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeGreaterThan(top);
    const panelLines = lines.slice(top, bottom + 1);
    expect(lines.every(line => Bun.stringWidth(line) <= 20)).toBe(true);
    expect(panelLines.every(line => Bun.stringWidth(line) <= 20)).toBe(true);
    expect(panelLines.length).toBeLessThanOrEqual(8);
  } finally {
    await view.unmount();
  }
});

test('steering goes through the real SDK and clears only durably accepted input', async () => {
  const steered: string[] = [];
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => {
    finish = resolve;
  });
  const fixture = createClientFixture({
    startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
    async *sendTurn() {
      await waiting;
      yield {type: 'textDelta', text: 'done'};
    },
    steerTurn: (_id, content) => {
      steered.push(content);
      return {accepted: true, turnId: 't', steerId: 'st'};
    },
  });
  const iterator = fixture.client.sendMessage('original')[Symbol.asyncIterator]();
  const pending = iterator.next();
  const view = await renderSolid(
    () => (
      <Harness
        busy
        onSubmit={() => {
          throw Error('must steer');
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    const direction = '# New direction\nStart with the README.';
    await view.mockInput.pasteBracketedText(direction);
    await view.flush();
    await key(view, '\r');
    expect(steered).toEqual([direction]);
    expect(controller.content).toBe('');
    await key(view, '!echo unsafe');
    await key(view, '\r');
    expect(controller.content).toBe('!echo unsafe');
    expect(steered).toEqual([direction]);
  } finally {
    finish();
    await pending;
    await iterator.return?.();
    await view.unmount();
  }
});

test('finishing-turn input uses the SDK queue, while unavailable queues preserve draft', async () => {
  let finish!: () => void;
  const wait = new Promise<void>(resolve => {
    finish = resolve;
  });
  const queued: {id: string; content: string}[] = [];
  const fixture = createClientFixture({
    startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
    async *sendTurn() {
      await wait;
      yield {type: 'textDelta', text: 'done'};
    },
    steerTurn: () => ({accepted: false, reason: 'no_active_turn'}),
    enqueueNextTurn: (_id, content) => {
      const entry = {id: 'q', content};
      queued.push(entry);
      return entry;
    },
    listNextTurn: () => queued,
  });
  const iterator = fixture.client.sendMessage('original')[Symbol.asyncIterator]();
  const pending = iterator.next();
  const view = await renderSolid(
    () => (
      <Harness
        busy
        onSubmit={() => {
          throw Error('must queue');
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    const content = '/Users/huynh/a.docx phân tích';
    await view.mockInput.pasteBracketedText(content);
    await view.flush();
    await key(view, '\r');
    expect(fixture.client.queuedMessages()).toEqual([content]);
    expect(controller.content).toBe('');
    fixture.ports.enqueueNextTurn = undefined;
    await key(view, 'retained');
    await key(view, '\r');
    expect(controller.content).toBe('retained');
    expect(controller.notice).toContain('queue_unavailable');
  } finally {
    finish();
    await pending;
    await iterator.return?.();
    await view.unmount();
  }
});

test('shell uses SDK execution with cancellation and renders denial without fake success', async () => {
  let calls = 0;
  let signal: AbortSignal | undefined;
  const fixture = createClientFixture({
    startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
    runShellCommand: async (_command, executionSignal) => {
      calls++;
      signal = executionSignal;
      await new Promise<void>(resolve => executionSignal!.addEventListener('abort', () => resolve(), {once: true}));
      return {name: 'exec_command', callId: 'sh', status: 'denied', code: 'POLICY', content: 'denied'};
    },
  });
  fixture.client.setToolsEnabled(true);
  const view = await renderSolid(
    () => (
      <Harness
        initialValue="!echo hello"
        workspaceAccess
        onSubmit={() => {
          throw Error('shell is not a prompt');
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    await key(view, '\r');
    expect(calls).toBe(1);
    expect(controller.busy).toBe(true);
    expect(controller.interrupt()).toBe(true);
    await view.flush();
    expect(signal?.aborted).toBe(true);
    expect(controller.content).toBe('!echo hello');
    expect(controller.notice).toContain('Shell denied');
  } finally {
    await view.unmount();
  }
});

test('shell cannot bypass folder consent or SDK policy, and unmount aborts owned work', async () => {
  let calls = 0;
  let signal: AbortSignal | undefined;
  const fixture = createClientFixture({
    startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
    runShellCommand: async (_command, executionSignal) => {
      calls++;
      signal = executionSignal;
      await new Promise<void>(resolve => executionSignal!.addEventListener('abort', () => resolve(), {once: true}));
      return {name: 'exec_command', callId: 'sh', status: 'error', code: 'CANCELLED', content: 'cancelled'};
    },
  });
  fixture.client.setToolsEnabled(true);
  const [workspaceAccess, setWorkspaceAccess] = createSignal(false);
  const view = await renderSolid(
    () => <Harness initialValue="!echo hello" workspaceAccess={workspaceAccess()} onSubmit={() => {}} />,
    {client: fixture.client, width: 48},
  );
  try {
    await key(view, '\r');
    expect(calls).toBe(0);
    setWorkspaceAccess(true);
    await view.flush();
    await key(view, '\r');
    expect(calls).toBe(1);
    await view.unmount();
    expect(signal?.aborted).toBe(true);
  } finally {
    await view.unmount();
  }
});

test('Shell owns Esc and calls composer interrupt before cancelling host generation', async () => {
  const fixture = createClientFixture();
  const [busy, setBusy] = createSignal(false);
  const view = await renderSolid(() => <Harness initialValue="draft" busy={busy()} onSubmit={() => {}} />, {
    client: fixture.client,
    width: 48,
  });
  try {
    await key(view, '\u001b');
    expect(controller.content).toBe('draft');
    expect(controller.interrupt()).toBe(true);
    await view.flush();
    expect(controller.content).toBe('draft');
    expect(controller.notice).toBe('Esc again to clear');
    expect(controller.interrupt()).toBe(true);
    await view.flush();
    expect(controller.content).toBe('');
    setBusy(true);
    await view.flush();
    expect(controller.interrupt()).toBe(false);
  } finally {
    await view.unmount();
  }
});

test('failed history search restores draft instead of selecting the previous unrelated match', async () => {
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => <Harness initialValue="original draft" initialHistory={['old request']} onSubmit={() => {}} />,
    {client: fixture.client, width: 60},
  );
  try {
    await key(view, '\u0012');
    await key(view, 'missing');
    expect(view.frame()).toContain('No match');
    await key(view, '\r');
    expect(controller.content).toBe('original draft');
  } finally {
    await view.unmount();
  }
});

test('tiny terminal fallback never widens beyond the requested column count', async () => {
  const fixture = createClientFixture();
  const view = await renderSolid(() => <Harness width={3} initialValue="你好hello" onSubmit={() => {}} />, {
    client: fixture.client,
    width: 3,
  });
  try {
    expect(
      view
        .frame()
        .split('\n')
        .every(line => Bun.stringWidth(line) <= 3),
    ).toBe(true);
  } finally {
    await view.unmount();
  }
});

test('skill completion preserves the full pasted argument beyond the cursor', async () => {
  const fixture = createClientFixture({
    skills: () => ({
      skills: [
        {
          name: 'deployer',
          description: 'Deploy',
          source: 'user',
          path: '/s/SKILL.md',
          shortPath: 's',
          directory: '/s',
          disableModelInvocation: false,
        },
      ],
      errors: [],
      warnings: [],
    }),
  });
  fixture.client.setToolsEnabled(true);
  const sent: string[] = [];
  const view = await renderSolid(
    () => (
      <Harness
        initialValue="/depl "
        onSubmit={text => {
          sent.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    controller.paste('a\nb\nc\nd\ne');
    await view.flush();
    controller.setDraft({...controller.draft, cursor: 5});
    await view.flush();
    await key(view, '\r');
    expect(sent).toEqual(['/deployer a\nb\nc\nd\ne']);
  } finally {
    await view.unmount();
  }
});

test('a host-rendered shell success has no duplicate footer or persistent status notice', async () => {
  const notices: string[] = [];
  const results: unknown[] = [];
  const fixture = createClientFixture({
    startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
    runShellCommand: async () => ({name: 'exec_command', callId: 'sh', status: 'ok', content: 'marker', exitCode: 0}),
  });
  fixture.client.setToolsEnabled(true);
  const view = await renderSolid(
    () => (
      <Harness
        initialValue="!echo marker"
        workspaceAccess
        onSubmit={() => {
          throw Error('shell is not a model prompt');
        }}
        onShellResult={result => results.push(result)}
        onNotice={text => notices.push(text)}
      />
    ),
    {client: fixture.client, width: 48},
  );
  try {
    await key(view, '\r');
    expect(results).toHaveLength(1);
    expect(controller.content).toBe('');
    expect(controller.notice).toBe('');
    expect(notices).toEqual([]);
    expect(view.frame()).not.toContain('Shell ok.');
  } finally {
    await view.unmount();
  }
});

test('shell and memory presentation preserve dispatch prefixes and use full-width rules', async () => {
  for (const [draft, displayed] of [
    ['!echo hello', '! echo hello'],
    ['#remember this', '❯ #remember this'],
  ] as const) {
    const fixture = createClientFixture();
    const view = await renderSolid(() => <Harness initialValue={draft} width={60} onSubmit={() => {}} />, {
      client: fixture.client,
      width: 60,
    });
    try {
      expect(controller.content).toBe(draft);
      expect(view.frame()).toContain(displayed);
      expect(view.frame().split('─'.repeat(60))).toHaveLength(3);
    } finally {
      await view.unmount();
    }
  }
});

test('empty question mark opens shortcuts and consumes the closing key without submitting', async () => {
  const sent: string[] = [];
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => (
      <Harness
        width={100}
        onSubmit={text => {
          sent.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 100},
  );
  try {
    await key(view, '?');
    expect(controller.shortcuts).toBe(true);
    expect(controller.content).toBe('');
    expect(view.frame()).toContain('! for shell mode');
    expect(view.frame()).toContain('ctrl+t to toggle tasks');
    expect(view.frame()).not.toContain('shift+↑/↓ to change effort');
    await key(view, 'x');
    expect(controller.shortcuts).toBe(false);
    expect(controller.content).toBe('');
    expect(sent).toEqual([]);
    await key(view, 'literal?');
    expect(controller.content).toBe('literal?');
  } finally {
    await view.unmount();
  }
});

test('undo restores exact collapsed paste metadata and Ctrl+S stashes and restores it', async () => {
  const fixture = createClientFixture();
  const view = await renderSolid(() => <Harness onSubmit={() => {}} />, {client: fixture.client, width: 48});
  try {
    controller.paste('one\ntwo\nthree\nfour\nfive');
    await view.flush();
    const pasted = structuredClone(controller.draft);
    await key(view, 'x');
    await key(view, '\x1f');
    expect(controller.draft).toEqual(pasted);
    expect(controller.content).toBe('one\ntwo\nthree\nfour\nfive');
    await key(view, '\x13');
    expect(controller.content).toBe('');
    await key(view, '\x13');
    expect(controller.draft).toEqual(pasted);
    expect(controller.content).toBe('one\ntwo\nthree\nfour\nfive');
  } finally {
    await view.unmount();
  }
});

test('an occupied stash rejects replacement and retains the original full draft', async () => {
  const fixture = createClientFixture();
  const view = await renderSolid(() => <Harness initialValue="original" onSubmit={() => {}} />, {
    client: fixture.client,
    width: 48,
  });
  try {
    await key(view, '\x13');
    await key(view, 'competing');
    await key(view, '\x13');
    expect(controller.content).toBe('competing');
    expect(controller.notice).toContain('already stashed');
    controller.interrupt();
    controller.interrupt();
    await view.flush();
    expect(controller.content).toBe('');
    await key(view, '\x13');
    expect(controller.content).toBe('original');
  } finally {
    await view.unmount();
  }
});

test('double Esc and exit confirmation remain local and empty rewind reports unavailable', async () => {
  const notices: string[] = [];
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => <Harness initialValue="draft" onSubmit={() => {}} onNotice={text => notices.push(text)} />,
    {client: fixture.client, width: 48},
  );
  try {
    expect(controller.interrupt()).toBe(true);
    await view.flush();
    expect(controller.content).toBe('draft');
    expect(controller.notice).toBe('Esc again to clear');
    expect(controller.interrupt()).toBe(true);
    await view.flush();
    expect(controller.content).toBe('');
    expect(controller.confirmExit()).toBe(false);
    await view.flush();
    expect(controller.notice).toBe('Ctrl+C again to exit');
    expect(view.frame()).toContain('  Ctrl+C again to exit');
    expect(controller.confirmExit()).toBe(true);
    expect(notices).toEqual([]);
    controller.interrupt();
    controller.interrupt();
    await view.flush();
    expect(controller.notice).toContain('Not implemented: conversation rewind');
  } finally {
    await view.unmount();
  }
});

test('task/model shortcuts preserve the draft and unsupported native bridges never send input', async () => {
  let toggles = 0;
  const commands: string[] = [];
  const sent: string[] = [];
  const fixture = createClientFixture();
  const view = await renderSolid(
    () => (
      <Harness
        initialValue="keep me"
        onSubmit={text => {
          sent.push(text);
        }}
        onCommand={text => {
          commands.push(text);
        }}
        onToggleTasks={() => toggles++}
      />
    ),
    {client: fixture.client, width: 60},
  );
  try {
    await key(view, '\x14');
    await key(view, '\x1bp');
    expect(toggles).toBe(1);
    expect(commands).toEqual(['/model']);
    for (const keyCode of ['\x07', '\x16', '\x1a']) {
      await key(view, keyCode);
      expect(controller.notice || controller.slotNotice).toContain('Not implemented:');
      expect(controller.content).toBe('keep me');
    }
    expect(sent).toEqual([]);
  } finally {
    await view.unmount();
  }
});

test('advertised effort shortcuts update SDK preferences and reject during a live turn', async () => {
  const notices: string[] = [];
  let finish = () => {};
  const held = new Promise<void>(resolve => {
    finish = resolve;
  });
  const fixture = dialogFixture({
    startSession: () => ({id: 'effort', selection, messages: []}),
    async *sendTurn() {
      await held;
      yield {type: 'textDelta', text: 'done'};
    },
  });
  const view = await renderSolid(
    () => <Harness initialValue="draft" onSubmit={() => {}} onNotice={notice => notices.push(notice)} />,
    {client: fixture.client, width: 60},
  );
  try {
    expect(view.frame()).toContain('◐ default');
    await key(view, '\x1b[1;2A');
    expect(fixture.client.status().reasoningEffort).toBe('low');
    await key(view, '\x1b[1;2A');
    expect(fixture.client.status().reasoningEffort).toBe('high');
    const stream = fixture.client.sendMessage('hold')[Symbol.asyncIterator]();
    const next = stream.next();
    await view.flush();
    await key(view, '\x1bt');
    expect(fixture.client.status().reasoningEffort).toBe('high');
    expect(notices).toEqual(['Effort change rejected; current effort kept.']);
    await key(view, '\x1b[1;2B');
    expect(fixture.client.status().reasoningEffort).toBe('high');
    expect(notices).toHaveLength(2);
    expect(controller.notice).toContain('Effort change rejected');
    expect(controller.content).toBe('draft');
    finish();
    await next;
    await stream.return?.();
  } finally {
    await view.unmount();
  }
});

test.each([
  ['restores the last enabled effort', ['none', 'low', 'medium', 'high'], 'high', ['none', 'high']],
  ['cycles efforts when none is unavailable', ['low', 'medium', 'high'], 'low', ['medium', 'high', 'low']],
] as const)('Alt+T %s', async (_description, efforts, initial, targets) => {
  const fixture = dialogFixture({cachedModels: () => [{...model, reasoningEfforts: [...efforts]}]});
  fixture.client.setReasoningEffort(initial);
  const view = await renderSolid(() => <Harness onSubmit={() => {}} />, {client: fixture.client, width: 80});
  try {
    for (const target of targets) {
      await key(view, '\x1bt');
      expect(fixture.client.status().reasoningEffort).toBe(target);
      expect(controller.slotNotice).toBe(`Reasoning effort: ${target}`);
    }
  } finally {
    await view.unmount();
  }
});

test('Alt+T explains when the model advertises no reasoning effort controls', async () => {
  const fixture = dialogFixture({cachedModels: () => [{...model, reasoningEfforts: undefined}]});
  const setEffort = spyOn(fixture.client, 'setReasoningEffort');
  const view = await renderSolid(() => <Harness onSubmit={() => {}} />, {client: fixture.client, width: 80});
  try {
    await key(view, '\x1bt');
    expect(controller.slotNotice).toBe('Active model does not advertise reasoning effort controls.');
    expect(setEffort).not.toHaveBeenCalled();
  } finally {
    setEffort.mockRestore();
    await view.unmount();
  }
});

test('Ctrl+R shows stored timestamps and Ctrl+S cycles session project everywhere without changing the draft', async () => {
  const scopes: string[] = [];
  const fixture = dialogFixture({
    promptHistory: ({scope}) => {
      scopes.push(scope);
      return [
        {
          id: scope,
          sessionId: 'stored',
          content: `${scope} request`,
          timestamp: new Date(Date.now() - 11 * 60 * 60 * 1000).toISOString(),
        },
      ];
    },
  });
  const view = await renderSolid(() => <Harness initialValue="" width={100} onSubmit={() => {}} />, {
    client: fixture.client,
    width: 100,
  });
  try {
    await key(view, '\x12');
    expect(controller.search?.scope).toBe('everywhere');
    expect(view.frame()).toContain('11h ago');
    expect(view.frame()).toContain('everywhere request');
    await key(view, '\t');
    expect(controller.search?.scope).toBe('session');
    expect(view.frame()).toContain('session request');
    expect(view.frame()).not.toContain('everywhere request');
    await key(view, '\x13');
    expect(controller.search?.scope).toBe('project');
    await key(view, '\r');
    expect(controller.content).toBe('project request');
    expect(scopes).toContain('project');
  } finally {
    await view.unmount();
  }
});

test('SolidShell cycles permission mode on Shift+Tab through the ported composer footer', async () => {
  const fixture = dialogFixture();
  const view = await renderSolid(() => <SolidShell />, {client: fixture.client, width: 100, rows: 30});
  try {
    expect(view.frame()).toContain('⏸ manual mode on');
    await key(view, '\x1b[Z');
    expect(fixture.client.status().permissionMode).toBe('acceptEdits');
    expect(view.frame()).toContain('⏵⏵ accept edits on');
    await key(view, '\x1b[Z');
    expect(fixture.client.status().permissionMode).toBe('plan');
    expect(view.frame()).toContain('⏸ plan mode on');
    await key(view, '\x1b[Z');
    expect(fixture.client.status().permissionMode).toBe('default');
    expect(view.frame()).toContain('⏸ manual mode on');
  } finally {
    await view.unmount();
  }
});

test('Composer hides synthetic notifications from queued display and session Up history', async () => {
  const subagentNote =
    '<subagent id="ag-1" status="completed" type="worker" description="Fix auth">\nDone.\n</subagent>';
  const taskNote =
    '<task-notification>\nBackground command "bun test" completed (exit code 0)\nDone.\n</task-notification>';
  let waiting = [
    {steerId: 'syn-1', content: subagentNote},
    {steerId: 'syn-2', content: taskNote},
    {steerId: 'usr-1', content: 'real follow-up'},
  ];
  let retractCalls = 0;
  const fixture = dialogFixture({
    startSession: () => ({
      id: 'synthetic-iso',
      selection,
      messages: [
        {role: 'user' as const, content: 'first real prompt'},
        {role: 'assistant' as const, content: 'working'},
        {role: 'user' as const, content: subagentNote},
        {role: 'user' as const, content: taskNote},
        {role: 'user' as const, content: 'second real prompt'},
      ],
    }),
    queuedInput: () => waiting,
    retractQueuedEntries: () => {
      retractCalls++;
      return [];
    },
  });
  fixture.client.createSession();
  const view = await renderSolid(() => <Harness width={80} onSubmit={() => {}} />, {
    client: fixture.client,
    width: 80,
  });
  try {
    expect(controller.queued).toEqual(['real follow-up']);
    expect(view.frame()).toContain('real follow-up');
    expect(view.frame()).not.toContain('<subagent');
    expect(view.frame()).not.toContain('<task-notification>');

    // When only synthetic notifications remain queued, Up walks prompt history directly without retracting.
    waiting = [
      {steerId: 'syn-1', content: subagentNote},
      {steerId: 'syn-2', content: taskNote},
    ];
    await key(view, '\x1b[A');
    expect(retractCalls).toBe(0);
    expect(controller.queued).toEqual([]);
    expect(controller.content).toBe('second real prompt');
    await key(view, '\x1b[A');
    expect(controller.content).toBe('first real prompt');
  } finally {
    await view.unmount();
  }
});
