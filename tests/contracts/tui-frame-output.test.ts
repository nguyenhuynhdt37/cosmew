import {expect, test} from 'bun:test';
import {Writable} from 'node:stream';
import {FrameOutput, frameOutputStream, routeExternalOutput} from '../../apps/tui/src/solid/output/frame-output';
import {TerminalScreen} from '../fixtures/terminal-screen';
import {FrameScreen} from '../../apps/tui/src/solid/testing/frame-diff';

const frame = (lines: string[], foreground = '38;2;100;200;120', background = '48;2;30;40;50') =>
  '\x1b[?2026h\x1b[?25l' +
  lines.map((line, y) => `\x1b[${y + 1};1H\x1b[0;${foreground};${background};1;4m${line.padEnd(80)}\x1b[0m`).join('') +
  '\x1b[?2026l';

test('scroll output is styled-cell equivalent for shifts, residual edits and pinned rows', () => {
  const encoder = new FrameOutput();
  const source = new FrameScreen(80, 24),
    terminal = new FrameScreen(80, 24);
  let lines = Array.from({length: 24}, (_, y) => `row ${y} content`);
  const paint = () => {
    const original = frame(lines),
      optimized = encoder.frame(original, 80, 24);
    source.write(original);
    terminal.write(optimized);
    expect(terminal.cells).toEqual(source.cells);
    return optimized;
  };
  paint();
  for (let i = 0; i < 20; i++) {
    const shift = 1 + (i % 3);
    lines = [
      ...lines.slice(0, 2),
      ...lines.slice(2 + shift, 20),
      ...Array.from({length: shift}, (_, y) => `new ${i}:${y}`),
      ...lines.slice(20),
    ];
    lines[18] += ' edit';
    const optimized = paint();
    expect(optimized).toContain('S\x1b[r');
    expect(Buffer.byteLength(optimized)).toBeLessThan(1100);
  }
});

test('unsupported graphemes, links, images, fragmented/multiple frames and resize pass through safely', () => {
  for (const unsupported of [
    '👩‍💻',
    'e\u0301',
    '界',
    '\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\',
    '\x1b_Gimage\x1b\\',
  ]) {
    const encoder = new FrameOutput();
    const input = frame([unsupported]);
    expect(encoder.write(Buffer.from(input), 80, 24).toString()).toBe(input);
    // Unknown terminal state disables optimization for the remaining lifetime.
    const plain = frame(Array.from({length: 24}, (_, y) => `row ${y}`));
    expect(encoder.frame(plain, 80, 24)).toBe(plain);
  }
  const opaque = Buffer.concat([Buffer.from('\x1b[?2026h'), Buffer.from([255]), Buffer.from('\x1b[?2026l')]);
  expect(new FrameOutput().write(opaque, 80, 24)).toEqual(opaque);
  const encoder = new FrameOutput();
  const input = frame(['fixture']);
  const bytes = Buffer.from(input);
  for (const chunk of [bytes.subarray(0, 20), bytes.subarray(20), Buffer.concat([bytes, bytes])])
    expect(encoder.write(chunk, 80, 24)).toEqual(chunk);
  expect(encoder.frame(frame(Array(24).fill('resized')), 80, 24)).toContain('resized');
  expect(encoder.frame(frame(Array(24).fill('resized')), 80, 25)).toContain('resized');
});

test('stationary frames are forwarded byte-for-byte and become the base of the next shifted frame', () => {
  const encoder = new FrameOutput();
  const native = new FrameScreen(80, 24);
  const emitted = new FrameScreen(80, 24);
  const lines = Array.from({length: 24}, (_, y) => `row ${y}`);
  const initial = frame(lines);
  native.write(initial);
  emitted.write(encoder.frame(initial, 80, 24, 0));
  lines[15] += '!';
  const stationary = Buffer.from(
    '\x1b[?2026h\x1b[?25l\x1b[16;7H\x1b[0;38;2;100;200;120;48;2;30;40;50;1;4m!\x1b[?2026l',
  );
  const unchanged = encoder.write(stationary, 80, 24, 0);
  expect(unchanged).toBe(stationary);
  native.write(stationary.toString());
  emitted.write(unchanged.toString());
  expect(emitted.cells).toEqual(native.cells);
  const shifted = frame([...lines.slice(1), 'last row']);
  const optimized = encoder.frame(shifted, 80, 24, 1);
  expect(optimized).toContain('S\x1b[r');
  native.write(shifted);
  emitted.write(optimized);
  expect(emitted.cells).toEqual(native.cells);
});

