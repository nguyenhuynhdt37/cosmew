/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';

import {createSignal} from 'solid-js';
import {SLASH_COMMANDS, type FutrynClient} from '@cosmew/sdk';

import {settle} from '../../../solid/testing/wait';

import {renderSolid} from '../../testing/render-solid';
import {ThemeEngine} from '../../../theme/theme';
import {Autocomplete, completionContext, getCompletions, menuWindow, type Completion} from './index';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

const skills: ReturnType<FutrynClient['skills']>['skills'] = [
  {
    name: 'deploy',
    description: 'Deploy project',
    source: 'user',
    path: '/skills/deploy/SKILL.md',
    directory: '/skills/deploy',
    shortPath: 'deploy/SKILL.md',
    disableModelInvocation: false,
  },
];

test('slash suggestions retain every canonical visible command and aliases, plus explicit skills', () => {
  const items = getCompletions(completionContext('/', 1), skills);
  expect(items.filter(item => item.kind === 'command').map(item => item.label)).toEqual(
    SLASH_COMMANDS.filter(command => command.autocomplete !== false).map(command => command.command),
  );
  expect(items.some(item => item.label === '/deploy')).toBe(true);
  expect(getCompletions(completionContext('/cost', 5))[0]?.label).toBe('/usage');
  expect(completionContext('/help args', 10)).toBeNull();
});

test('mentions at the cursor preserve the suffix; dollar suggestions use skills only', () => {
  expect(completionContext('read @src tail', 9)).toEqual({prefix: '@', start: 5, query: 'src'});
  expect(completionContext('mail@host', 9)).toBeNull();
  expect(getCompletions(completionContext('$de', 3), skills).map(item => item.label)).toEqual(['$deploy']);
  expect(
    getCompletions(completionContext('@src', 4), [], ['src/你好.ts', 'README.md']).map(item => item.label),
  ).toEqual(['@src/你好.ts']);
});

test('command filtering ignores separator punctuation and shows typos without auto-selecting them', () => {
  expect(getCompletions(completionContext('/allowedtools', 12))[0]?.label).toBe('/permissions');
  expect(getCompletions(completionContext('/tools', 6)).some(item => item.label === '/permissions')).toBe(true);
  expect(getCompletions(completionContext('/permssions', 11))[0]).toMatchObject({
    label: '/permissions',
    autoSelect: false,
  });
});

test('Autocomplete viewport follows selected item, clamps empty list and sanitizes paths', async () => {
  const [items, setItems] = createSignal<readonly Completion[]>(
    getCompletions(completionContext('@', 1), [], ['a', 'b', 'c', '\u001b]52;c;evil\u0007d']),
  );
  const view = await renderSolid(() => <Autocomplete items={items()} selected={3} visibleRows={2} width={25} />, {
    width: 25,
  });
  try {
    expect(view.frame()).toContain('Files · 4 matches');
    expect(view.frame()).toContain('❯ d');
    expect(view.frame()).not.toContain('@a');
    expect(view.frame()).not.toContain('evil');
    setItems([]);
    await view.flush();
    expect(view.frame()).toBe('');
  } finally {
    await view.unmount();
  }
});

test('completion columns remain aligned with single-line descriptions and a five-result budget', async () => {
  const items = Array.from({length: 7}, (_, i) => ({
    label: `/item-${i}`,
    replacement: `/item-${i}`,
    kind: 'command' as const,
    description: 'Wrapped description '.repeat(20),
  }));
  const [selected, setSelected] = createSignal(0);
  const [width, setWidth] = createSignal(100);
  const view = await renderSolid(() => <Autocomplete items={items} selected={selected()} width={width()} />, {
    width: 100,
  });
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain('Commands · 7 matches');
    expect(lines[1]).toContain('  ❯ /item-0');
    const descriptionColumn = lines[1]!.indexOf('Wrapped');
    expect(descriptionColumn).toBeGreaterThan(8);
    expect(lines.slice(1).every(line => line.indexOf('Wrapped') === descriptionColumn && line.endsWith('…'))).toBe(
      true,
    );
    expect(frame).not.toContain('/item-5');
    expect(lines.every(line => Bun.stringWidth(line) <= 100)).toBe(true);
    setSelected(6);
    setWidth(36);
    await view.resize(36);
    expect(view.frame()).toContain('❯ /item-6');
    expect(view.frame()).not.toContain('/item-0');
    expect(
      view
        .frame()
        .split('\n')
        .every(line => Bun.stringWidth(line) <= 36),
    ).toBe(true);
  } finally {
    await view.unmount();
  }
});

