/** @jsxImportSource @opentui/solid */
import {KeyEvent} from '@opentui/core';
import {useRenderer} from '@opentui/solid';
import {afterEach, expect, setSystemTime, test} from 'bun:test';
import {createRoot, createSignal} from 'solid-js';
import {dialogFixture, selection} from '../../testing/dialog-fixture';
import {edit, verticalMove, wordLeft, wordRight} from './logic';
import {createVimState, stepVim, type VimState} from './vim';
import {ThemeEngine} from '../../theme/engine';
import {createClientFixture} from '../../testing/client-fixture';
import {createPasteState} from '../paste/main';
import {renderSolid} from '../../testing/render-solid';
import {SolidShell} from '../../shell/shell';
import {History} from '../history/main';
import {createKeybindings} from '../../contexts/keymap';
import {ComposerView} from './main';
import {ComposerFooter} from './status/footer';
import {useComposer, type ComposerController, type ComposerOptions} from './hooks/use-composer';
import {useHistorySearch} from './hooks/use-history-search';

afterEach(() => {
  setSystemTime();
});

const ARROW = {up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C'};
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV0sAAAAASUVORK5CYII=';

let controller: ComposerController;
function Harness(props: ComposerOptions & {width?: number; placeholder?: string}) {
  const state = useComposer({
    ...props,
    get onSubmit() {
      return props.onSubmit;
    },
    get onRewind() {
      return props.onRewind;
    },
    get onReadClipboardImage() {
      return props.onReadClipboardImage;
    },
    get busy() {
      return props.busy;
    },
    get inputWidth() {
      return (props.width ?? 80) - 3;
    },
  });
  controller = state;
  return <ComposerView controller={state} width={props.width ?? 80} placeholder={props.placeholder} />;
}

test('stepVim returns consumed=false on Escape in clean NORMAL mode and consumes pending/count/visual/insert', () => {
  const normal = {...createVimState(), mode: 'NORMAL' as const};
  const draft = createPasteState('hello');
  const cleanResult = stepVim(normal, draft, 'escape');
  expect(cleanResult.consumed).toBe(false);
  expect(cleanResult.state).toBe(normal);
  expect(cleanResult.draft).toBe(draft);

  const counted = stepVim(normal, draft, '2');
  const cancelCount = stepVim(counted.state, counted.draft, 'escape');
  expect(cancelCount.consumed).not.toBe(false);
  expect(cancelCount.state.count).toBe(0);

  const pendingOp = stepVim(normal, draft, 'd');
  const cancelPending = stepVim(pendingOp.state, pendingOp.draft, 'escape');
  expect(cancelPending.consumed).not.toBe(false);
  expect(cancelPending.state.pending).toBeUndefined();

  const visual = stepVim(normal, draft, 'v');
  const cancelVisual = stepVim(visual.state, visual.draft, 'escape');
  expect(cancelVisual.consumed).not.toBe(false);
  expect(cancelVisual.state.mode).toBe('NORMAL');
  expect(cancelVisual.draft.selectionAnchor).toBeUndefined();

  const inserted = createVimState();
  const leaveInsert = stepVim(inserted, draft, 'escape');
  expect(leaveInsert.consumed).not.toBe(false);
  expect(leaveInsert.state.mode).toBe('NORMAL');
});

test('Vim NORMAL Escape falls through to cancel a running turn and Esc Esc clears or rewinds', async () => {
  let aborted = false;
  let finish!: () => void;
  const held = new Promise<void>(resolve => {
    finish = resolve;
  });
  const fixture = dialogFixture({
    startSession: () => ({id: 'vim-esc', selection, messages: []}),
    async *sendTurn(_sessionId, _input, signal) {
      signal?.addEventListener('abort', () => {
        aborted = true;
        finish();
      });
      await held;
      yield {type: 'textDelta', text: 'done'};
    },
  });
  fixture.client.setEditorMode('vim');
  const view = await renderSolid(() => <SolidShell />, {client: fixture.client, width: 100, rows: 30});
  try {
    // Enter NORMAL mode with a draft, then verify Esc Esc clears the draft.
    await view.press('hello');
    await view.press('\x1b');
    expect(view.frame()).not.toContain('-- INSERT --');
    const now = Date.now();
    setSystemTime(new Date(now));
    await view.press('\x1b');
    expect(view.frame()).toContain('Esc again to clear');
    setSystemTime(new Date(now + 200));
    await view.press('\x1b');
    await view.flush();
    expect(view.frame()).not.toContain('hello');

    // Submit a prompt to start an active turn, switch back to NORMAL, then press Escape once to abort.
    await view.press('i');
    await view.press('run task');
    await view.press('\r');
    await view.flush();
    await view.press('\x1b'); // leaves INSERT -> NORMAL without cancelling
    expect(aborted).toBe(false);
    await view.press('\x1b'); // clean NORMAL Escape -> cancels running turn
    await view.flush();
    expect(aborted).toBe(true);
  } finally {
    finish();
    await view.unmount();
  }
});

test('Vim NORMAL Esc Esc invokes onRewind on an empty draft via Chat cancel while pending operator consumes Escape', async () => {
  let rewinds = 0;
  const fixture = dialogFixture();
  fixture.client.setEditorMode('vim');
  function ShellRouterHarness() {
    const state = useComposer({
      onSubmit: () => {},
      onRewind: () => rewinds++,
      inputWidth: 77,
    });
    controller = state;
    createKeybindings({
      Chat: {
        'chat:cancel': () => {
          state.interrupt();
        },
      },
    });
    return <ComposerView controller={state} width={80} />;
  }
  const view = await renderSolid(() => <ShellRouterHarness />, {
    client: fixture.client,
    width: 80,
  });
  try {
    await view.press('\x1b'); // INSERT -> NORMAL
    expect(controller.vimMode).toBe('NORMAL');
    // Pending operator consumes Escape instead of arming Esc Esc.
    await view.press('d');
    await view.press('\x1b');
    await view.flush();
    expect(controller.notice).toBe('');
    expect(rewinds).toBe(0);
    // Clean NORMAL Esc Esc falls through Vim -> Chat['chat:cancel'] -> onRewind.
    const now = Date.now();
    setSystemTime(new Date(now));
    await view.press('\x1b');
    expect(controller.notice).toBe('Esc again to clear');
    setSystemTime(new Date(now + 200));
    await view.press('\x1b');
    await view.flush();
    expect(rewinds).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('WORD regex keeps Vietnamese NFD combining marks intact across wordLeft/wordRight and composer shortcuts', async () => {
  const nfd = 'cha\u0300o tie\u0302\u0301ng vie\u0323\u0302t';
  const secondWordStart = 'cha\u0300o '.length;
  const secondWordEnd = 'cha\u0300o tie\u0302\u0301ng'.length;
  expect(wordRight(nfd, 0)).toBe('cha\u0300o'.length);
  expect(wordRight(nfd, 'cha\u0300o'.length)).toBe(secondWordEnd);
  expect(wordLeft(nfd, nfd.length)).toBe(secondWordEnd + 1);
  expect(wordLeft(nfd, secondWordEnd)).toBe(secondWordStart);

  const afterKillBack = edit({...createPasteState(nfd), cursor: nfd.length}, 'deleteWordBack');
  expect(afterKillBack.value).toBe('cha\u0300o tie\u0302\u0301ng ');

  // Vim w/b/e on Vietnamese NFD never splits base letters and combining marks.
  let vimState: VimState = {...createVimState(), mode: 'NORMAL'};
  let vimDraft = {...createPasteState(nfd), cursor: 0};
  ({state: vimState, draft: vimDraft} = stepVim(vimState, vimDraft, 'w'));
  expect(vimDraft.cursor).toBe(secondWordStart);
  ({state: vimState, draft: vimDraft} = stepVim(vimState, vimDraft, 'e'));
  expect(vimDraft.cursor).toBe(secondWordEnd - 1); // 'g' of second word
  ({state: vimState, draft: vimDraft} = stepVim(vimState, vimDraft, 'b'));
  expect(vimDraft.cursor).toBe(secondWordStart);

  const fixture = dialogFixture();
  const view = await renderSolid(() => <Harness initialValue={nfd} onSubmit={() => {}} />, {
    client: fixture.client,
    width: 80,
  });
  try {
    await view.press('\x1bb'); // Alt+B
    expect(controller.draft.cursor).toBe(secondWordEnd + 1);
    await view.press('\x1bf'); // Alt+F
    expect(controller.draft.cursor).toBe(nfd.length);
    await view.press('\x17'); // Ctrl+W
    expect(controller.content).toBe('cha\u0300o tie\u0302\u0301ng ');
  } finally {
    await view.unmount();
  }
});

test('Composer placeholder keeps leading emoji and grapheme clusters intact without lone surrogates', async () => {
  for (const placeholder of ['🚀 Deploy app', '👩🏽\u200d💻 Review code', 'e\u0301clair']) {
    const fixture = dialogFixture();
    const view = await renderSolid(() => <Harness placeholder={placeholder} onSubmit={() => {}} />, {
      client: fixture.client,
      width: 60,
    });
    try {
      const frame = view.frame();
      expect(frame.isWellFormed()).toBe(true);
      expect(frame).toContain(placeholder);
    } finally {
      await view.unmount();
    }
  }
});

test('verticalMove accounts for the bash mode ! prefix to match rendered columns and wrapping', async () => {
  const bashDraft = createPasteState('!echo\nworld');
  // From start of second line ('w' at index 6), moving up lands at index 1 ('e' after '!'), never 0.
  expect(verticalMove({...bashDraft, cursor: 6}, -1, 80)?.cursor).toBe(1);
  // From 'c' (index 3, column 2 after '! '), moving down lands at 'r' (index 8, column 2).
  expect(verticalMove({...bashDraft, cursor: 3}, 1, 80)?.cursor).toBe(8);
  expect(verticalMove({...bashDraft, cursor: 8}, -1, 80)?.cursor).toBe(3);

  // Wrapping at width=5: '!1234567890' displays '12345' on row 0 and '67890' on row 1.
  const wrapped = createPasteState('!1234567890');
  expect(verticalMove({...wrapped, cursor: 3}, 1, 5)?.cursor).toBe(8);
  expect(verticalMove({...wrapped, cursor: 8}, -1, 5)?.cursor).toBe(3);

  const fixture = dialogFixture();
  const view = await renderSolid(() => <Harness initialValue={'!echo\nworld'} onSubmit={() => {}} />, {
    client: fixture.client,
    width: 60,
  });
  try {
    await view.press('\x1b[H'); // Home on line 2 -> index 6 ('w')
    expect(controller.draft.cursor).toBe(6);
    await view.press(ARROW.up);
    expect(controller.draft.cursor).toBe(1); // 'e' after '!'
    await view.press(ARROW.down);
    expect(controller.draft.cursor).toBe(6);
  } finally {
    await view.unmount();
  }
});

test('selectedImage resets on submit, session switch, plain text paste and empty attachments', async () => {
  let sessionSeq = 0;
  const fixture = dialogFixture({
    startSession: () => ({id: `img-sess-${++sessionSeq}`, selection, messages: []}),
    prepareImage: async () => ({mime: 'image/png', data: PNG, name: 'clip.png'}),
  });
  fixture.client.createSession();
  const view = await renderSolid(
    () => <Harness onReadClipboardImage={async () => ({mediaType: 'image/png', data: PNG})} onSubmit={() => {}} />,
    {client: fixture.client, width: 80},
  );
  try {
    // 1. Reset after successful submit
    await view.press('\x16');
    await view.press(ARROW.left);
    expect(controller.selectedImage).toBe(0);
    await view.press('\r');
    expect(controller.selectedImage).toBeNull();

    // 2. Reset on plain text paste
    await view.press(ARROW.left);
    expect(controller.selectedImage).toBe(0);
    await view.mockInput.pasteBracketedText('caption text');
    await view.flush();
    expect(controller.selectedImage).toBeNull();

    // 3. Reset on session switch
    await view.press('\x15'); // clear text
    await view.press(ARROW.left);
    expect(controller.selectedImage).toBe(0);
    fixture.client.createSession();
    await view.flush();
    expect(controller.selectedImage).toBeNull();

    // 4. Reset when attachments become empty externally
    await view.press('\x16');
    await view.press(ARROW.left);
    expect(controller.selectedImage).toBe(0);
    for (const image of fixture.client.imageAttachments()) fixture.client.removeImageAttachment(image.id);
    await view.flush();
    expect(controller.selectedImage).toBeNull();
  } finally {
    await view.unmount();
  }
});

test('focused image chip supports Backspace, Delete and Escape even when Vim mode is enabled', async () => {
  const fixture = dialogFixture({
    prepareImage: async () => ({mime: 'image/png', data: PNG, name: 'clip.png'}),
  });
  fixture.client.setEditorMode('vim');
  const view = await renderSolid(
    () => <Harness busy onReadClipboardImage={async () => ({mediaType: 'image/png', data: PNG})} onSubmit={() => {}} />,
    {client: fixture.client, width: 80},
  );
  try {
    await fixture.client.attachImage({mediaType: 'image/png', data: PNG});
    await fixture.client.attachImage({mediaType: 'image/png', data: PNG});
    await view.flush();

    // Focus chip from INSERT mode, clear selection with Escape while staying in INSERT mode.
    await view.press(ARROW.left);
    expect(controller.selectedImage).toBe(1);
    await view.press('\x1b');
    expect(controller.selectedImage).toBeNull();
    expect(controller.vimMode).toBe('INSERT');

    // Switch to NORMAL mode, focus chip with Left, navigate and remove via Backspace and Delete.
    await view.press('\x1b');
    expect(controller.vimMode).toBe('NORMAL');
    await view.press(ARROW.left);
    expect(controller.selectedImage).toBe(1);
    await view.press('\x1b');
    expect(controller.selectedImage).toBeNull();

    await view.press(ARROW.left);
    expect(controller.selectedImage).toBe(1);
    await view.press(ARROW.left);
    expect(controller.selectedImage).toBe(0);
    await view.press('\x7f'); // Backspace removes first chip
    await view.flush();
    expect(fixture.client.imageAttachments()).toHaveLength(1);
    expect(controller.selectedImage).toBe(0);

    await view.press('\x1b[3~'); // Delete removes remaining chip
    await view.flush();
    expect(fixture.client.imageAttachments()).toHaveLength(0);
    expect(controller.selectedImage).toBeNull();
  } finally {
    await view.unmount();
  }
});

test('useHistorySearch memoizes found matches across selection moves and supports Ctrl+U to clear query', async () => {
  const fixture = dialogFixture();
  const [tick, setTick] = createSignal(0);
  const search = createRoot(dispose => {
    const controller = useHistorySearch({
      client: fixture.client,
      initialHistory: ['alpha one', 'beta two', 'alpha three'],
      activeSessionId: () => undefined,
      inputWidth: () => 74,
      isMounted: () => true,
      tick,
      reactiveRevision: () => 0,
      getDraft: () => createPasteState('alp'),
      updateDraft: () => {},
      changeDraft: () => {},
      reconcileDraft: (_from, to) => to,
      clearVimColumn: () => {},
      dismissMenu: () => {},
      report: () => {},
      rerender: () => setTick(n => n + 1),
      clearNotice: () => {},
    });
    return {controller, dispose};
  });
  try {
    search.controller.searchOpen();
    const firstFound = search.controller.found();
    expect(firstFound.map(e => e.content)).toEqual(['alpha three', 'alpha one']);
    search.controller.searchMove(1);
    expect(search.controller.search()?.selected).toBe(1);
    expect(search.controller.found()).toBe(firstFound);

    const view = await renderSolid(
      () => (
        <Harness initialValue="alp" initialHistory={['alpha one', 'beta two', 'alpha three']} onSubmit={() => {}} />
      ),
      {client: fixture.client, width: 80},
    );
    try {
      await view.press('\x12'); // Ctrl+R opens with prefilled query 'alp'
      expect(view.frame()).toContain('⌕ alp');
      expect(view.frame()).not.toContain('beta two');
      await view.press('\x15'); // Ctrl+U clears query
      expect(controller.search?.query).toBe('');
      expect(view.frame()).toContain('Filter history…');
      expect(view.frame()).toContain('beta two');
    } finally {
      await view.unmount();
    }
  } finally {
    search.dispose();
  }
});

test('History panel truncates CJK and emoji previews and queries by terminal cell width without overflow', async () => {
  const widePreview = `${'日本語'.repeat(12)}\n${'👩🏽\u200d💻🚀'.repeat(12)}`;
  const wideQuery = '日本語👩🏽\u200d💻'.repeat(10);
  const view = await renderSolid(() => <History query={wideQuery} matches={[widePreview]} selected={0} width={40} />, {
    width: 40,
  });
  try {
    const frame = view.frame();
    expect(frame.isWellFormed()).toBe(true);
    const lines = frame.split('\n');
    expect(lines.every(line => Bun.stringWidth(line) <= 40)).toBe(true);
  } finally {
    await view.unmount();
  }
});

test('ComposerFooter never overflows narrow terminal widths across all footer modes', async () => {
  const cases = [
    {
      name: 'idle',
      props: {
        mode: 'default' as const,
        model: 'gpt-5.4-very-long-model-name-日本語',
        effort: 'high',
        fastMode: true,
        showHelp: true,
        goalChip: {label: '◎ goal 2/12', active: true},
        context: {usedTokens: 42000, modelLimitTokens: 500000},
        costUSD: 0.05,
      },
    },
    {
      name: 'busy',
      props: {
        mode: 'acceptEdits' as const,
        busy: true,
        bash: true,
        model: 'gpt-5.4',
        effort: 'high',
        agents: 1,
        shells: 2,
        transcriptHint: 'ctrl+o for transcript',
      },
    },
    {name: 'exitKey', props: {mode: 'default' as const, exitKey: 'Ctrl+C'}},
    {name: 'message', props: {mode: 'default' as const, message: 'Long status message 日本語テスト', busy: true}},
    {name: 'remaining', props: {mode: 'default' as const, remaining: 10}},
    {
      name: 'shortcuts',
      props: {
        mode: 'default' as const,
        shortcuts: [
          ['! for shell mode', '/ for commands'],
          ['esc esc to clear input', 'shift+tab to cycle modes'],
          ['ctrl+shift+_ to undo', 'ctrl+g to edit in $EDITOR'],
        ],
      },
    },
  ];
  for (const width of [4, 6, 8, 12, 16, 20, 24, 30, 36]) {
    for (const entry of cases) {
      const view = await renderSolid(() => <ComposerFooter {...entry.props} width={width} />, {width, rows: 10});
      try {
        const lines = view.frame().split('\n');
        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
      } finally {
        await view.unmount();
      }
    }
  }
});

test('collapsed single-line paste starting with ! renders char count label and submits as text without running bash', async () => {
  const sent: string[] = [];
  let shellCalls = 0;
  const fixture = createClientFixture({
    runShellCommand: async () => {
      shellCalls++;
      throw new Error('collapsed paste must not invoke runShellCommand');
    },
  });
  const longBashLookalike = `!echo safe ${'x'.repeat(1200)}`;
  const view = await renderSolid(
    () => (
      <Harness
        initialHistory={[]}
        onSubmit={text => {
          sent.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 80},
  );
  try {
    await view.mockInput.pasteBracketedText(longBashLookalike);
    await view.flush();
    expect(view.frame()).toContain('[Pasted text #1 · 1.2k chars]');
    expect(view.frame()).not.toContain('! for shell mode');
    await view.press('\r');
    expect(shellCalls).toBe(0);
    expect(sent).toEqual([longBashLookalike]);
  } finally {
    await view.unmount();
  }
});

test('Vim NORMAL mode renders indicator and showcmd, opens ? on empty draft, styles VISUAL differently from caret, and ignores NFD single grapheme paste', async () => {
  const fixture = dialogFixture();
  fixture.client.setEditorMode('vim');
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await engine.initialize();
  const view = await renderSolid(() => <Harness initialValue="hello world" onSubmit={() => {}} />, {
    client: fixture.client,
    width: 100,
    themeEngine: engine,
  });
  try {
    await view.press('\x1b');
    expect(view.frame()).toContain('-- NORMAL --');

    await view.press('2');
    expect(view.frame()).toMatch(/-- NORMAL --\s+2/);
    await view.press('d');
    expect(view.frame()).toMatch(/-- NORMAL --\s+2d/);
    await view.press('\x1b');

    // Visual selection background differs from caret inverse styling.
    await view.press('0');
    await view.press('v');
    await view.press('l');
    expect(view.frame()).toContain('-- VISUAL --');
    const draftLine = view.captureSpans().lines.find(line =>
      line.spans
        .map(span => span.text)
        .join('')
        .includes('hello'),
    )!;
    const selectionSpan = draftLine.spans.find(span => span.text === 'h');
    const caretSpan = draftLine.spans.find(span => span.text === 'e');
    expect(selectionSpan?.bg).toBeDefined();
    expect(caretSpan).toBeDefined();
    expect(selectionSpan!.attributes).not.toBe(caretSpan!.attributes);
    await view.press('\x1b');

    // Coalesced NFD Vietnamese grapheme must never auto-paste in NORMAL mode.
    view.renderer.keyInput.emit(
      'keypress',
      new KeyEvent({
        name: '',
        sequence: 'a\u0301',
        ctrl: false,
        shift: false,
        meta: false,
        option: false,
        super: false,
        number: false,
        raw: 'a\u0301',
        eventType: 'press',
        source: 'raw',
      }),
    );
    await view.flush();
    expect(controller.content).toBe('hello world');

    // Clear draft while in NORMAL mode and open shortcuts with '?'.
    await view.press('d');
    await view.press('d');
    expect(controller.content).toBe('');
    await view.press('?');
    expect(view.frame()).toContain('! for shell mode');
  } finally {
    await view.unmount();
  }
});

test('Composer updates renderer IME cursor position when active and hides it behind search popup', async () => {
  const fixture = dialogFixture();
  const calls: Array<{x: number; y: number; visible: boolean}> = [];
  function ImeHarness() {
    const renderer = useRenderer();
    const original = renderer.setCursorPosition.bind(renderer);
    renderer.setCursorPosition = (x: number, y: number, visible: boolean) => {
      calls.push({x, y, visible});
      original(x, y, visible);
    };
    return <Harness initialHistory={['alpha']} onSubmit={() => {}} />;
  }
  const view = await renderSolid(() => <ImeHarness />, {client: fixture.client, width: 80});
  try {
    const visibleBefore = calls.filter(call => call.visible);
    expect(visibleBefore.length).toBeGreaterThan(0);
    const startX = visibleBefore.at(-1)!.x;
    expect(startX).toBeGreaterThanOrEqual(3);
    expect(visibleBefore.at(-1)!.y).toBeGreaterThanOrEqual(1);

    await view.press('ab');
    const afterType = calls.filter(call => call.visible).at(-1)!;
    expect(afterType.x).toBe(startX + 2);

    await view.press('\x12'); // Ctrl+R popup obscures the input caret
    expect(calls.at(-1)?.visible).toBe(false);

    await view.press('\x1b');
    expect(calls.at(-1)?.visible).toBe(true);
  } finally {
    await view.unmount();
  }
});

test('Ctrl+R blocks Shift+Tab, Ctrl+O and Ctrl+X chords while routing Ctrl+P and Ctrl+N', async () => {
  const fixture = dialogFixture();
  let modeCycles = 0;
  let transcripts = 0;
  let commands = 0;
  function OuterHarness() {
    createKeybindings({
      Global: {
        'app:toggleTranscript': () => {
          transcripts++;
        },
        'app:commandPalette': () => {
          commands++;
        },
      },
      Chat: {
        'chat:cycleMode': () => {
          modeCycles++;
        },
      },
    });
    return <Harness initialHistory={['one', 'two', 'three']} onSubmit={() => {}} />;
  }
  const view = await renderSolid(() => <OuterHarness />, {client: fixture.client, width: 80});
  try {
    await view.press('\x12');
    expect(controller.search?.selected).toBe(0);
    await view.press('\x0e'); // Ctrl+N moves down to older match
    expect(controller.search?.selected).toBe(1);
    await view.press('\x10'); // Ctrl+P moves up back to newer match
    expect(controller.search?.selected).toBe(0);

    // Shift+Tab cycles search scope backwards without leaking to outer chat:cycleMode.
    await view.press('\x1b[Z'); // Shift+Tab
    await view.press('\x0f'); // Ctrl+O
    await view.press('\x18'); // Ctrl+X prefix
    await view.press('p'); // would complete ctrl+x p if chord wasn't swallowed
    expect(modeCycles).toBe(0);
    expect(transcripts).toBe(0);
    expect(commands).toBe(0);
    expect(controller.search?.query).toBe('p');
  } finally {
    await view.unmount();
  }
});

test('Up preserves PasteEntry on queued retract, skips history when image chip is focused, and exit hint hides ctrl+y', async () => {
  const multilineQueued = 'q1\nq2\nq3\nq4\nq5';
  let waiting = [{steerId: 's1', content: multilineQueued}];
  const fixture = createClientFixture({
    startSession: () => ({id: 'audit-queue', selection, messages: []}),
    prepareImage: async () => ({mime: 'image/png', data: PNG, name: 'clip.png'}),
    queuedInput: () => waiting,
    retractQueuedEntries: () => {
      const taken = waiting;
      waiting = [];
      return taken.map(p => ({id: p.steerId, type: 'text' as const, content: p.content}));
    },
  });
  fixture.client.createSession();
  const submitted: string[] = [];
  const view = await renderSolid(
    () => (
      <Harness
        initialHistory={['older history prompt']}
        onReadClipboardImage={async () => ({data: PNG, mediaType: 'image/png'})}
        onSubmit={text => {
          submitted.push(text);
        }}
      />
    ),
    {client: fixture.client, width: 80},
  );
  try {
    // Retracting multi-line queued input preserves PasteEntry folding.
    await view.press(ARROW.up);
    await view.flush();
    expect(controller.draft.pastes).toHaveLength(1);
    expect(view.frame()).toContain('[Pasted text #1 +4 lines]');
    await view.press('\r');
    expect(submitted).toEqual([multilineQueued]);

    // Focusing an image chip protects the current draft from history overwrite on Up.
    await fixture.client.attachImage({mediaType: 'image/png', data: PNG});
    await view.flush();
    await view.press('keep draft');
    await view.press('\x01'); // Ctrl+A to cursor 0
    await view.press(ARROW.left); // focus [Image #1]
    expect(controller.selectedImage).toBe(0);
    await view.press(ARROW.up);
    expect(controller.content).toBe('keep draft');
    expect(controller.selectedImage).toBe(0);

    // Exit confirmation hides the prior ctrl+y deleted-text hint.
    await view.press('\x1b');
    expect(controller.confirmExit()).toBe(false);
    await view.flush();
    expect(controller.content).toBe('');
    expect(view.frame()).toContain('ctrl+y to paste deleted text');
    expect(controller.confirmExit()).toBe(false);
    await view.flush();
    expect(view.frame()).toContain('Ctrl+C again to exit');
    expect(view.frame()).not.toContain('ctrl+y to paste deleted text');
  } finally {
    await view.unmount();
  }
});