test('output stream waits for the borrowed sink and propagates write failure', async () => {
  let complete!: (error?: Error | null) => void;
  const sink = Object.assign(
    new Writable({
      write(_chunk, _encoding, done) {
        complete = done;
      },
    }),
    {columns: 80, rows: 24, isTTY: true},
  ) as NodeJS.WriteStream;
  const stream = frameOutputStream(sink);
  const received: Error[] = [];
  stream.on('error', error => received.push(error));
  let callback = false;
  const result = new Promise<Error | null | undefined>(resolve =>
    stream.write(frame(['hello']), error => {
      callback = true;
      resolve(error);
    }),
  );
  expect(callback).toBe(false);
  const failure = new Error('sink failed');
  complete(failure);
  expect(await result).toBe(failure);
  await Bun.sleep(0);
  expect(received).toContain(failure);
  expect(sink.listenerCount('close')).toBe(0);
});

test('external stdout follows renderer interception and suspend/resume without recursion', async () => {
  const delivered: string[] = [];
  const sink = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        delivered.push(chunk.toString());
        done();
      },
    }),
    {columns: 80, rows: 24, isTTY: true},
  ) as NodeJS.WriteStream;
  const original = sink.write;
  const stream = frameOutputStream(sink);
  const nativeWrite = stream.write;
  const captured: string[] = [];
  stream.write = ((chunk: string) => {
    captured.push(chunk);
    return true;
  }) as typeof stream.write;
  const restore = routeExternalOutput(sink, stream);
  sink.write('external log');
  expect(captured).toEqual(['external log']);
  stream.write = nativeWrite;
  await new Promise<void>(resolve => sink.write('suspended output', () => resolve()));
  expect(delivered).toEqual(['suspended output']);
  restore();
  expect(sink.write).toBe(original);
  stream.destroy();
});

test('repeated cursor hiding is omitted while visible cursor transitions are retained', () => {
  const encoder = new FrameOutput();
  const input = frame(['hello']);
  expect(encoder.frame(input, 80, 24)).toContain('\x1b[?25l');
  expect(encoder.frame(input, 80, 24)).not.toContain('\x1b[?25l');
  expect(encoder.frame(input.replace('\x1b[?2026l', '\x1b[?25h\x1b[?2026l'), 80, 24)).toContain('\x1b[?25h');
  expect(encoder.frame(input, 80, 24)).toContain('\x1b[?25l');
});

test('unknown geometry bypasses without allocating a shadow or changing bytes', () => {
  const encoder = new FrameOutput();
  const input = frame(['geometry']);
  for (const [width, height] of [
    [0, 24],
    [80, NaN],
    [80, -1],
    [100001, 1],
  ])
    expect(encoder.frame(input, width!, height!)).toBe(input);
});

test('host PTY screen oracle applies scroll regions while preserving pinned rows', () => {
  const terminal = new TerminalScreen(8, 5);
  terminal.write(Buffer.from('\x1b[1;1HHEADER\x1b[2;1Hbody0\x1b[3;1Hbody1\x1b[4;1Hbody2\x1b[5;1HFOOTER'));
  terminal.write(Buffer.from('\x1b[2;4r\x1b[2S\x1b[r\x1b[3;1Hnew0\x1b[4;1Hnew1'));
  expect(terminal.text()).toBe('HEADER\nbody2\nnew0\nnew1\nFOOTER');
  terminal.write(Buffer.from('\x1b[S'));
  expect(terminal.text()).toBe('body2\nnew0\nnew1\nFOOTER\n');
});

