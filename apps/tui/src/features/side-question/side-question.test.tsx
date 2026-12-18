/** @jsxImportSource @opentui/solid */
import {afterEach, describe, expect, test} from 'bun:test';
import {CosmewError} from '@cosmew/contracts';
import type {AskSideQuestionOptions} from '@cosmew/sdk';
import {createSignal} from 'solid-js';
import {SolidApp} from '../../shell/app';
import {routeCommand} from '../../shell/commands/main';
import {SolidShell} from '../../shell/shell';
import {dialogFixture, selection, session} from '../../testing/dialog-fixture';
import {renderSolid} from '../../testing/render-solid';
import {cleanupSessionViews, renderSessionView} from '../../testing/session-view';
import {waitForCondition, waitForFrame} from '../../testing/wait';
import {ThemeEngine} from '../../theme/engine';
import {
  availableSideQuestionActions,
  canHandleSideQuestionShortcut,
  computeSideQuestionCardRows,
  computeSideQuestionLayout,
  formatSideQuestionBody,
  formatSideQuestionError,
  INITIAL_SIDE_QUESTION_STATE,
  sideQuestionHeaderParts,
  sideQuestionShortcutHint,
} from './logic';
import {SideQuestionCard} from './views/side-question-card';
import type {SideQuestionState} from './types';

afterEach(cleanupSessionViews);

function normalizeAskOptions(options?: AbortSignal | AskSideQuestionOptions): AskSideQuestionOptions {
  if (!options) return {};
  if ('aborted' in options) return {signal: options};
  return options;
}

function show(view: Awaited<ReturnType<typeof renderSessionView>>, text: string) {
  return waitForFrame({lastFrame: view.frame}, frame => frame.includes(text));
}

