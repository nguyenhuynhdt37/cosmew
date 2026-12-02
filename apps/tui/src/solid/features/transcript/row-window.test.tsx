/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import type {VerificationVerdict} from '@cosmew/contracts';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {useTranscript} from './use-transcript';
import {createSignal} from 'solid-js';
import type {Renderable, ScrollBoxRenderable} from '@opentui/core';
import {renderSolid} from '../../testing/render-solid';
import {TranscriptViewport} from './viewport';
import type {TranscriptItem} from '.';
const descendants = (node: Renderable): Renderable[] => [node, ...node.getChildren().flatMap(descendants)];
const scrollOf = (node: Renderable) => descendants(node).find(child => 'scrollHeight' in child) as ScrollBoxRenderable;

test('long finished Markdown reserves its full height and mounts only rows near the viewport', async () => {
  const item: TranscriptItem = {
    id: 'prose',
    role: 'assistant',
    content: Array.from({length: 1500}, (_, i) => `line ${i}`).join('\n'),
  };
  const view = await renderSolid(
    () => <TranscriptViewport items={[item]} width={80} rows={24} detailed animate={false} />,
    {width: 80, rows: 24},
  );
  try {
    expect(scrollOf(view.renderer.root).scrollHeight).toBeGreaterThan(1500);
    expect(view.frame()).toContain('line 1499');
    expect(descendants(view.renderer.root).length).toBeLessThan(150);
    await view.press('g');
    expect(view.frame()).toContain('line 0');
    expect(view.frame()).not.toContain('line 1499');
    expect(descendants(view.renderer.root).length).toBeLessThan(150);
  } finally {
    await view.unmount();
  }
});

test('expanded edit diffs reserve the full physical rows with a bounded mounted window', async () => {
  const item: TranscriptItem = {
    id: 'edit',
    role: 'assistant',
    content: '',
    toolCalls: [{id: 'e', name: 'edit', input: {path: 'large.ts'}}],
    toolResults: [
      {
        callId: 'e',
        name: 'edit',
        status: 'ok',
        content: JSON.stringify({
          changes: [
            {
              path: 'large.ts',
              action: 'update',
              diff: '@@ -0,0 +1,1500 @@\n' + Array.from({length: 1500}, (_, i) => `+const row${i} = ${i};`).join('\n'),
            },
          ],
        }),
      },
    ],
  };
  const view = await renderSolid(
    () => <TranscriptViewport items={[item]} width={100} rows={24} detailed animate={false} />,
    {width: 100, rows: 24},
  );
  try {
    expect(scrollOf(view.renderer.root).scrollHeight).toBeLessThan(100);
    await view.press('g');
    await view.press('\x1b[1;3B');
    await view.press('\x1b\r');
    expect(scrollOf(view.renderer.root).scrollHeight).toBeGreaterThan(1500);
    await view.press('G');
    expect(view.frame()).toContain('const row1499');
    expect(descendants(view.renderer.root).length).toBeLessThan(150);
    await view.press('g');
    expect(view.frame()).toContain('click to hide full output');
    expect(view.frame()).toContain('const row0');
    expect(descendants(view.renderer.root).length).toBeLessThan(150);
  } finally {
    await view.unmount();
  }
});

test('row windows reuse their cached origin while scrolling', async () => {
  const item: TranscriptItem = {
    id: 'cached-rows',
    role: 'assistant',
    content: Array.from({length: 1500}, (_, at) => `row ${at}`).join('\n'),
  };
  const [width, setWidth] = createSignal(80);
  const view = await renderSolid(
    () => <TranscriptViewport items={[item]} width={width()} rows={24} detailed animate={false} />,
    {width: 80, rows: 24},
  );
  const window = descendants(view.renderer.root).find(
    node => node.height === 1500 && node.getChildren().length > 1 && !!node.onSizeChange,
  )!;
  expect(window).toBeDefined();
  let reads = 0;
  let prototype = Object.getPrototypeOf(window);
  while (!Object.getOwnPropertyDescriptor(prototype, 'y')) prototype = Object.getPrototypeOf(prototype);
  const getY = Object.getOwnPropertyDescriptor(prototype, 'y')!.get!;
  Object.defineProperty(window, 'y', {
    configurable: true,
    get() {
      reads++;
      return getY.call(this);
    },
  });
  try {
    for (let key = 0; key < 10; key++) await view.press('\x1b[5~');
    expect(reads).toBe(0);
    expect(view.frame()).not.toContain('row 1499');
    setWidth(70);
    await view.flush();
    expect(reads).toBeGreaterThan(0);
    console.log(`Phase P3 row-window origin: 0 reads / 10 PgUp; ${reads} after resize`);
  } finally {
    Reflect.deleteProperty(window, 'y');
    await view.unmount();
  }
});

