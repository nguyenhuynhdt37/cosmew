/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createRoot, createSignal} from 'solid-js';
import {CliRenderEvents, ScrollBoxRenderable, type Renderable} from '@opentui/core';
import {renderSolid} from '../../testing/render-solid';
import {Box, Text} from '../../ui/primitives/primitives';
import {TranscriptViewport} from './viewport/main';
import {useTranscriptViewport} from './viewport/use-virtual-window';
import {WindowedRows, ScrollCoordinates} from '../../ui/primitives/windowed-rows';
import type {TranscriptItem} from './model';

const items = (count: number): TranscriptItem[] =>
  Array.from({length: count}, (_, index) => ({
    id: `row-${index}`,
    role: index % 3 === 0 ? 'user' : 'assistant',
    content: `message ${index}`,
  }));
const descendants = (node: Renderable): Renderable[] =>
  node.getChildren().flatMap(child => [child, ...descendants(child)]);
const scrollOf = (view: Awaited<ReturnType<typeof renderSolid>>) => {
  const node = descendants(view.renderer.root).find(node => node instanceof ScrollBoxRenderable);
  if (!(node instanceof ScrollBoxRenderable)) throw Error('Missing native transcript scrollbox');
  return node;
};

test('logical virtualization starts above 12 items, bounds a 1500 item range, and replaces estimates with measured heights', () => {
  createRoot(dispose => {
    const [list, setList] = createSignal<readonly TranscriptItem[]>(items(12));
    const [scrollTop, setScrollTop] = createSignal<number>(),
      [width, setWidth] = createSignal(80),
      [detailed, setDetailed] = createSignal(false);
    const anchors = new Map<string, Renderable>();
    const state = useTranscriptViewport({items: list, width, detailed, rows: () => 12, scrollTop, anchors});
    expect(state.enabled()).toBe(false);
    expect(state.range().shown).toHaveLength(12);
    setList(items(1500));
    expect(state.enabled()).toBe(true);
    expect(state.range().shown.length).toBeLessThan(20);
    expect(state.range().first).toBeGreaterThan(1400);
    expect(state.range().before).toBeGreaterThan(2800);
    expect(state.range().after).toBe(0);
    const shown = state.range().shown.at(-1)!;
    const unchanged = state.range().shown.at(-2)!;
    const at = list().indexOf(shown);
    const before = state.offsets()[at + 1]! - state.offsets()[at]!;
    anchors.set(shown.id, {height: 9, isDestroyed: false} as Renderable);
    let unchangedReads = 0;
    anchors.set(unchanged.id, {
      get height() {
        unchangedReads++;
        return 2;
      },
      isDestroyed: false,
    } as Renderable);
    state.measure(new Set([shown.id]));
    expect(unchangedReads).toBe(0);
    expect(state.offsets()[at + 1]! - state.offsets()[at]!).toBe(10);
    expect(before).toBe(2);
    setScrollTop(1500);
    expect(state.range().first).toBeLessThan(1000);
    expect(state.range().after).toBeGreaterThan(1000);
    expect(state.range().shown.length).toBeLessThan(20);
    const anchored = state.range().shown[0];
    setList(previous => [...previous, {id: 'appended', role: 'assistant', content: 'more output\n'.repeat(100)}]);
    expect(state.range().shown[0]).toBe(anchored);
    setDetailed(true);
    expect(state.offsets()[at + 1]! - state.offsets()[at]!).toBe(2);
    setDetailed(false);
    expect(state.offsets()[at + 1]! - state.offsets()[at]!).toBe(10);
    setWidth(40);
    expect(state.offsets()[at + 1]! - state.offsets()[at]!).toBe(2);
    dispose();
  });
});