describe('side-question pure logic', () => {
  test('computeSideQuestionLayout and computeSideQuestionCardRows stay within small <20 row terminals', () => {
    for (const [cols, rows] of [
      [20, 8],
      [40, 10],
      [40, 15],
      [60, 19],
      [80, 24],
      [120, 40],
    ] as const) {
      const layout = computeSideQuestionLayout(cols, rows);
      expect(layout.outerWidth).toBe(cols);
      expect(layout.innerWidth).toBeGreaterThanOrEqual(1);
      expect(layout.maxBodyRows).toBeGreaterThanOrEqual(1);
      const longState: SideQuestionState = {
        phase: 'answered',
        question: 'Long question',
        answer: Array.from({length: 40}, (_, index) => `Line ${index + 1} with extra text`).join('\n'),
        error: '',
        copied: false,
        startedAt: 1,
      };
      const totalCardRows = computeSideQuestionCardRows({
        state: longState,
        terminalColumns: cols,
        terminalRows: rows,
        language: 'en',
      });
      expect(totalCardRows).toBeLessThan(rows);
    }
    expect(computeSideQuestionLayout(40, 10).compact).toBe(true);
    expect(computeSideQuestionLayout(40, 15).compact).toBe(false);
    expect(
      computeSideQuestionCardRows({
        state: INITIAL_SIDE_QUESTION_STATE,
        terminalColumns: 80,
        terminalRows: 24,
        language: 'en',
      }),
    ).toBe(0);
  });

  test('formatSideQuestionBody handles streaming tail, answered truncation, placeholders, and errors', () => {
    const placeholder = formatSideQuestionBody({
      phase: 'streaming',
      answer: '',
      error: '',
      width: 40,
      maxBodyRows: 5,
      language: 'vi',
    });
    expect(placeholder.lines).toEqual(['Đang trả lời…']);
    expect(placeholder.isPlaceholder).toBe(true);

    const streamingTail = formatSideQuestionBody({
      phase: 'streaming',
      answer: Array.from({length: 10}, (_, index) => `Stream ${index + 1}`).join('\n'),
      error: '',
      width: 40,
      maxBodyRows: 4,
      language: 'en',
    });
    expect(streamingTail.lines).toEqual(['Stream 7', 'Stream 8', 'Stream 9', 'Stream 10']);
    expect(streamingTail.truncatedTop).toBe(6);

    const answeredLong = formatSideQuestionBody({
      phase: 'answered',
      answer: Array.from({length: 8}, (_, index) => `Answer ${index + 1}`).join('\n'),
      error: '',
      width: 60,
      maxBodyRows: 4,
      language: 'en',
    });
    expect(answeredLong.lines).toHaveLength(4);
    expect(answeredLong.lines.slice(0, 3)).toEqual(['Answer 1', 'Answer 2', 'Answer 3']);
    expect(answeredLong.lines[3]).toContain('+5 more lines');
    expect(answeredLong.truncatedBottom).toBe(5);

    const errorBody = formatSideQuestionBody({
      phase: 'error',
      answer: '',
      error: '\x1b[31mRate limit\x1b[0m',
      width: 40,
      maxBodyRows: 4,
      language: 'en',
    });
    expect(errorBody.isError).toBe(true);
    expect(errorBody.lines).toEqual(['Rate limit']);
  });

  test('bilingual labels, header fitting, and shortcut eligibility respect every guard', () => {
    expect(
      sideQuestionShortcutHint({
        phase: 'streaming',
        hasAnswer: false,
        submissionBusy: true,
        language: 'vi',
        maxWidth: 80,
      }),
    ).toBe('Esc hủy · lượt chính vẫn chạy');
    expect(
      sideQuestionShortcutHint({
        phase: 'answered',
        hasAnswer: true,
        submissionBusy: false,
        language: 'vi',
        maxWidth: 80,
      }),
    ).toBe('Esc / Enter / Space đóng · c sao chép');
    expect(
      sideQuestionShortcutHint({
        phase: 'answered',
        hasAnswer: true,
        submissionBusy: false,
        language: 'en',
        maxWidth: 80,
      }),
    ).toBe('Esc / Enter / Space dismiss · c copy');
    expect(
      sideQuestionShortcutHint({
        phase: 'error',
        hasAnswer: false,
        submissionBusy: false,
        language: 'en',
        maxWidth: 80,
      }),
    ).toBe('Esc / Enter / Space dismiss');

    const header = sideQuestionHeaderParts({
      question: 'Why does   this fail across\nmultiple lines?',
      phase: 'answered',
      copied: true,
      truncatedTop: 0,
      width: 40,
      language: 'vi',
    });
    expect(header.prefix).toBe('/btw');
    expect(header.badge).toBe('Đã sao chép');
    expect(header.question).not.toContain('\n');

    const answeredState: SideQuestionState = {
      phase: 'answered',
      question: 'q',
      answer: 'yes',
      error: '',
      copied: false,
      startedAt: 1,
    };
    expect(availableSideQuestionActions(answeredState)).toEqual({dismiss: true, cancel: false, copy: true});
    expect(
      canHandleSideQuestionShortcut({
        state: answeredState,
        overlayActive: false,
        detailed: false,
        composerEmpty: true,
        hasAttachments: false,
        autocompleteOpen: false,
        searchOpen: false,
        shortcutsOpen: false,
        inlineShellActive: false,
        footerFocused: false,
        diffFocused: false,
      }),
    ).toEqual({canDismiss: true, canCopy: true});

    for (const patch of [
      {overlayActive: true},
      {detailed: true},
      {composerEmpty: false},
      {hasAttachments: true},
      {autocompleteOpen: true},
      {searchOpen: true},
      {shortcutsOpen: true},
      {inlineShellActive: true},
      {footerFocused: true},
      {diffFocused: true},
    ] as const) {
      expect(
        canHandleSideQuestionShortcut({
          state: answeredState,
          overlayActive: false,
          detailed: false,
          composerEmpty: true,
          hasAttachments: false,
          autocompleteOpen: false,
          searchOpen: false,
          shortcutsOpen: false,
          inlineShellActive: false,
          footerFocused: false,
          diffFocused: false,
          ...patch,
        }),
      ).toEqual({canDismiss: false, canCopy: false});
    }

    expect(formatSideQuestionError(new CosmewError('AUTH'), 'en')).toContain('/btw');
    expect(formatSideQuestionError(new CosmewError('RATE_LIMIT'), 'vi')).toContain('/btw');
  });
});

