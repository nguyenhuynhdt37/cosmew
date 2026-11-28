/** @jsxImportSource @opentui/solid */
import type {FutrynClient} from '@cosmew/sdk';
import type {InkSession, InkSessionOptions} from '../../ink/testing/ink-session';
import {messagesToTranscript} from '../../ink/features/transcript/logic';
import {waitForCondition} from '../../testing/wait';
import {SolidShell} from '../shell';
import {renderSolid} from './render-solid';
import {ThemeEngine} from '../../theme/theme';

export const ESC = '\x1b';
export const ENTER = '\r';
export const UP = '\x1b[A';
export const DOWN = '\x1b[B';
export const SHIFT_TAB = '\x1b[Z';
export type SolidSessionOptions = InkSessionOptions;
export type SolidSession = InkSession & {resize(width: number, rows?: number): Promise<void>};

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

/** Real SDK client with the transitional shell. Turns/startup gates are ported in later phases. */
export async function openSolid(client: FutrynClient, options: SolidSessionOptions = {}): Promise<SolidSession> {
  let closed = false;
  const captured: string[] = [];
  const themeEngine = options.themeEngine ?? new ThemeEngine({client, env: {NO_COLOR: '1'}});
  if (!options.themeEngine) await themeEngine.initialize();
  const view = await renderSolid(
    () => (
      <SolidShell
        initialCommand={options.initialCommand}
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
  );
  const frame = () => view.frame();
  const capture = () => {
    const current = frame();
    if (captured.at(-1) !== current) captured.push(current);
    return current;
  };
  const press = async (keys: string) => {
    await view.press(keys);
    capture();
  };
  const session: SolidSession = {
    client,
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
      await view.waitForFrame(predicate);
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
        await Bun.sleep(5);
      } while (performance.now() < deadline);
      throw new Error(`Timed out waiting for ${String(text)}; last frame:\n${frame()}`);
    },
    async nextPermission(ms = 4000) {
      const pending = await waitForCondition(() => client.listPendingPermissions()[0], ms);
      if (!pending) throw new Error(`No permission request arrived; last frame:\n${frame()}`);
      return pending;
    },
    async idle() {
      await view.flush();
      capture();
    },
    getTranscript: () => messagesToTranscript(client.activeSession()?.messages ?? []),
    async handleKey(name) {
      const ctrl = /^Ctrl\+([A-Za-z])$/.exec(name);
      await press(KEYS[name] ?? (ctrl ? String.fromCharCode(ctrl[1]!.toUpperCase().charCodeAt(0) - 64) : name));
    },
    async submitPrompt(text) {
      await session.submit(text);
      await session.idle();
    },
    async executeSlashCommand(text) {
      await session.submit(text);
      await session.idle();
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
      await view.unmount();
    },
  };
  capture();
  return session;
}
