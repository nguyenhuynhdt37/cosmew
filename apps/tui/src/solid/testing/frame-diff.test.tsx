import {expect, test} from 'bun:test';
import {Writable} from 'node:stream';
import {resolveRenderLib, type Renderable} from '@opentui/core';
import {calls, publications, publishProbeInstalled, recordPublications} from './publish-probe';
import {dialogFixture, selection} from '../../core/features/picker/test-fixture';
import {ThemeEngine} from '../../theme/theme';
import {FrameOutput, observeViewportShifts} from '../output/frame-output';
import {changedCells, FrameScreen, frameRegion, REGIONS} from './frame-diff';
import {openSolid} from './solid-session';

const ANSI_SYNC = '\x1b[?2026h';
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
  let shifted = 0;
  let adapterMs = 0;
  let shiftSignals = 0;
  let measuring = false;
  let emittedWrites = 0;
  let rewrittenWrites = 0;
  const outputBuffers = new Set<ArrayBufferLike>();
  const rawReplay: {bytes: string; shift: number}[] = [];
  const stdout = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        const raw = Buffer.from(chunk);
        const start = performance.now();
        const encoded = output.writeBorrowed?.(raw, 120, 40, shifted) ?? output.write(raw, 120, 40, shifted);
        adapterMs += performance.now() - start;
        const rawText = raw.toString();
        if (process.env.COSMEW_CAPTURE_FRAME_INPUT) rawReplay.push({bytes: raw.toString('base64'), shift: shifted});
        shifted = 0;
        if (rawText.startsWith(ANSI_SYNC)) {
          if (measuring) {
            emittedWrites++;
            if (encoded !== raw) {
              rewrittenWrites++;
              outputBuffers.add(encoded.buffer);
            }
          }
          const before = original.write(rawText),
            after = terminal.write(Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength).toString());
          mismatch ||= original.cells.some((row, y) => row.some((cell, x) => cell !== terminal.cells[y]![x]));
          writes.push({before, after, nativeBytes: raw.length, bytes: encoded.length});
        }
        done();
      },
    }),
    {isTTY: true, columns: 120, rows: 40, getColorDepth: () => 24},
  ) as NodeJS.WriteStream;
  let begin!: () => void, push!: (text: string) => void;
  const headings = [...ANSWER.matchAll(/^## (Section \d+)\n/gm)].map(match => ({
    title: match[1]!,
    end: match.index + match[0].length,
  }));
  const pendingHeadings = new Map<string, number>();
  const headingLatencies: number[] = [];
  const deltas = ANSWER.match(/.{1,12}/gs) ?? [];
  const ready = new Promise<void>(resolve => {
    begin = resolve;
  });
  const {client} = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'synthetic'}),
    startSession: () => ({id: 'frame-diff', selection, messages: []}),
    async *sendTurn(_id, _text, signal) {
      await ready;
      let received = 0,
        nextHeading = 0;
      for (const text of deltas) {
        if (signal?.aborted) return;
        received += text.length;
        while (headings[nextHeading] && received >= headings[nextHeading]!.end)
          pendingHeadings.set(headings[nextHeading++]!.title, performance.now());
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
  recordPublications(true);
  const ui = await openSolid(client, {width: 120, rows: 40, themeEngine: theme, stdout, terminalSetup: true});
  const stopShifts = observeViewportShifts(ui.renderer, rows => {
    shifted += rows;
    shiftSignals++;
  });
  const lib = resolveRenderLib();
  const originalStep = lib.sceneFrameStep;
  let nativeSteps = 0,
    mountedPeak = 0,
    yogaPeak = 0,
    stepNodes = 0;
  const measure = (node: Renderable): [number, number] => {
    let mounted = 1,
      yoga = Number(!!node._sceneHandle);
    for (const child of node.getChildren()) {
      const [nodes, layouts] = measure(child);
      mounted += nodes;
      yoga += layouts;
    }
    return [mounted, yoga];
  };
  lib.sceneFrameStep = function (...args) {
    if (measuring) {
      nativeSteps++;
      const [mounted, yoga] = measure(ui.renderer.root);
      mountedPeak = Math.max(mountedPeak, mounted);
      yogaPeak = Math.max(yogaPeak, yoga);
      stepNodes += yoga;
    }
    return originalStep.apply(this, args);
  };
  const tailPainted = Promise.withResolvers<void>();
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
    for (const line of next.lines) {
      const text = line.spans
        .map(span => span.text)
        .join('')
        .trim()
        .replace(/^⏺ /, '');
      if (text === 'P4_TAIL') tailPainted.resolve();
      const since = pendingHeadings.get(text);
      if (since !== undefined) {
        headingLatencies.push(performance.now() - since);
        pendingHeadings.delete(text);
      }
    }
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
    recordPublications(false);
    if (publishProbeInstalled()) {
      for (const hook of ['configure', 'context', 'label', 'register', 'dispatch'])
        expect(calls.get(hook)).toBeGreaterThan(0);
    }
    calls.clear();
    publications.length = 0;
    writes.length = 0;
    previous = ui.captureSpans();
    ui.renderer.on('frame', capture);
    const started = performance.now();
    adapterMs = shiftSignals = 0;
    measuring = true;
    recordPublications(true);
    begin();
    const timeout = setTimeout(
      () => tailPainted.reject(new Error('Markdown replay did not paint its final line')),
      50000,
    );
    try {
      await tailPainted.promise;
    } finally {
      clearTimeout(timeout);
    }
    await ui.flush();
    const elapsed = performance.now() - started;
    measuring = false;
    recordPublications(false);
    const capturePath = process.env.COSMEW_CAPTURE_FRAME_INPUT;
    if (capturePath) await Bun.write(capturePath, JSON.stringify(rawReplay));
    console.info('P8 replay native', {
      deltas: deltas.length,
      nativeSteps,
      mountedPeak,
      yogaPeak,
      stepNodes,
      emittedWrites,
      rewrittenWrites,
      outputBuffers: outputBuffers.size,
      headings: headingLatencies.length,
      maxHeadingMs: Math.max(...headingLatencies).toFixed(1),
    });
    const baseline = process.env.COSMEW_P8_BASELINE === '1';
    if (!baseline) {
      expect(mountedPeak).toBeLessThanOrEqual(70);
      expect(yogaPeak).toBeLessThanOrEqual(70);
      expect(outputBuffers.size).toBeLessThanOrEqual(2);
    }
    expect(deltas).toHaveLength(1246);
    expect(headingLatencies).toHaveLength(40);
    if (publishProbeInstalled()) {
      const total = (sample: (typeof publications)[number]): number =>
        [...sample.computations.values()].reduce((sum, count) => sum + count, 0) +
        sample.nested.reduce((sum, nested) => sum + total(nested), 0);
      const counts = publications.filter(sample => sample.kind === 'delta').map(total);
      const sites = new Map<string, number>();
      for (const sample of publications) {
        for (const [site, count] of sample.computations) {
          const key = sample.kind + ' | ' + site;
          sites.set(key, (sites.get(key) ?? 0) + count);
        }
      }
      if (process.env.COSMEW_TRACE_PUBLISH_SITES === '1') {
        console.info('P8 Solid publish sites', Object.fromEntries([...sites].sort()));
        for (const [at, sample] of publications.entries()) {
          if (sample.computations.size)
            console.info('P8 publish', at, sample.kind, Object.fromEntries(sample.computations));
        }
      }
      const keymapMounts = publications.reduce(
        (sum, sample) => sum + (sample.components.get('KeymapProvider') ?? 0),
        0,
      );
      console.info('P8 Solid publish summary', {
        deltas: counts.length,
        first: counts[0],
        max: Math.max(...counts),
        mean: counts.reduce((a, b) => a + b, 0) / counts.length,
        overTwo: counts.filter(count => count > 2).length,
        keymapMounts,
        keymapCalls: Object.fromEntries(calls),
      });
      expect(counts.length).toBeGreaterThan(250);
      expect(keymapMounts).toBe(0);
      expect(calls.size).toBe(0);
      if (!baseline) expect(Math.max(...counts)).toBeLessThanOrEqual(2);
    }
    const replayAdapterMs = adapterMs;
    const replayShiftSignals = shiftSignals;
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
    const totalBytes = workload.reduce((sum, frame) => sum + frame.bytes, 0);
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
      `120x40: ${workload.length} Markdown frames (${((workload.length * 1000) / elapsed).toFixed(2)}/s); native ${mean('nativeBytes').toFixed(2)} -> ${mean('bytes').toFixed(2)} bytes/frame; ${totalBytes} bytes/replay; adapter ${(replayAdapterMs / workload.length).toFixed(3)} ms/frame; ${replayShiftSignals} viewport shifts; same-line ${stable.length} frames, max ${maxStableRows} changed rows; styled VT equivalence ${!mismatch}`,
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
    // The replay totals 186-190 kB across runs because coalescing depends on runner timing; keep ~5% headroom.
    expect(totalBytes).toBeLessThanOrEqual(200_000);
    expect((workload.length * 1_000) / elapsed).toBeLessThanOrEqual(15);
    expect(replayShiftSignals).toBeGreaterThan(0);
    expect(replayShiftSignals).toBeLessThan(workload.length);
    expect(mean('bytes') / mean('nativeBytes')).toBeLessThanOrEqual(0.15);
    expect(stable.length).toBeGreaterThanOrEqual(30);
    expect(maxStableRows).toBeLessThanOrEqual(2);
    expect(stable.every(f => f.changed.slice(0, 29).every(cells => !cells.length))).toBe(true);
    expect(stable.flatMap(f => f.after).every(p => p.scrolling === 0)).toBe(true);
    expect(frames.flatMap(f => f.after).some(p => p.scrolling > 0)).toBe(true);
  } finally {
    lib.sceneFrameStep = originalStep;
    recordPublications(false);
    stopShifts();
    ui.renderer.off('frame', capture);
    begin();
    await ui.close();
  }
}, 60000);