describe('SideQuestionCard rendering', () => {
  test('renders clean card across dark, light, and small terminal sizes without overflowing width', async () => {
    const [state] = createSignal<SideQuestionState>({
      phase: 'answered',
      question: 'Explain cache key reuse',
      answer: 'Line 1\nLine 2',
      error: '',
      copied: true,
      startedAt: 1,
    });
    const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: false});
    await engine.initialize();
    const view = await renderSolid(
      () => <SideQuestionCard state={state()} width={40} terminalRows={15} submissionBusy={false} />,
      {themeEngine: engine, width: 40, rows: 15},
    );
    try {
      const frame = view.frame();
      expect(frame).toContain('/btw Explain cache key reuse');
      expect(frame).toContain('Copied');
      expect(frame).toContain('Line 1');
      expect(frame).toContain('Line 2');
      for (const line of frame.split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    } finally {
      await view.unmount();
    }
  });
});

describe('SolidShell /btw integration', () => {
  test('streams mid-turn while agent is busy, resets cleanly on onReset, clears draft immediately, and keeps transcript untouched', async () => {
    let finishTurn!: () => void;
    const heldTurn = new Promise<void>(resolve => {
      finishTurn = resolve;
    });
    let resolveSide!: (value: {text: string}) => void;
    const heldSide = new Promise<{text: string}>(resolve => {
      resolveSide = resolve;
    });
    let capturedOpts!: AskSideQuestionOptions;
    let capturedQuestion = '';
    const copied: string[] = [];

    const {client} = dialogFixture({
      startSession: () => ({id: session.id, selection, messages: []}),
      async *sendTurn(_id, content, signal) {
        yield {type: 'textDelta', text: `Main reply to ${content}`};
        await heldTurn;
        if (!signal?.aborted) yield {type: 'textDelta', text: ' [main-done]'};
      },
      async askSideQuestion(input, options) {
        capturedQuestion = input.question;
        capturedOpts = normalizeAskOptions(options);
        return await heldSide;
      },
    });

    const view = await renderSessionView(
      () => (
        <SolidShell
          copyText={async text => {
            copied.push(text);
            return true;
          }}
        />
      ),
      {client, width: 100, rows: 30},
    );
    try {
      // Start main turn and keep it busy.
      await view.press('Work on main task\r');
      await show(view, 'Main reply to Work on main task');
      expect(client.isSending()).toBe(true);

      // Submit /btw while main turn is running.
      await view.press('/btw   what   files?  \r');
      await show(view, '/btw what files?');
      // Draft cleared immediately and prompt stays free.
      expect(view.frame()).not.toContain('❯ /btw');
      expect(view.frame()).toContain('Answering…');
      expect(view.frame()).toContain('Esc cancel · main turn continues');
      expect(capturedQuestion).toBe('what   files?');

      // Stream chunks preserving whitespace, then reset and stream corrected chunks.
      capturedOpts.onDelta?.('stale ');
      capturedOpts.onDelta?.('chunk');
      await show(view, 'stale chunk');
      capturedOpts.onReset?.();
      capturedOpts.onDelta?.('alpha ');
      capturedOpts.onDelta?.(' beta');
      await show(view, 'alpha  beta');

      // Resolve final text.
      resolveSide({text: 'alpha  beta final'});
      await show(view, 'alpha  beta final');
      expect(view.frame()).toContain('Esc / Enter / Space dismiss · c copy');

      // Pressing c copies full response without typing 'c' into the composer.
      await view.press('c');
      await show(view, 'Copied');
      expect(copied).toEqual(['alpha  beta final']);
      expect(view.frame()).not.toContain('❯ c');

      // Typing a steer message (not starting with c/Space/Enter) works normally including spaces and 'c'.
      await view.press('steer check cache');
      expect(view.frame()).toContain('❯ steer check cache');
      expect(view.frame()).toContain('alpha  beta final');

      // Clear draft, then dismiss with Space (does not insert space into composer).
      await view.press('\x15');
      await view.press(' ');
      await waitForCondition(() => !view.frame().includes('alpha  beta final'), 2000);
      expect(view.frame()).toContain('❯ Type to queue or steer');

      // Main turn is still alive and completes cleanly without any /btw transcript pollution.
      expect(client.isSending()).toBe(true);
      finishTurn();
      await show(view, 'Main reply to Work on main task [main-done]');
      expect(
        client
          .activeSession()
          ?.messages.map(m => m.content)
          .join('\n'),
      ).not.toContain('what   files?');
    } finally {
      finishTurn();
    }
  });

  test('Esc and Ctrl+C abort/dismiss /btw without cancelling active main turn or pausing goal; next Esc cancels main turn', async () => {
    let finishTurn!: () => void;
    const heldTurn = new Promise<void>(resolve => {
      finishTurn = resolve;
    });
    let mainAborted = false;
    let sideAborts = 0;
    let sideCalls = 0;

    const {client} = dialogFixture({
      startSession: () => ({id: session.id, selection, messages: []}),
      async *sendTurn(_id, _content, signal) {
        yield {type: 'textDelta', text: 'Main turn running'};
        await Promise.race([
          heldTurn,
          new Promise<void>(resolve =>
            signal?.addEventListener(
              'abort',
              () => {
                mainAborted = true;
                resolve();
              },
              {once: true},
            ),
          ),
        ]);
      },
      askSideQuestion(_input, options) {
        const opts = normalizeAskOptions(options);
        sideCalls++;
        return new Promise((_resolve, reject) => {
          opts.signal?.addEventListener(
            'abort',
            () => {
              sideAborts++;
              reject(new CosmewError('CANCELLED'));
            },
            {once: true},
          );
        });
      },
    });

    const view = await renderSessionView(() => <SolidShell />, {client, width: 100, rows: 30});
    try {
      await view.press('Start turn\r');
      await show(view, 'Main turn running');

      // 1) Esc cancels streaming /btw, keeps main turn running.
      await view.press('/btw first\r');
      await show(view, '/btw first');
      await view.press('\x1b');
      await waitForCondition(() => sideAborts === 1 && !view.frame().includes('/btw first'), 2000);
      expect(mainAborted).toBe(false);
      expect(client.isSending()).toBe(true);

      // 2) Ctrl+C also aborts/closes /btw without aborting main turn.
      await view.press('/btw second\r');
      await show(view, '/btw second');
      await view.press('\x03');
      await waitForCondition(() => sideAborts === 2 && !view.frame().includes('/btw second'), 2000);
      expect(mainAborted).toBe(false);
      expect(client.isSending()).toBe(true);

      // 3) Re-asking /btw while previous is running aborts old request; next Esc after closing cancels main turn.
      await view.press('/btw third\r');
      await show(view, '/btw third');
      await view.press('/btw fourth\r');
      await show(view, '/btw fourth');
      expect(sideCalls).toBe(4);
      expect(sideAborts).toBe(3);

      await view.press('\x1b'); // closes /btw fourth
      await waitForCondition(() => sideAborts === 4 && !view.frame().includes('/btw fourth'), 2000);
      expect(mainAborted).toBe(false);

      await view.press('\x1b'); // second Esc cancels main turn
      await waitForCondition(() => mainAborted, 2000);
    } finally {
      finishTurn();
    }
  });

  test('Enter dismisses answered or error card on empty draft, new /btw works from HomeStage, and /clear aborts & closes card', async () => {
    let sideAborted = false;
    let shouldFail = false;
    let holdPending = false;
    const {client} = dialogFixture({
      startSession: () => ({id: session.id, selection, messages: []}),
      askSideQuestion(input, options) {
        const opts = normalizeAskOptions(options);
        if (shouldFail) return Promise.reject(new CosmewError('RATE_LIMIT'));
        if (holdPending) {
          return new Promise((_resolve, reject) => {
            opts.signal?.addEventListener(
              'abort',
              () => {
                sideAborted = true;
                reject(new CosmewError('CANCELLED'));
              },
              {once: true},
            );
          });
        }
        return Promise.resolve({text: `Reply:${input.question}`});
      },
    });

    // Render wide enough for HomeStage (120x36) to verify /btw appears directly from HomeStage.
    const view = await renderSessionView(() => <SolidShell />, {client, width: 120, rows: 36});
    try {
      await view.press('/btw from home\r');
      await show(view, 'Reply:from home');

      // Enter dismisses answered card cleanly without submitting a turn.
      await view.press('\r');
      await waitForCondition(() => !view.frame().includes('Reply:from home'), 2000);
      expect(client.activeSession()?.messages ?? []).toHaveLength(0);

      // Error card shows Vietnamese/English error and dismisses on Enter.
      shouldFail = true;
      await view.press('/btw broken\r');
      await show(view, 'Rate limit reached');
      await view.press('\r');
      await waitForCondition(() => !view.frame().includes('Rate limit reached'), 2000);

      // /clear aborts in-flight /btw and closes card.
      shouldFail = false;
      holdPending = true;
      await view.press('/btw pending before clear\r');
      await show(view, '/btw pending before clear');
      await view.press('/clear\r');
      await waitForCondition(() => sideAborted && !view.frame().includes('/btw pending before clear'), 2000);
    } finally {
      // ensure no dangling promises
    }
  });

  test('renders cleanly in Inline (split-footer) mode and respects Vietnamese localization + Vim empty-draft keys', async () => {
    const {client} = dialogFixture({
      startSession: () => ({id: session.id, selection, messages: []}),
      async askSideQuestion(input) {
        return {text: `Trả lời: ${input.question}`};
      },
    });
    client.trustWorkspace();
    client.setToolsEnabled(true);
    for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
    client.updateUserPreferences({uiLanguage: 'vi', displayMode: 'inline'});
    client.setEditorMode('vim');
    const engine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    await engine.initialize();

    const copied: string[] = [];
    const view = await renderSolid(
      () => (
        <SolidApp
          client={client}
          themeEngine={engine}
          displayMode="inline"
          copyText={async text => {
            copied.push(text);
            return true;
          }}
        />
      ),
      {client, themeEngine: engine, width: 80, rows: 24},
    );
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('❯'));
      await view.press('/btw kiểm tra inline\r');
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Trả lời: kiểm tra inline'));
      expect(view.frame()).toContain('Esc / Enter / Space đóng · c sao chép');

      // In Vim mode with empty draft, 'c' copies rather than entering vim change operator.
      await view.press('c');
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Đã sao chép'));
      expect(copied).toEqual(['Trả lời: kiểm tra inline']);

      // In Vim mode with empty draft, Esc dismisses the card cleanly.
      await view.press('\x1b');
      await waitForCondition(() => !view.frame().includes('Trả lời: kiểm tra inline'), 2000);
    } finally {
      await view.unmount();
    }
  });

  test('small 40x15 Inline split-footer keeps long /btw answers bounded inside terminal height and width', async () => {
    const {client} = dialogFixture({
      startSession: () => ({id: session.id, selection, messages: []}),
      async askSideQuestion() {
        return {
          text: Array.from({length: 12}, (_, index) => `Long inline response line ${index + 1}`).join('\n'),
        };
      },
    });
    client.trustWorkspace();
    client.setToolsEnabled(true);
    for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
    client.updateUserPreferences({displayMode: 'inline'});
    const engine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    await engine.initialize();

    const view = await renderSolid(() => <SolidApp client={client} themeEngine={engine} displayMode="inline" />, {
      client,
      themeEngine: engine,
      width: 40,
      rows: 15,
    });
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('❯'));
      await view.press('/btw small\r');
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Long inline response line 1'));
      const lines = view.frame().split('\n');
      expect(lines.length).toBeLessThanOrEqual(15);
      for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
      expect(view.frame()).toContain('❯');
    } finally {
      await view.unmount();
    }
  });

  test('routeCommand fallback works when CommandHost has no startSideQuestion', async () => {
    const {client} = dialogFixture({
      async askSideQuestion(input) {
        return {text: `Fallback:${input.question}`};
      },
    });
    const notices: string[] = [];
    let beforeWorkCalls = 0;
    await routeCommand(
      {
        client,
        busy: () => false,
        open: () => {},
        notice: text => notices.push(text),
        reset: () => {},
        submit: () => false,
        exit: () => {},
        beforeWork: async () => {
          beforeWorkCalls++;
        },
      },
      '/btw fallback check',
    );
    expect(beforeWorkCalls).toBe(1);
    expect(notices).toEqual(['Fallback:fallback check']);
  });
});