test('packed Markdown preserves visible cells, styling and history through viewport moves', async () => {
  const item: TranscriptItem = {
    id: 'mixed-markdown',
    role: 'assistant',
    content: Array.from({length: 12}, (_, index) =>
      [
        `### Section ${index}`,
        '',
        'A **bold** word, *italic*, ~~crossed~~ and `code` with a [link](https://example.com).',
        '',
        '- first point',
        '- second point with `code`',
        '',
        '```ts',
        `export const step${index} = ${index};`,
        '// comment',
        '```',
        '',
      ].join('\n'),
    ).join('\n'),
  };
  const {ThemeEngine} = await import('../../../theme/theme');
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await themeEngine.initialize();
  const setup = (packed: boolean) =>
    renderSolid(
      () => (
        <TranscriptViewport
          items={[item]}
          width={60}
          rows={24}
          detailed
          animate={false}
          tailStream={packed ? {subscribe: () => () => {}} : undefined}
        />
      ),
      {width: 60, rows: 24, themeEngine},
    );
  const general = await setup(false);
  const packed = await setup(true);
  try {
    expect(scrollOf(packed.renderer.root).scrollHeight).toBe(scrollOf(general.renderer.root).scrollHeight);
    for (const key of ['G', '\x1b[5~', 'g', '\x1b[6~', 'G']) {
      await general.press(key);
      await packed.press(key);
      expect(packed.frame()).toBe(general.frame());
      expect(packed.captureSpans().lines).toEqual(general.captureSpans().lines);
    }
    expect(descendants(packed.renderer.root).length).toBeLessThan(30);
  } finally {
    await packed.unmount();
    await general.unmount();
  }
});

test('a live verification status line appears once before and after the duration row mounts', async () => {
  const warning = '\n\n⚠ Not verified: 1 unmet (0/1 criteria).';
  const verdict: VerificationVerdict = {
    turnId: 'packed-verification',
    mode: 'strict',
    status: 'unknown',
    generation: 0,
    required: 1,
    passed: 0,
    criteria: [],
    evidence: [],
    stopReason: 'round_limit',
    budget: {limits: {}, used: {steps: 0, toolCalls: 0, tokens: 0, durationMs: 0, knownCostUSD: 0}, corrections: 0},
  };
  let transcript!: ReturnType<typeof useTranscript>;
  const view = await renderSolid(
    () => {
      transcript = useTranscript(() => 80);
      return (
        <TranscriptViewport
          items={transcript.items}
          width={80}
          rows={24}
          animate={false}
          tailStream={transcript.tail}
        />
      );
    },
    {client: dialogFixture().client, rows: 24},
  );
  try {
    transcript.begin('Make a change');
    transcript.applyEvent({type: 'started', requestId: verdict.turnId});
    transcript.applyEvent({type: 'textDelta', text: 'Changes made.'});
    transcript.flush();
    await view.flush();
    transcript.applyEvent({type: 'verification.completed', verdict});
    transcript.applyEvent({type: 'textDelta', source: 'host-verification', text: warning});
    transcript.flush();
    await view.flush();
    expect(view.frame().match(/⚠ Not verified:/g)).toHaveLength(1);
    transcript.applyEvent({
      type: 'completed',
      finishReason: 'stop',
      usage: {inputTokens: 1, outputTokens: 1, costUSD: null},
    });
    transcript.finish();
    await view.flush();
    expect(view.frame().match(/⚠ Not verified:/g)).toHaveLength(1);
    expect(view.frame()).toMatch(/✻ \w+ for /);
    expect(transcript.snapshot().at(-1)?.content).toBe('Changes made.' + warning);
  } finally {
    await view.unmount();
  }
});