test('P5 same-line growth paints at most ten frames per second and keys echo on the next frame', async () => {
  const ready = Promise.withResolvers<void>();
  let push!: (text: string) => void;
  const {client} = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'synthetic'}),
    startSession: () => ({id: 'pacing', selection, messages: []}),
    async *sendTurn(_id, _text, signal) {
      yield {type: 'textDelta', text: 'P5_TAIL'};
      while (!signal?.aborted) {
        const text = await new Promise<string>(resolve => {
          const abort = () => resolve('');
          signal?.addEventListener('abort', abort, {once: true});
          push = text => {
            signal?.removeEventListener('abort', abort);
            resolve(text);
          };
          ready.resolve();
        });
        if (text) yield {type: 'textDelta', text};
      }
    },
  });
  client.trustWorkspace();
  client.createSession();
  const ui = await openSolid(client, {width: 120, rows: 40});
  const drain = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };
  try {
    await ui.submit('Pace this response.');
    await ready.promise;
    await ui.waitFor('P5_TAIL');
    const tailRow = ui.captureSpans().lines.findIndex(line =>
      line.spans
        .map(span => span.text)
        .join('')
        .includes('P5_TAIL'),
    );
    expect(tailRow).toBeGreaterThanOrEqual(0);
    let previous = ui.captureSpans();
    let frames = 0;
    let textFrames = 0;
    let deltas = 0;
    const deadline = performance.now() + 1000;
    const countFrame = () => {
      if (performance.now() > deadline) return;
      const next = ui.captureSpans();
      const changed = changedCells(previous, next);
      if (changed.some(row => row.length)) frames++;
      if (changed[tailRow]!.length) textFrames++;
      previous = next;
    };
    ui.renderer.on('frame', countFrame);
    try {
      while (performance.now() < deadline) {
        push('x');
        deltas++;
        await Bun.sleep(25);
        await ui.flush();
      }
    } finally {
      ui.renderer.off('frame', countFrame);
    }
    push('pending');
    await drain();
    expect(ui.frame()).not.toContain('pending');
    const paints: string[] = [];
    const capture = () =>
      paints.push(
        ui
          .captureSpans()
          .lines.map(line => line.spans.map(span => span.text).join(''))
          .join('\n'),
      );
    ui.renderer.on('frame', capture);
    try {
      await ui.press('Q');
    } finally {
      ui.renderer.off('frame', capture);
    }
    console.info(
      `P5 native frame diff: ${frames} changed frames (text in ${textFrames}) in 1 s; key echo frame ${paints.findIndex(frame => frame.includes('❯ Q')) + 1}`,
    );
    expect(frames).toBeLessThanOrEqual(10);
    expect(textFrames).toBeGreaterThan(0);
    expect(paints[0]).toContain('❯ Q');
    expect(paints[0]).toContain('P5_TAIL' + 'x'.repeat(deltas) + 'pending');

    push('\nNEXT_VISUAL_LINE');
    await ui.waitFor('NEXT_VISUAL_LINE');
    expect(ui.frame()).toContain('NEXT_VISUAL_LINE');
    push(' before resize');
    await drain();
    await ui.resize(116, 40);
    expect(ui.frame()).toContain('NEXT_VISUAL_LINE before resize');
    push(' before scroll');
    await drain();
    await ui.press('\x1b[5~');
    expect(ui.frame()).toContain('NEXT_VISUAL_LINE before resize before scroll');
  } finally {
    await ui.close();
  }
});

