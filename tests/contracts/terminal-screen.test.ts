import {expect, test} from 'bun:test';
import {TerminalScreen} from '../fixtures/terminal-screen';

test('PTY screen reconstructs split CSI and UTF-8 updates instead of concatenating repaint history', () => {
  const screen = new TerminalScreen(30, 3);
  const write = (value: string) => screen.write(Buffer.from(value));
  write('\x1b[?1049hBODY_file-06\r\n❯ draft');
  write('\x1b[1A\x1b[12');
  write('G\x1b[K9');
  expect(screen.text()).toBe('BODY_file-09\n❯ draft');
  write('\x1b[E\x1b[8G-one');
  expect(screen.text()).toContain('❯ draft-one');
  const bytes = Buffer.from('é');
  screen.write(bytes.subarray(0, 1));
  screen.write(bytes.subarray(1));
  expect(screen.text()).toContain('draft-oneé');
});

test('PTY screen clears erased rows and bounds scrollback and resize state', () => {
  const screen = new TerminalScreen(20, 2);
  screen.write(Buffer.from('old\r\nnew\r\nlast'));
  expect(screen.text()).toBe('new\nlast');
  screen.write(Buffer.from('\x1b[1G\x1b[2Kfresh'));
  expect(screen.text()).toBe('new\nfresh');
  screen.resize(10, 1);
  screen.write(Buffer.from('resized'));
  expect(screen.text()).toBe('resized');
});

const send = (screen: TerminalScreen, value: string, time?: number) => screen.write(Buffer.from(value), time);

test('preserves Vietnamese combining marks and joins emoji across wide-cell continuations', () => {
  const screen = new TerminalScreen(30, 4);
  const vietnamese = 'Tie\u0302\u0301ng Vie\u0323\u0302t';
  send(screen, vietnamese + '\r\n');
  send(screen, '👩\u200d');
  send(screen, '💻!');
  expect(screen.text()).toBe(vietnamese + '\n👩‍💻!');
  expect(screen.cursorCol()).toBe(4);
  send(screen, '\rX' + '\u0301'.repeat(100));
  expect(screen.text().match(/\u0301/g)).toHaveLength(16);
  send(screen, '\r\n' + 'a\u200db');
  expect(screen.cursorCol()).toBe(3);
});

test('mode 47 keeps its alternate viewport while mode 1049 starts with an empty one', () => {
  const screen = new TerminalScreen(20, 5);
  send(screen, 'Main\x1b[?47hAlt\x1b[?47l\x1b[?47h');
  expect(screen.text()).toBe('Alt');
  send(screen, '\x1b[?47l\x1b[?1049h');
  expect(screen.text()).toBe('');
  send(screen, '\x1b[?1049l');
  expect(screen.text()).toBe('Main');
});

test.each([47, 1047, 1049])('alternate buffer %i restores main cells, position, and scroll region', mode => {
  const screen = new TerminalScreen(20, 5);
  send(screen, 'header\r\none\r\ntwo\r\nthree\r\nfooter\x1b[2;4r\x1b[3;4H');
  send(screen, `\x1b[?${mode}hALT\x1b[?${mode}h!\x1b[?${mode}l`);
  expect(screen.text()).toBe('header\none\ntwo\nthree\nfooter');
  expect([screen.cursorRow(), screen.cursorCol()]).toEqual([3, 4]);
  send(screen, '\x1b[T');
  expect(screen.text()).toBe('header\n\none\ntwo\nfooter');
});

test('edits lines and cells within VT boundaries', () => {
  const screen = new TerminalScreen(12, 5);
  send(screen, 'header\r\none\r\nabcdef\r\nthree\r\nfooter\x1b[2;4r\x1b[3;3H');
  send(screen, '\x1b[2P\x1b[@X');
  expect(screen.text()).toBe('header\none\nabXef\nthree\nfooter');
  send(screen, '\x1b[L');
  expect(screen.text()).toBe('header\none\n\nabXef\nfooter');
  send(screen, '\x1b[M\x1b[1K');
  expect(screen.text()).toBe('header\none\n    f\n\nfooter');
  send(screen, '\x1b[1J');
  expect(screen.text()).toBe('\n\n    f\n\nfooter');
  send(screen, '\x1b[3J\x1b[s\x1b[5;5H\x1b[u\x1b[?25l');
  expect(screen.text()).toContain('footer');
  expect([screen.cursorRow(), screen.cursorCol(), screen.cursorVisible()]).toEqual([3, 4, false]);
  send(screen, '\x1b7\x1b[H\x1b8\x1b[?25h\x1b[0J');
  expect(screen.text()).toBe('\n\n');
  expect([screen.cursorRow(), screen.cursorCol(), screen.cursorVisible()]).toEqual([3, 4, true]);
});

test('extracts trimmed, unique focus spans and consumes extended color components atomically', () => {
  const screen = new TerminalScreen(60, 5);
  send(screen, '\x1b[7m  First choice \x1b[m plain \x1b[48;5;7mIndexed\x1b[49m plain');
  send(screen, '\r\n\x1b[48;2;0;1;4mTrue color\x1b[0m \x1b[38;2;7;48;5mForeground only\x1b[m');
  send(screen, '\r\n\x1b[7mFirst choice\x1b[27m');
  expect(screen.highlightedLines()).toEqual(['First choice', 'Indexed', 'True color']);
});

test('counts rolling redraw bursts across writes and tracks quiet cursor/style changes', () => {
  const screen = new TerminalScreen(20, 4);
  send(screen, '\x1b[?1049h', 1000);
  send(screen, '\x1b[2J\x1b[H\x1b[J\x1b[H', 1060);
  send(screen, '\x1b[J\x1b[H\x1b[2J\x1b[2JREADY', 1099);
  expect(screen.renderHealth(1200)).toMatchObject({redrawBursts: 1, flickerDetected: true, quietMs: 101});
  expect(screen.diffLines(['START'])).toEqual([{row: 1, before: 'START', after: 'READY'}]);
  send(screen, '\x1b]0;title\x07', 1210);
  expect(screen.renderHealth(1220).quietMs).toBe(121);
  send(screen, '\x1b[2G', 1220);
  expect(screen.renderHealth(1240).quietMs).toBe(20);
  send(screen, '\x1b[H\x1b[2J'.repeat(6) + 'READY', 1300);
  expect(screen.renderHealth(1300)).toMatchObject({redrawBursts: 2, quietMs: 0});
  send(screen, '\x1b[2J', 1380);
  send(screen, '\x1b[2J', 1440);
  send(screen, '\x1b[2J'.repeat(6), 1500);
  expect(screen.renderHealth(1500).redrawBursts).toBe(3);
});

test('captures a color-only picker selection identified by a styled pointer', () => {
  const screen = new TerminalScreen(40, 4);
  send(screen, '  ❯ Plain marker\r\n  \x1b[36m❯ OpenAI\x1b[m\r\n  \x1b[36mColored text without a pointer\x1b[m');
  expect(screen.highlightedLines()).toEqual(['❯ OpenAI']);
});