test('scrolling through compact task notifications settles with the composer below the transcript', async () => {
  const history: TranscriptItem[] = Array.from({length: 36}, (_, index) => ({
    id: `task-${index}`,
    role: 'user',
    content: `<task-notification>\nTask ${index} finished\n${'output '.repeat(500)}\n</task-notification>`,
  }));
  const view = await renderSolid(
    () => (
      <box flexDirection="column" height={24}>
        <TranscriptViewport items={history} width={80} rows={22} animate={false} />
        <text height={2}>FIXED_COMPOSER</text>
      </box>
    ),
    {width: 80, rows: 24},
  );
  const errors: Error[] = [];
  view.renderer.on(CliRenderEvents.RENDER_ERROR, ({error}) => errors.push(error));
  try {
    expect(view.frame()).toContain('Task 35 finished');
    await view.mockMouse.scroll(12, 8, 'up');
    await view.flush();
    expect(view.frame()).toContain('Jump to bottom');
    for (let page = 0; page < 12; page++) {
      await view.press('\x1b[5~');
      expect(errors).toHaveLength(0);
      expect(view.frame().split('\n')[22]).toBe('FIXED_COMPOSER');
    }
    expect(view.frame()).toContain('Task 0 finished');
    await view.press('\x1b[1;5F');
    expect(view.frame()).toContain('Task 35 finished');
    expect(errors).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});

test('WindowedRows keeps logical placeholders while mounting only nearby rows', async () => {
  const [top, setTop] = createSignal(100);
  let range: [number, number] = [0, 0];
  const view = await renderSolid(
    () => (
      <ScrollCoordinates.Provider value={{topRow: top, viewRows: () => 10, content: () => ({y: 0})}}>
        <WindowedRows count={1500}>
          {(start, end) => {
            range = [start, end];
            return <Text>{Array.from({length: end - start}, (_, index) => `row ${start + index}`).join('\n')}</Text>;
          }}
        </WindowedRows>
      </ScrollCoordinates.Provider>
    ),
    {width: 80, rows: 20},
  );
  try {
    expect(range).toEqual([96, 114]);
    const logical = descendants(view.renderer.root).find(node => node.height === 1500);
    expect(logical).toBeDefined();
    setTop(500);
    await view.flush();
    expect(range).toEqual([496, 514]);
    expect(descendants(view.renderer.root).length).toBeLessThan(15);
  } finally {
    await view.unmount();
  }
});

test('native transcript mounts a bounded tail and supports pages, end, sticky append, resize, and clickable jump chip', async () => {
  const [list, setList] = createSignal(items(1500));
  const [width, setWidth] = createSignal(80);
  const view = await renderSolid(
    () => <TranscriptViewport items={list()} width={width()} rows={12} animate={false} />,
    {width: 80, rows: 12},
  );
  try {
    const scroll = scrollOf(view);
    expect(view.frame()).toContain('message 1499');
    expect(view.frame()).not.toContain('message 0');
    expect(descendants(view.renderer.root).length).toBeLessThan(600);
    expect(scroll.scrollHeight).toBeGreaterThan(2900);
    await view.press('\x1b[1;5H');
    expect(view.frame()).toContain('message 0');
    expect(view.frame()).not.toContain('message 1499');
    expect(descendants(view.renderer.root).length).toBeLessThan(600);
    await view.press('\x1b[1;5F');
    const bottom = scroll.scrollTop;
    await view.press('\x1b[5~');
    expect(scroll.scrollTop).toBeLessThan(bottom);
    expect(view.frame()).toContain('Jump to bottom');
    const up = scroll.scrollTop;
    await view.press('\x1b[6~');
    expect(scroll.scrollTop).toBeGreaterThan(up);
    await view.press('\x1b[1;5F');
    expect(view.frame()).not.toContain('Jump to bottom');
    expect(view.frame()).toContain('message 1499');
    setList(previous => [...previous, {id: 'new-tail', role: 'assistant', content: 'new tail output'}]);
    await view.flush();
    expect(view.frame()).toContain('new tail output');
    await view.press('\x1b[5~');
    const detached = scroll.scrollTop;
    setList(previous => [...previous, {id: 'new-tail-2', role: 'assistant', content: 'newest output'}]);
    await view.flush();
    expect(scroll.scrollTop).toBe(detached);
    expect(view.frame()).toContain('Jump to bottom');
    const frameLines = view.frame().split('\n');
    const chip = frameLines.findIndex(line => line.includes('Jump to bottom'));
    const chipCol = Math.max(0, (frameLines[chip]?.indexOf('Jump to bottom') ?? 0) + 1);
    await view.mockMouse.click(chipCol, chip);
    await view.flush();
    expect(view.frame()).toContain('newest output');
    expect(view.frame()).not.toContain('Jump to bottom');
    setWidth(40);
    await view.resize(40, 12);
    expect(view.frame()).toContain('newest output');
    expect(descendants(view.renderer.root).length).toBeLessThan(600);
  } finally {
    await view.unmount();
  }
});

test('detailed transcript searches centrally, cycles matches, jumps prompts, opens help and exits the footer', async () => {
  const [detailed, setDetailed] = createSignal(true);
  const data = items(40).map((item, index) => ({
    ...item,
    content: index === 6 ? 'needle first' : index === 24 ? 'needle second' : item.content,
  }));
  let exits = 0,
    edit = 0,
    dump = 0;
  const view = await renderSolid(
    () => (
      <TranscriptViewport
        items={data}
        width={120}
        rows={14}
        detailed={detailed()}
        animate={false}
        onExitDetailed={() => {
          exits++;
          setDetailed(false);
        }}
        onOpenEditor={() => {
          edit++;
        }}
        onDumpScrollback={() => {
          dump++;
        }}
      />
    ),
    {width: 120, rows: 14},
  );
  try {
    expect(view.frame()).toContain('Showing detailed transcript');
    await view.press('/');
    expect(view.frame()).toContain('Search transcript');
    await view.press('needle');
    await view.waitForFrame(frame => frame.includes('needle first'));
    await view.press('\r');
    expect(view.frame()).toContain('needle first');
    await view.press('n');
    expect(view.frame()).toContain('needle second');
    await view.press('N');
    expect(view.frame()).toContain('needle first');
    await view.press('g');
    await view.press('}');
    expect(view.frame()).toContain('message 3');
    await view.press('}');
    expect(view.frame()).toContain('needle first');
    await view.press('{');
    expect(view.frame()).toContain('message 3');
    await view.press('v');
    await view.press('[');
    expect(edit).toBe(1);
    expect(dump).toBe(1);
    await view.press('?');
    expect(view.frame()).toContain('jump between prompts');
    await view.press('q');
    expect(exits).toBe(1);
    expect(view.frame()).not.toContain('Showing detailed transcript');
    await view.press('q');
    expect(exits).toBe(1);
  } finally {
    await view.unmount();
  }
});

const toolItem: TranscriptItem = {
  id: 'tools',
  role: 'assistant',
  content: '',
  toolCalls: [{id: 'shell', name: 'exec_command', input: {cmd: 'print lines'}}],
  toolResults: [
    {
      callId: 'shell',
      name: 'exec_command',
      status: 'ok',
      exitCode: 0,
      content: Array.from({length: 100}, (_, index) => `output line ${index}`).join('\n'),
    },
  ],
  parts: [{kind: 'tools', callIds: ['shell']}],
};

test('normal activity mouse activation expands and collapses merged tool output', async () => {
  const view = await renderSolid(
    () => <TranscriptViewport items={[toolItem]} width={100} rows={24} animate={false} />,
    {width: 100, rows: 24},
  );
  try {
    expect(view.frame()).toContain('Ran 1 shell command');
    expect(view.frame()).not.toContain('output line');
    const row = view
      .frame()
      .split('\n')
      .findIndex(line => line.includes('Ran 1 shell command'));
    await view.mockMouse.click(10, row);
    await view.flush();
    expect(view.frame()).toContain('Bash(print lines)');
    expect(view.frame()).toContain('output line 0');
    expect(view.frame()).toContain('output line 99');
    const expanded = view
      .frame()
      .split('\n')
      .findIndex(line => line.includes('Ran 1 shell command'));
    await view.mockMouse.click(10, expanded);
    await view.flush();
    expect(view.frame()).not.toContain('output line');
  } finally {
    await view.unmount();
  }
});

test('detailed activity keys reveal full output with bounded mounted rows and can collapse it', async () => {
  const view = await renderSolid(
    () => <TranscriptViewport items={[toolItem]} width={100} rows={24} detailed animate={false} />,
    {width: 100, rows: 24},
  );
  try {
    expect(view.frame()).toContain('… +88 lines');
    await view.press('\x1b[1;3B');
    await view.press('\x1b\r');
    const scroll = scrollOf(view);
    expect(scroll.scrollHeight).toBeGreaterThan(100);
    await view.press('g');
    expect(view.frame()).toContain('click to hide full output');
    expect(descendants(view.renderer.root).length).toBeLessThan(100);
    await view.press('G');
    expect(view.frame()).toContain('output line 99');
    await view.press('\x1b\r');
    expect(scroll.scrollHeight).toBeLessThan(30);
    expect(view.frame()).toContain('… +88 lines');
  } finally {
    await view.unmount();
  }
});

test('inactive viewport does not consume scrolling or detailed search/exit keys', async () => {
  const [active, setActive] = createSignal(false);
  let exits = 0;
  const view = await renderSolid(
    () => (
      <TranscriptViewport
        items={items(40)}
        width={80}
        rows={14}
        detailed
        isActive={active()}
        animate={false}
        onExitDetailed={() => {
          exits++;
        }}
      />
    ),
    {width: 80, rows: 14},
  );
  try {
    const scroll = scrollOf(view);
    const before = scroll.scrollTop;
    await view.press('\x1b[5~');
    await view.press('/');
    await view.press('q');
    expect(scroll.scrollTop).toBe(before);
    expect(view.frame()).not.toContain('Search transcript');
    expect(exits).toBe(0);
    setActive(true);
    await view.press('/');
    expect(view.frame()).toContain('Search transcript');
    await view.press('\x1b');
    expect(view.frame()).toContain('Showing detailed transcript');
    expect(exits).toBe(0);
    await view.press('q');
    expect(exits).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('detailed search and match navigation honor live central key remaps', async () => {
  const {buildKeymap} = await import('../../keymap/keymap');
  const {keymapStore} = await import('../../keymap/store');
  keymapStore.set(
    buildKeymap(
      JSON.stringify({
        bindings: [
          {
            context: 'Transcript',
            bindings: {'/': null, 'ctrl+s': 'transcript:search', n: null, 'ctrl+t': 'transcript:nextMatch'},
          },
        ],
      }),
    ),
  );
  const data = items(40).map((item, index) => ({
    ...item,
    content: index === 6 ? 'remap first' : index === 24 ? 'remap second' : item.content,
  }));
  const view = await renderSolid(
    () => <TranscriptViewport items={data} width={120} rows={14} detailed animate={false} />,
    {width: 120, rows: 14},
  );
  try {
    await view.press('/');
    expect(view.frame()).not.toContain('Search transcript');
    await view.press('\x13');
    expect(view.frame()).toContain('Search transcript');
    await view.press('remap');
    await view.waitForFrame(frame => frame.includes('remap first'));
    await view.press('\r');
    await view.press('n');
    expect(view.frame()).toContain('remap first');
    await view.press('\x14');
    expect(view.frame()).toContain('remap second');
  } finally {
    await view.unmount();
    keymapStore.reset();
  }
});

test('search and prompt jumps include prepended header height before mounting their target', async () => {
  const data = items(100).map((item, index) => ({...item, content: index === 60 ? 'needle UNIQUE' : item.content}));
  const view = await renderSolid(
    () => (
      <TranscriptViewport items={data} width={80} rows={14} detailed animate={false}>
        <Text height={35} flexShrink={0}>
          HEADER
        </Text>
      </TranscriptViewport>
    ),
    {width: 80, rows: 14},
  );
  try {
    await view.press('/');
    await view.press('needle');
    for (let i = 0; i < 30 && !view.frame().includes('needle UNIQUE'); i++) {
      await Bun.sleep(5);
      await view.flush();
    }
    expect(view.frame()).toContain('needle UNIQUE');
    expect(view.frame()).toContain('1 of 1');
    await view.press('\r');
    await view.press('g');
    await view.press('}');
    expect(view.frame()).toContain('message 0');
  } finally {
    await view.unmount();
  }
});

test('kept search matches are invalidated synchronously when history is replaced', async () => {
  const data = items(100).map((item, index) => ({...item, content: index === 60 ? 'needle UNIQUE' : item.content}));
  const [list, setList] = createSignal(data);
  const view = await renderSolid(
    () => <TranscriptViewport items={list()} width={80} rows={14} detailed animate={false} />,
    {width: 80, rows: 14},
  );
  try {
    await view.press('/');
    await view.press('needle');
    for (let i = 0; i < 30 && !view.frame().includes('needle UNIQUE'); i++) {
      await Bun.sleep(5);
      await view.flush();
    }
    expect(view.frame()).toContain('needle UNIQUE');
    await view.press('\r');
    setList(data.slice(0, 3));
    await view.flush();
    expect(view.frame()).not.toContain('needle UNIQUE');
    await view.press('n');
    for (let i = 0; i < 10; i++) {
      await Bun.sleep(5);
      await view.flush();
    }
    expect(view.frame()).toContain('message 2');
    expect(view.frame()).not.toContain('1 of 1');
  } finally {
    await view.unmount();
  }
});

test('compact activity keys select the first visible row and expand it only while eligible', async () => {
  const [eligible, setEligible] = createSignal(true);
  const entry: TranscriptItem = {
    id: 'a',
    role: 'assistant',
    content: '',
    parts: [
      {kind: 'reasoning', text: 'FIRST REASONING'},
      {kind: 'tools', callIds: ['read']},
    ],
    toolCalls: [{id: 'read', name: 'read', input: {path: 'a.ts'}}],
    toolResults: [{callId: 'read', name: 'read', status: 'ok', content: 'read output'}],
  };
  const view = await renderSolid(
    () => <TranscriptViewport items={[entry]} width={80} rows={20} activityKeys={eligible()} animate={false} />,
    {width: 80, rows: 20},
  );
  try {
    await view.press('\x1b[1;3B');
    await view.press('\x1b\r');
    expect(view.frame()).toContain('FIRST REASONING');
    expect(view.frame()).not.toContain('Read(a.ts)');
    setEligible(false);
    await view.flush();
    await view.press('\x1b\r');
    expect(view.frame()).toContain('FIRST REASONING');
    setEligible(true);
    await view.flush();
    await view.press('\x1b\r');
    expect(view.frame()).not.toContain('FIRST REASONING');
  } finally {
    await view.unmount();
  }
});

test('flex-sized transcript stays at its tail beside a panel and clips above the pinned composer', async () => {
  const [panel, setPanel] = createSignal(false);
  const [list, setList] = createSignal<TranscriptItem[]>([
    {
      id: 'answer',
      role: 'assistant',
      content: Array.from({length: 60}, (_, index) => `answer line ${index + 1}`).join('\n'),
    },
  ]);
  const view = await renderSolid(
    () => (
      <Box flexDirection="column" width={80} height={24}>
        <Box flexDirection="row" flexGrow={1} minHeight={1}>
          <Box flexDirection="column" flexGrow={1} minHeight={1}>
            <TranscriptViewport items={list()} width={panel() ? 48 : 80} animate={false}>
              <Text>HEADER</Text>
            </TranscriptViewport>
          </Box>
          {panel() ? (
            <Box width={32} height={20} flexShrink={0}>
              <Text>SIDEPANEL</Text>
            </Box>
          ) : null}
        </Box>
        <Text height={4} flexShrink={0}>
          {'PINNED COMPOSER\ndraft stays intact\nPINNED HINTS\nPINNED STATUS'}
        </Text>
      </Box>
    ),
    {width: 80, rows: 24},
  );
  try {
    const scroll = scrollOf(view);
    expect(view.frame()).toContain('answer line 60');
    expect(view.frame()).not.toContain('answer line 1\n');
    setPanel(true);
    await view.flush();
    expect(view.frame()).toContain('answer line 60');
    expect(scroll.height).toBe(20);
    const pinned = () => view.frame().split('\n').slice(-4);
    expect(pinned()).toEqual(['PINNED COMPOSER', 'draft stays intact', 'PINNED HINTS', 'PINNED STATUS']);
    await view.press('\x1b[5~');
    expect(view.frame()).toContain('Jump to bottom');
    expect(view.frame()).not.toContain('answer line 60');
    const top = scroll.scrollTop;
    setList(previous => [...previous, {id: 'notice', role: 'assistant', content: 'LATE NOTIFICATION'}]);
    await view.flush();
    expect(scroll.scrollTop).toBe(top);
    expect(view.frame()).not.toContain('LATE NOTIFICATION');
    expect(pinned()).toEqual(['PINNED COMPOSER', 'draft stays intact', 'PINNED HINTS', 'PINNED STATUS']);
    await view.press('\x1b[1;5F');
    expect(view.frame()).toContain('LATE NOTIFICATION');
  } finally {
    await view.unmount();
  }
});

test('prompt navigation advances again after jumping back through long answers', async () => {
  const list: TranscriptItem[] = [
    {id: 'first', role: 'user', content: 'first prompt'},
    {id: 'answer1', role: 'assistant', content: Array.from({length: 40}, (_, i) => `first answer ${i}`).join('\n\n')},
    {id: 'second', role: 'user', content: 'second prompt'},
    {id: 'answer2', role: 'assistant', content: Array.from({length: 40}, (_, i) => `second answer ${i}`).join('\n\n')},
  ];
  const view = await renderSolid(
    () => <TranscriptViewport items={list} width={100} rows={30} detailed animate={false} />,
    {width: 100, rows: 30},
  );
  try {
    await view.press('{');
    expect(view.frame()).toContain('second prompt');
    await view.press('{');
    expect(view.frame()).toContain('first prompt');
    await view.press('}');
    expect(view.frame()).toContain('second prompt');
  } finally {
    await view.unmount();
  }
});

test('inline detailed history expands its bounded recent page and resets on reentry', async () => {
  const [detailed, setDetailed] = createSignal(true);
  const view = await renderSolid(
    () => <TranscriptViewport items={items(34)} width={100} inline detailed={detailed()} animate={false} />,
    {width: 100, rows: 200},
  );
  try {
    expect(view.frame()).toContain('Ctrl+E to show 4 previous messages');
    expect(view.frame()).not.toContain('message 0\n');
    expect(descendants(view.renderer.root).some(node => node instanceof ScrollBoxRenderable)).toBe(false);
    await view.press('\x05');
    expect(view.frame()).toContain('Ctrl+E to hide 4 previous messages');
    expect(view.frame()).toContain('message 0');
    setDetailed(false);
    await view.flush();
    setDetailed(true);
    await view.flush();
    expect(view.frame()).toContain('Ctrl+E to show 4 previous messages');
    expect(view.frame()).not.toContain('message 0\n');
  } finally {
    await view.unmount();
  }
});

test('search cycles individual matches inside one long item and reveals wide Unicode matches', async () => {
  const data: TranscriptItem[] = [
    {id: 'large', role: 'assistant', content: Array.from({length: 80}, (_, i) => `answer line ${i + 1}`).join('\n\n')},
  ];
  const view = await renderSolid(
    () => <TranscriptViewport items={data} width={40} rows={24} detailed animate={false} />,
    {width: 40, rows: 24},
  );
  try {
    await view.press('/');
    await view.press('answer line');
    await view.waitForFrame(frame => frame.includes('1 of 80'));
    await view.press('\r');
    await view.press('N');
    await view.waitForFrame(frame => frame.includes('80 of 80') && frame.includes('answer line 80'));
    await view.press('n');
    await view.waitForFrame(frame => frame.includes('1 of 80') && /answer line 1\b/.test(frame));
  } finally {
    await view.unmount();
  }
});