test('P6 native loop follows emitted frames through ten seconds of streaming and quiet activity', async () => {
  const start = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const streamed = Promise.withResolvers<void>();
  let emitted = 0;
  const stdout = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        if (Buffer.from(chunk).includes('\x1b[?2026h')) emitted++;
        done();
      },
    }),
    {isTTY: true, columns: 120, rows: 40, getColorDepth: () => 24},
  ) as NodeJS.WriteStream;
  const {client} = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'synthetic'}),
    startSession: () => ({id: 'demand', selection, messages: []}),
    async *sendTurn(_id, _text, signal) {
      await start.promise;
      for (let i = 0; i < 400 && !signal?.aborted; i++) {
        yield {type: 'textDelta', text: i % 24 === 0 ? `\n\nReplay paragraph ${i}. ` : 'word '};
        await Bun.sleep(25);
      }
      streamed.resolve();
      await finish.promise;
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: null, outputTokens: null, costUSD: null}};
    },
  });
  client.trustWorkspace();
  client.createSession();
  const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await theme.initialize();
  const ui = await openSolid(client, {width: 120, rows: 40, themeEngine: theme, stdout, terminalSetup: true});
  const lib = resolveRenderLib();
  const step = lib.sceneFrameStep;
  const paint = ui.renderer.nativeScene.paint;
  let nativeSteps = 0,
    scenePaints = 0;
  lib.sceneFrameStep = function (...args) {
    nativeSteps++;
    return step.apply(this, args);
  };
  ui.renderer.nativeScene.paint = function (...args) {
    scenePaints++;
    return paint.apply(this, args);
  };
  const measure = async (work: () => Promise<unknown>) => {
    await ui.renderer.idle();
    const first = ui.renderer.getStats().frameCount;
    const scenes = scenePaints,
      native = nativeSteps,
      writes = emitted;
    await work();
    await ui.renderer.idle();
    return {
      loops: ui.renderer.getStats().frameCount - first,
      paints: scenePaints - scenes,
      nativeSteps: nativeSteps - native,
      emitted: emitted - writes,
    };
  };
  try {
    const idle = await measure(() => Bun.sleep(1000));
    await ui.submit('Replay a paced answer.');
    expect(ui.renderer.isRunning).toBe(false);
    const streaming = await measure(async () => {
      start.resolve();
      await streamed.promise;
    });
    await Bun.sleep(550); // Let the last text and metadata checkpoint settle before counting spinner-only output.
    await ui.renderer.idle();
    let prior = ui.captureSpans();
    const changedRows = new Set<number>();
    const capture = () => {
      const next = ui.captureSpans();
      changedCells(prior, next).forEach((cells, row) => {
        if (cells.length) changedRows.add(row);
      });
      prior = next;
    };
    ui.renderer.on('frame', capture);
    const spinner = await measure(() => Bun.sleep(1000));
    ui.renderer.off('frame', capture);
    console.info('P6 demand replay', {streaming, spinner, idle});
    expect(idle).toEqual({loops: 0, paints: 0, nativeSteps: 0, emitted: 0});
    expect(streaming.emitted).toBeGreaterThan(70);
    expect(streaming.loops).toBe(streaming.paints);
    expect(streaming.nativeSteps).toBeGreaterThanOrEqual(streaming.paints);
    expect(streaming.loops).toBeLessThanOrEqual(streaming.emitted + Math.ceil(streaming.emitted * 0.1));
    expect(spinner.emitted).toBeGreaterThan(0);
    expect(spinner.emitted).toBeLessThanOrEqual(8);
    expect(spinner.loops).toBe(spinner.paints);
    expect(spinner.loops).toBeLessThanOrEqual(spinner.emitted + 1);
    expect(changedRows.size).toBe(1);
  } finally {
    lib.sceneFrameStep = step;
    ui.renderer.nativeScene.paint = paint;
    start.resolve();
    finish.resolve();
    await ui.close();
  }
}, 20000);