test('scroll compaction preserves pending wrap before a later passthrough text write', () => {
  const encoder = new FrameOutput();
  const source = new FrameScreen(80, 24),
    terminal = new FrameScreen(80, 24);
  let lines = Array.from({length: 24}, (_, y) => `row ${y}`);
  const paint = () => {
    const input = frame(lines).replace('\x1b[?2026l', '\x1b[20;1H\x1b[0m' + 'x'.repeat(80) + '\x1b[?2026l');
    const encoded = encoder.write(Buffer.from(input), 80, 24).toString();
    source.write(input);
    terminal.write(encoded);
    expect(terminal.cells).toEqual(source.cells);
    return encoded;
  };
  paint();
  lines = [...lines.slice(1, 19), 'new', ...lines.slice(19)];
  expect(paint()).toContain('S\x1b[r');
  const next = '\x1b[?2026hZ\x1b[?2026l';
  source.write(next);
  terminal.write(encoder.write(Buffer.from(next), 80, 24).toString());
  expect(terminal.cells).toEqual(source.cells);
});

test('scrolled frames use one delivery and reuse the encoded byte buffer after warmup', async () => {
  const encoder = new FrameOutput();
  const native = new FrameScreen(80, 24);
  const emitted = new FrameScreen(80, 24);
  let deliveries = 0;
  const sink = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        deliveries++;
        emitted.write(chunk.toString('utf8'));
        done();
      },
    }),
    {columns: 80, rows: 24, isTTY: true},
  ) as NodeJS.WriteStream;
  const stream = frameOutputStream(sink);
  let storage: ArrayBufferLike | undefined;
  const lines = Array.from({length: 24}, (_, row) => `line ${row}`);
  try {
    for (let i = 0; i < 20; i++) {
      if (i) {
        lines.shift();
        lines.push(`new line ${i}`);
        stream.viewportShifted(1);
      }
      const source = Buffer.from(frame(lines));
      native.write(source.toString());
      const encoded = encoder.writeBorrowed(source, 80, 24, i ? 1 : 0);
      if (i) {
        expect(encoded.byteLength).toBeLessThan(source.byteLength / 5);
        storage ??= encoded.buffer;
        expect(encoded.buffer).toBe(storage);
      } else expect(encoded).toBe(source);
      await new Promise<void>((resolve, reject) => stream.write(source, error => (error ? reject(error) : resolve())));
      expect(deliveries).toBe(i + 1);
      expect(emitted.cells).toEqual(native.cells);
    }
  } finally {
    stream.destroy();
    sink.destroy();
  }
});

test('OSC 12 cursor color and DECSCUSR cursor style retain scroll compaction and deduplicate repeats', () => {
  const encoder = new FrameOutput();
  const source = new FrameScreen(80, 24),
    terminal = new FrameScreen(80, 24);
  let lines = Array.from({length: 24}, (_, y) => `ime row ${y}`);
  const paintWithImeCursor = (col: number) => {
    const original = frame(lines).replace(
      '\x1b[?2026l',
      `\x1b[0m\x1b]12;#ffffff\x07\x1b[0 q\x1b[22;${col}H\x1b[?25h\x1b]22;default\x1b\\\x1b[?2026l`,
    );
    const optimized = encoder.frame(original, 80, 24);
    source.write(original);
    terminal.write(optimized);
    expect(terminal.cells).toEqual(source.cells);
    return optimized;
  };
  const first = paintWithImeCursor(4);
  expect(first).toContain('\x1b]12;#ffffff\x07');
  expect(first).toContain('\x1b[0 q');
  lines = [...lines.slice(1), 'ime new line'];
  const second = paintWithImeCursor(5);
  expect(second).toContain('S\x1b[r');
  expect(second).toContain('\x1b[22;5H');
  expect(second).toContain('\x1b[?25h');
  expect(second).not.toContain('\x1b]12;#ffffff\x07');
  expect(second).not.toContain('\x1b[0 q');
  expect(second).not.toContain('\x1b]22;default\x1b\\');
  // An unknown OSC still disables optimization safely.
  expect(encoder.frame(frame(['\x1b]8;;https://example.com\x1b\\x\x1b]8;;\x1b\\']), 80, 24)).toContain('example.com');
});
