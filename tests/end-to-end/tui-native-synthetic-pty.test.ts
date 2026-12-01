import {expect, test} from 'bun:test';
import {resolve} from 'node:path';
import {settle, trackFrames, waitForCondition, waitForFrame} from '../../apps/tui/src/solid/testing/wait';

import {TerminalScreen} from '../fixtures/terminal-screen';

const stripAnsi = (raw: string) => raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

test.skipIf(process.platform === 'win32')(
  'synthetic native PTY: replay, consent, permission, tasks, resize and confirmed exit in the alternate screen',
  async () => {
    let output = '';
    let inputReady = false;
    const decoder = new TextDecoder();
    const frames: string[] = [];
    const screen = new TerminalScreen(80, 24);
    const outputView = trackFrames({lastFrame: () => screen.text(), frames});
    const terminal = new Bun.Terminal({
      cols: 80,
      rows: 24,
      data(_terminal, bytes) {
        const chunk = decoder.decode(bytes, {stream: true});
        frames.push(chunk);
        output += chunk;
        screen.write(bytes);
      },
    });
    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, '../../apps/tui/src/solid/testing/native-fixture.ts')],
      {
        terminal,
        env: {...process.env, NO_COLOR: '1', TERM: 'xterm-256color'},
        ipc(message) {
          if (message === 'NATIVE_INPUT_READY') inputReady = true;
        },
      },
    );
    const plain = () => stripAnsi(output);
    const wait = async (text: string) => {
      const frame = await waitForFrame(outputView, value => value.includes(text), 4000).catch(error => {
        throw new Error(`waiting for ${text}; child exit=${child.exitCode}; output tail=${output.slice(-1500)}`, {
          cause: error,
        });
      });
      expect(frame, `waiting for ${text}; child exit=${child.exitCode}; output tail=${output.slice(-1500)}`).toContain(
        text,
      );
    };
    const send = async (keys: string) => {
      terminal.write(keys);
      await settle(0, 2000, {quietMs: 45});
    };
    try {
      await wait('Accessing workspace:');
      expect(await waitForCondition(() => (inputReady ? true : undefined), 4000)).toBe(true);
      await settle(0, 2000, {quietMs: 45}); // Wait for raw input effects after the first paint.
      await send('\x1b[A');
      await send('\r');
      await wait('manual mode on');
      await wait('Read 1 file'); // replayed history merges tool calls into one summary line
      expect(output).toMatch(/\x1b\][02];🐱 Cosmew · fixture · Native fixture(?:\x07|\x1b\\)/);
      expect(output).not.toContain('\x1b]0;Injected');
      await send('/rename PTY title');
      await send('\r');
      await wait('Session renamed to PTY title');
      expect(output).toMatch(/\x1b\][02];🐱 Cosmew · fixture · PTY title(?:\x07|\x1b\\)/);
      const typingStart = output.length;
      await send('native paint probe');
      await wait('native paint probe');
      expect(stripAnsi(output.slice(typingStart))).not.toContain('Read 1 file');
      await send('\x15'); // clear the probe before sending a real draft
      await send('/compact');
      await send('\r');
      await wait('Running… · Esc to cancel');
      await wait('Context compacted');
      expect(output).toContain('\x1b[?1000h');
      expect(output).toContain('\x1b[?1006h');
      const selectionStart = output.length;
      await send('\x11');
      await wait('Text selection enabled');
      const selectionOutput = output.slice(selectionStart);
      expect(selectionOutput).toContain('\x1b[?1006l');
      expect(selectionOutput).toContain('\x1b[?1000l');
      expect(selectionOutput).not.toContain('\x1b[?1049l');
      await send('\x11');
      await wait('Mouse scrolling resumed.');
      expect(output.slice(selectionStart)).toContain('\x1b[?1000h');
      expect(output.slice(selectionStart)).toContain('\x1b[?1006h');
      await send('\x1b[<64;20;10M'.repeat(10));
      await wait('Jump to bottom');
      await send('\x1b[<65;20;10M'.repeat(10));
      await send('\x0f');
      await wait('Showing detailed transcript');
      const scrollbackStart = output.length;
      await send('[');
      await wait('Conversation written to the terminal scrollback.');
      const dump = output.slice(scrollbackStart);
      const native = dump.indexOf('> SYNTHETIC_HISTORY_ONCE');
      expect(native, dump).toBeGreaterThanOrEqual(0);
      expect(dump.indexOf('\x1b[?1049l')).toBeLessThan(native);
      expect(dump.lastIndexOf('\x1b[?1049h')).toBeGreaterThan(native);
      expect(dump).toContain('\x1b[?1000l');
      expect(dump).toContain('\x1b[?1006l');
      expect(dump.indexOf('\x1b[?1000l')).toBeLessThan(native);
      expect(dump.indexOf('\x1b[?1006l')).toBeLessThan(native);
      expect(dump.lastIndexOf('\x1b[?1000h')).toBeGreaterThan(native);
      expect(dump.lastIndexOf('\x1b[?1006h')).toBeGreaterThan(native);
      await send('q');
      await send('inspect');
      await send('\r');
      await wait('3. No');
      expect(output).toMatch(/\x1b\][02];🐱 Cosmew · Approval needed · fixture · PTY title(?:\x07|\x1b\\)/);
      const awaitingApprovalEnd = output.length;
      await send('2');
      await wait('NATIVE_STREAM_READY');
      expect(output.slice(awaitingApprovalEnd)).toMatch(/\x1b\][02];🐱 Cosmew · fixture · PTY title(?:\x07|\x1b\\)/);
      await wait('NATIVE_LIVE_TODO');
      await send('\x14');
      screen.resize(36, 24);
      terminal.resize(36, 24);
      // Bun's PTY resize changes the size but does not notify this child on macOS.
      child.kill('SIGWINCH');
      await send('narrow draft');
      await wait('narrow draft');
      expect(screen.text()).not.toContain('NATIVE_LIVE_TODO');
      await send('\x14');
      await wait('NATIVE_LIVE_TODO');
      await send('\x1b'); // cancel the synthetic stream
      await send('\x03'); // text in the prompt: Ctrl+C clears it
      await wait('ctrl+y to paste deleted text');
      await send('\x03');
      await wait('Ctrl+C again to exit');
      expect(child.exitCode).toBeNull();
      await send('\x03');
      expect(await child.exited).toBe(0);
      expect(plain()).toContain('Resume this session with: cosmew --resume synthetic-resume');
      // Fullscreen repaints the viewport, so history is not written once; the alternate screen frames the run.
      expect(output).toContain('\x1b[?1049h');
      expect(output.lastIndexOf('\x1b[?1049l')).toBeGreaterThan(output.indexOf('\x1b[?1049h'));
      expect(output.lastIndexOf('\x1b[?1049l')).toBeLessThan(output.indexOf('Resume this session with'));
      expect(output.lastIndexOf('\x1b[?1000l')).toBeGreaterThan(output.lastIndexOf('\x1b[?1000h'));
      expect(output.lastIndexOf('\x1b[?1006l')).toBeGreaterThan(output.lastIndexOf('\x1b[?1006h'));
      expect(output.lastIndexOf('\x1b[?1000l')).toBeLessThan(output.indexOf('Resume this session with'));
      expect(output.lastIndexOf('\x1b[?1006l')).toBeLessThan(output.indexOf('Resume this session with'));
    } finally {
      child.kill('SIGKILL');
      await child.exited;
      terminal.close();
    }
  },
  15000,
);