test('menu window: five one-line rows, selected row always inside the window', () => {
  expect(menuWindow(9, 0, 5)).toEqual({start: 0, end: 5});
  expect(menuWindow(9, 7, 5)).toEqual({start: 3, end: 8});
  expect(menuWindow(0, 0, 5)).toEqual({start: 0, end: 0});
});

for (const width of [40, 80, 120]) {
  test(`Autocomplete captures the plain-text frame at ${width} columns`, async () => {
    const commandItems = getCompletions(completionContext('/', 1), skills).slice(0, 6);
    const fileItems = getCompletions(completionContext('@', 1), [], ['src/main.ts', 'src/test.ts', 'README.md']);
    for (const items of [commandItems, fileItems]) {
      const solid = await renderSolid(() => <Autocomplete items={items} selected={1} width={width} />, {width});
      try {
        await settle();
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    }
  });
}

test('Autocomplete normalizes NFD paths to NFC, prioritizes basename for @ files and token match for $ skills', () => {
  const nfdFile = 'docs/Ba\u0300i-vie\u0302\u0301t.md';
  const matches = getCompletions(completionContext('@bài', 4), [], ['archive/bài-cũ/note.ts', nfdFile]);
  expect(matches[0]?.label).toBe('@docs/Bài-viết.md');
  expect(matches[0]?.replacement).toBe('@docs/Bài-viết.md ');

  const skillList: typeof skills = [
    ...skills,
    {
      name: 'git-commit-helper',
      description: 'Commit helper',
      source: 'user',
      path: '/skills/git-commit-helper/SKILL.md',
      directory: '/skills/git-commit-helper',
      shortPath: 'git-commit-helper/SKILL.md',
      disableModelInvocation: false,
    },
    {
      name: 'acommitable',
      description: 'Contains commit inside word',
      source: 'user',
      path: '/skills/acommitable/SKILL.md',
      directory: '/skills/acommitable',
      shortPath: 'acommitable/SKILL.md',
      disableModelInvocation: false,
    },
  ];
  const skillMatches = getCompletions(completionContext('$commit', 7), skillList);
  expect(skillMatches[0]?.label).toBe('$git-commit-helper');
});

test('Autocomplete highlights query spans, updates dynamic nameWidth, shows 1–5 of N, and supports mouse', async () => {
  const items: Completion[] = Array.from({length: 7}, (_, i) => ({
    label: i === 1 ? 'src/alpha-target.ts' : `src/other-${i}.ts`,
    replacement: `@src/item-${i}.ts`,
    kind: 'file' as const,
    description: 'Workspace file',
  }));
  const selectedCalls: number[] = [];
  const acceptedCalls: number[] = [];
  const scrollCalls: number[] = [];
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await engine.initialize();
  const [selected, setSelected] = createSignal(0);
  const view = await renderSolid(
    () => (
      <Autocomplete
        items={items}
        selected={selected()}
        query="target"
        width={60}
        onSelect={index => {
          selectedCalls.push(index);
          setSelected(index);
        }}
        onAccept={index => acceptedCalls.push(index)}
        onScroll={delta => scrollCalls.push(delta)}
      />
    ),
    {width: 60, themeEngine: engine},
  );
  try {
    const lines = view.frame().split('\n');
    expect(lines[0]).toContain('Files · 7 matches');
    expect(lines[0]).toContain('1–5 of 7');
    const row1Spans = view.captureSpans().lines[2]?.spans ?? [];
    const targetSpan = row1Spans.find(span => span.text === 'target');
    const prefixSpan = row1Spans.find(span => span.text.includes('alpha-'));
    expect(targetSpan).toBeDefined();
    expect(targetSpan!.attributes).not.toBe(prefixSpan?.attributes);

    // Row 1 is at y=2 (0=header, 1=item0, 2=item1). First click selects, second accepts.
    await view.mockMouse.click(6, 2);
    await view.flush();
    expect(selectedCalls).toEqual([1]);
    await view.mockMouse.click(6, 2);
    expect(acceptedCalls).toEqual([1]);
    await view.mockMouse.scroll(6, 2, 'down');
    expect(scrollCalls).toEqual([1]);
  } finally {
    await view.unmount();
  }
});
