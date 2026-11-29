import {expect, test} from 'bun:test';
import {Writable} from 'node:stream';
import {dialogFixture, selection} from '../../core/features/picker/test-fixture';
import {ThemeEngine} from '../../theme/theme';
import {FrameOutput} from '../output/frame-output';
import {changedCells, FrameScreen, frameRegion, REGIONS} from './frame-diff';
import {openSolid} from './solid-session';

const ANSWER = Array.from({length: 40}, (_, s) =>
  [
    `## Section ${s}`,
    '',
    `This paragraph explains part ${s} of the change with **bold words**, \`inline code\` and a [link](https://example.com). It is long enough to wrap across the terminal width several times so layout work is realistic.`,
    '',
    `- first point about ${s}`,
    `- second point with \`code\``,
    '',
    '```ts',
    `export function step${s}(input: number): number {`,
    `  return input * ${s} + 1; // comment`,
    '}',
    '```',
    '',
  ].join('\n'),
).join('\n');

test('P4 real shell streaming frame output stays within budget', async () => {
  const output = new FrameOutput();
  const original = new FrameScreen(120, 40),
    terminal = new FrameScreen(120, 40);
  type Paint = ReturnType<FrameScreen['write']>;
  const writes: {before: Paint; after: Paint; nativeBytes: number; bytes: number}[] = [];
  let mismatch = false;
  const stdout = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        const raw = Buffer.from(chunk),
          encoded = output.write(raw, 120, 40);
        if (raw.toString().startsWith('\x1b[?2026h')) {
          const before = original.write(raw.toString()),
            after = terminal.write(encoded.toString());
          mismatch ||= original.cells.some((row, y) => row.some((cell, x) => cell !== terminal.cells[y]![x]));
          writes.push({before, after, nativeBytes: raw.length, bytes: encoded.length});
        }
        done();
      },
    }),
    {isTTY: true, columns: 120, rows: 40, getColorDepth: () => 24},
  ) as NodeJS.WriteStream;
  let begin!: () => void, push!: (text: string) => void;
  const ready = new Promise<void>(resolve => {
    begin = resolve;
  });
  const {client} = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'synthetic'}),
    startSession: () => ({id: 'frame-diff', selection, messages: []}),
    async *sendTurn(_id, _text, signal) {
      await ready;
      for (const text of ANSWER.match(/.{1,12}/gs) ?? []) {
        if (signal?.aborted) return;
        yield {type: 'textDelta', text};
        await Bun.sleep(25);
      }
      yield {type: 'textDelta', text: '\n\nP4_TAIL'};
      while (!signal?.aborted) {
        const text = await new Promise<string>(resolve => {
          push = resolve;
          const abort = () => resolve('');
          signal?.addEventListener('abort', abort, {once: true});
          const deliver = push;
          push = text => {
            signal?.removeEventListener('abort', abort);
            deliver(text);
          };
        });
        if (text) yield {type: 'textDelta', text};
      }
    },
  });
  client.trustWorkspace();
  client.createSession();
  const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await theme.initialize();
  const ui = await openSolid(client, {width: 120, rows: 40, themeEngine: theme, stdout, terminalSetup: true});
  const frames: {
    bytes: number;
    nativeBytes: number;
    changed: number[][];
    before: Paint[];
    after: Paint[];
    sameLine: boolean;
  }[] = [];
  let previous = ui.captureSpans(),
    sameLine = false;
  const capture = () => {
    const next = ui.captureSpans();
    const changed = changedCells(previous, next);
    if (writes.length || changed.some(row => row.length))
      frames.push({
        bytes: writes.reduce((s, w) => s + w.bytes, 0),
        nativeBytes: writes.reduce((s, w) => s + w.nativeBytes, 0),
        before: writes.map(w => w.before),
        after: writes.map(w => w.after),
        changed,
        sameLine,
      });
    writes.length = 0;
    previous = next;
  };
  try {
    await ui.submit('Explain the rendering change.');
    writes.length = 0;
    previous = ui.captureSpans();
    ui.renderer.on('frame', capture);
    begin();
    await ui.waitFor('P4_TAIL', 50000);
    expect(ui.frame()).toContain('Section 39');
    sameLine = true;
    for (let i = 1; i <= 30; i++) {
      push('x');
      await ui.waitFor('P4_TAIL' + 'x'.repeat(i));
    }
    ui.renderer.off('frame', capture);
    // The controlled same-line probe must not dilute the profile fixture's budget.
    const workload = frames.filter(f => !f.sameLine);
    const mean = (key: 'bytes' | 'nativeBytes') => workload.reduce((s, f) => s + f[key], 0) / workload.length;
    const breakdown = REGIONS.map(region => ({
      region,
      changedCells: +(
        workload.reduce(
          (sum, f) =>
            sum + f.changed.reduce((cells, row, y) => cells + (frameRegion(y) === region ? row.length : 0), 0),
          0,
        ) / workload.length
      ).toFixed(2),
      nativeBytes: +(
        workload.flatMap(f => f.before).reduce((s, p) => s + p.bytes[region], 0) / workload.length
      ).toFixed(2),
      bytes: +(workload.flatMap(f => f.after).reduce((s, p) => s + p.bytes[region], 0) / workload.length).toFixed(2),
      nativeRows: +(
        workload.reduce(
          (s, f) => s + new Set(f.before.flatMap(p => p.rows).filter(y => frameRegion(y) === region)).size,
          0,
        ) / workload.length
      ).toFixed(2),
      rows: +(
        workload.reduce(
          (s, f) => s + new Set(f.after.flatMap(p => p.rows).filter(y => frameRegion(y) === region)).size,
          0,
        ) / workload.length
      ).toFixed(2),
    }));
    console.log('P4 per-region bytes/painted rows per streaming frame', breakdown);
    const stable = frames.filter(f => f.sameLine);
    const maxStableRows = Math.max(...stable.map(f => f.changed.filter(row => row.length).length));
    console.log(
      `P4 120x40: ${workload.length} Markdown frames; native ${mean('nativeBytes').toFixed(2)} -> ${mean('bytes').toFixed(2)} bytes/frame; same-line ${stable.length} frames, max ${maxStableRows} changed rows; styled VT equivalence ${!mismatch}`,
    );
    if (process.env.P4_FRAME_TRACE === '1')
      frames.forEach((f, at) =>
        console.log(
          JSON.stringify({
            frame: at,
            bytesBefore: f.nativeBytes,
            bytesAfter: f.bytes,
            changed: f.changed.map((cells, row) => ({row, cells})).filter(r => r.cells.length),
            regionsBefore: f.before.map(p => p.bytes),
            regionsAfter: f.after.map(p => p.bytes),
            paintedBefore: f.before.map(p => p.rows),
            paintedAfter: f.after.map(p => p.rows),
            scrolls: f.after.reduce((s, p) => s + p.scrolling, 0),
          }),
        ),
      );
    expect(mismatch, 'every optimized frame must reconstruct the exact styled native terminal screen').toBe(false);
    expect(workload.length).toBeGreaterThan(500);
    expect(mean('bytes')).toBeLessThanOrEqual(400);
    expect(stable.length).toBeGreaterThanOrEqual(30);
    expect(maxStableRows).toBeLessThanOrEqual(2);
    expect(stable.every(f => f.changed.slice(0, 29).every(cells => !cells.length))).toBe(true);
    expect(stable.flatMap(f => f.after).every(p => p.scrolling === 0)).toBe(true);
    expect(frames.flatMap(f => f.after).some(p => p.scrolling > 0)).toBe(true);
  } finally {
    ui.renderer.off('frame', capture);
    begin();
    await ui.close();
  }
}, 60000);
