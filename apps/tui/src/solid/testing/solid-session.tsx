/** @jsxImportSource @opentui/solid */
import type {FutrynClient} from '@cosmew/sdk';
import type {InkSession, InkSessionOptions} from '../../ink/testing/ink-session';
import {messagesToTranscript} from '../../ink/features/transcript/logic';
import {waitForCondition, settle} from './wait';
import {SolidShell} from '../shell';
import {renderSolid, type SolidRender} from './render-solid';
import {ThemeEngine} from '../../theme/theme';

export const ESC = '\x1b';
export const ENTER = '\r';
export const UP = '\x1b[A';
export const DOWN = '\x1b[B';
export const SHIFT_TAB = '\x1b[Z';
export type SolidSessionOptions = InkSessionOptions;
export type SolidSession = InkSession & {
  resize(width: number, rows?: number): Promise<void>;
  renderer: SolidRender['renderer'];
  captureSpans: SolidRender['captureSpans'];
};

const KEYS: Record<string, string> = {
  Escape: '\x1b',
  Enter: '\r',
  Tab: '\t',
  'Shift+Tab': '\x1b[Z',
  Up: '\x1b[A',
  Down: '\x1b[B',
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  Right: '\x1b[C',
  Left: '\x1b[D',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
  Backspace: '\x7f',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
};

/** Full Solid shell over the real SDK and native cell-buffer renderer. */
export async function openSolid(client: FutrynClient, options: SolidSessionOptions = {}): Promise<SolidSession> {
  for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
  let closed = false;
  let shutdown = async () => {};
  let open = 0;
  let started = 0;
  const originalSend = client.sendMessage;
  const send = originalSend.bind(client);
  const trackedSend: typeof client.sendMessage = (...args) => {
    const source = send(...args);
    return (async function* () {
      started++;
      open++;
      try {
        yield* source;
      } finally {
        open--;
      }
    })();
  };
  client.sendMessage = trackedSend;
  const captured: string[] = [];
  const themeEngine = options.themeEngine ?? new ThemeEngine({client, env: {NO_COLOR: '1'}});
  if (!options.themeEngine) await themeEngine.initialize();
  const view = await renderSolid(
    () => (
      <SolidShell
        client={client}
        initialCommand={options.initialCommand}
        registerShutdown={fn => {
          shutdown = fn;
        }}
        onExit={() => {
          void session.close();
        }}
      />
    ),
    {
      client,
      themeEngine,
      width: options.width ?? 110,
      rows: options.rows,
    },
  ).catch(error => {
    if (client.sendMessage === trackedSend) client.sendMessage = originalSend;
    throw error;
  });
  const frame = () => view.frame();
  const capture = () => {
    const current = frame();
    if (captured.at(-1) !== current) captured.push(current);
    return current;
  };
  const stopCapture = view.onFrame(capture);
  const press = async (keys: string) => {
    await view.press(keys);
    await settle();
    capture();
  };
  const session: SolidSession = {
    client,
    renderer: view.renderer,
    captureSpans: view.captureSpans,
    frame,
    frames: () => {
      capture();
      return captured.join('\n');
    },
    discardCapturedFrames: () => {
      captured.splice(0);
      capture();
    },
    press,
    type: press,
    async pressToFrame(keys, predicate) {
      const start = performance.now();
      await press(keys);
      const deadline = performance.now() + 30000;
      while (!predicate(frame())) {
        if (performance.now() >= deadline) throw new Error(`Timed out waiting for Solid frame:\n${frame()}`);
        await settle();
        await Bun.sleep(5);
      }
      capture();
      return performance.now() - start;
    },
    async submit(text) {
      await press(text);
      await press('\r');
    },
    async waitFor(text, ms = 8000) {
      const match = (s: string) => (typeof text === 'string' ? s.includes(text) : ((text.lastIndex = 0), text.test(s)));
      const deadline = performance.now() + ms;
      do {
        await view.flush();
        const now = capture();
        if (match(now)) return now;
        const all = captured.join('\n');
        if (match(all)) return all;
        await Bun.sleep(5);
      } while (performance.now() < deadline);
      throw new Error(`Timed out waiting for ${String(text)}; last frame:\n${frame()}`);
    },
    async nextPermission(ms = 4000) {
      const pending = await waitForCondition(() => client.listPendingPermissions()[0], ms);
      if (!pending) throw new Error(`No permission request arrived; last frame:\n${frame()}`);
      await session.waitFor(
        pending.capability === 'settings.trust' ? 'No, skip this settings file' : 'Esc to cancel · Tab to amend',
        3000,
      );
      await settle();
      return pending;
    },
    async idle(ms = 15000) {
      const done = await waitForCondition(() => (open === 0 ? true : undefined), ms);
      if (!done) throw new Error(`A turn is still running; last frame:\n${frame()}`);
      await settle();
      capture();
    },
    getTranscript: () => messagesToTranscript(client.activeSession()?.messages ?? []),
    async handleKey(name) {
      const ctrl = /^Ctrl\+([A-Za-z])$/.exec(name);
      await press(KEYS[name] ?? (ctrl ? String.fromCharCode(ctrl[1]!.toUpperCase().charCodeAt(0) - 64) : name));
    },
    async submitPrompt(text) {
      const previous = started;
      await session.submit(text);
      await waitForCondition(() => (started !== previous || open > 0 ? true : undefined), 300);
      const ready = await waitForCondition(
        () =>
          open === 0 || client.listPendingPermissions().length || client.listPendingQuestions().length
            ? true
            : undefined,
        15000,
      );
      if (!ready) throw new Error(`A turn is still running; last frame:\n${frame()}`);
      await settle();
    },
    async executeSlashCommand(text) {
      await session.submit(text);
      await settle();
    },
    computeFrameSnapshot: () => ({plainText: frame()}),
    advanceStartupGate() {},
    shutdown: () => session.close(),
    async resize(width, rows) {
      await view.resize(width, rows);
      capture();
    },
    async close() {
      if (closed) return;
      closed = true;
      stopCapture();
      try {
        await shutdown();
      } finally {
        await view.unmount();
        if (client.sendMessage === trackedSend) client.sendMessage = originalSend;
      }
    },
  };
  capture();
  try {
    if (options.consent !== false) {
      if (!client.workspaceTrusted()) {
        await session.waitFor('Accessing workspace:');
        await session.press(UP);
        await session.press(ENTER);
      }
      if (!(await waitForCondition(() => (client.userInputReady() ? true : undefined), 10000)))
        throw new Error(`Startup gate did not open the composer:\n${frame()}`);
      await settle();
    }
  } catch (error) {
    await session.close();
    throw error;
  }
  return session;
}
