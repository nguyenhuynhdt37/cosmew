/** @jsxImportSource @opentui/solid */
import {describe, expect, test, spyOn} from 'bun:test';
import {createElement} from 'react';
import {createSignal} from 'solid-js';
import {Box as InkBox, Text as InkText} from '../../ink/render';
import {renderInk, settle} from '../../ink/testing';
import {ResultLine as InkResultLine, TextLine as InkTextLine} from '../../ink/ui/text-line';
import {ListPicker as InkListPicker} from '../../ink/ui/list-picker';
import {Markdown as InkMarkdown} from '../../ink/ui/markdown';
import {CodeBlock as InkCodeBlock} from '../../ink/ui/code-block';
import {Diff as InkDiff, DiffView as InkDiffView} from '../../ink/ui/diff';
import {Spinner as InkSpinner} from '../../ink/ui/spinner';
import {Notices as InkNotices} from '../../ink/features/notices';
import {renderSolid} from '../testing/render-solid';
import {ResultLine, TextLine} from './text-line';
import {Box, Text} from './primitives';
import {ThemeEngine} from '../../theme/theme';
import {ListPicker} from './list-picker';
import {Markdown} from './markdown';
import {CodeBlock} from './code-block';
import {Diff, DiffView} from './diff';
import {Spinner} from './spinner';
import {Notices} from './notices';
import {Panel} from './panel';
import {LiveDialog} from './dialog-layout';
import {Panel as InkPanel} from '../../ink/ui/panel';
import {LiveDialog as InkLiveDialog} from '../../ink/ui/dialog-layout';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();
const items = [
  {id: 'a', label: 'Alpha', description: 'First option', group: 'Models', current: true},
  {id: 'b', label: 'Beta', description: 'Second option', group: 'Models'},
  {id: 'c', label: 'Gamma', description: 'Unavailable', disabled: true},
];
const diff =
  '--- a/example.ts\n+++ b/example.ts\n@@ -1,2 +1,2 @@\n-const oldValue = 1;\n+const nextValue = 2;\n shared context text with enough words to wrap when the terminal is narrower';
const markdown =
  '# A heading\n\nA **strong** paragraph with `inline code` and a [link](https://example.test/path).\n\n- first item\n- second item with enough words to wrap in a narrow terminal display\n\n1. ordered\n2. next\n\n```ts\nconst answer = 42;\nconsole.log(answer);\n```';
for (const width of [40, 80, 120]) {
  describe(`Ink/Solid native frames at ${width} columns`, () => {
    const cases = [
      {
        name: 'TextLine sanitation and wrap',
        ink: () =>
          createElement(InkTextLine, {
            width,
            children: 'hello \x1b[31mworld\x1b[0m\tcombining é 👩‍💻 text wraps with ordinary words '.repeat(3),
          }),
        solid: () => (
          <TextLine width={width}>
            {'hello \x1b[31mworld\x1b[0m\tcombining é 👩‍💻 text wraps with ordinary words '.repeat(3)}
          </TextLine>
        ),
      },
      {
        name: 'TextLine inherited width and whitespace',
        ink: () =>
          createElement(InkTextLine, {
            children: 'hello world    combining é 👩‍💻 text wraps with ordinary words '.repeat(3),
          }),
        solid: () => (
          <Box width={width}>
            <TextLine>{'hello world    combining é 👩‍💻 text wraps with ordinary words '.repeat(3)}</TextLine>
          </Box>
        ),
      },
      ...(['truncate', 'truncate-start', 'truncate-middle', 'truncate-end'] as const).flatMap(wrap =>
        ['abcdefghijklmnopqrstuvwxyz'.repeat(8), '你好世界天地'.repeat(30)].map(text => ({
          name: `TextLine ${wrap} ${text[0]}`,
          ink: () => createElement(InkTextLine, {width, wrap, children: text}),
          solid: () => (
            <TextLine width={width} wrap={wrap}>
              {text}
            </TextLine>
          ),
        })),
      ),
      {
        name: 'ListPicker groups/current/disabled',
        ink: () => createElement(InkListPicker, {items, onSelect: () => {}, hint: false}),
        solid: () => <ListPicker items={items} onSelect={() => {}} hint={false} />,
      },
      {
        name: 'Markdown heading/list/fence/inline/link',
        ink: () => createElement(InkMarkdown, {text: markdown, width}),
        solid: () => <Markdown text={markdown} width={width} />,
      },
      {
        name: 'DiffView with hunks',
        ink: () => createElement(InkDiffView, {diff, width, showHunks: true}),
        solid: () => <DiffView diff={diff} width={width} showHunks />,
      },
      {
        name: 'CodeBlock line numbers/wrapping',
        ink: () =>
          createElement(InkCodeBlock, {
            code: 'const answer = 42;\n// This code line contains enough words to wrap in a narrow terminal display',
            language: 'ts',
            lineNumbers: true,
            width,
          }),
        solid: () => (
          <CodeBlock
            code={'const answer = 42;\n// This code line contains enough words to wrap in a narrow terminal display'}
            language="ts"
            lineNumbers
            width={width}
          />
        ),
      },
      {
        name: 'Spinner elapsed/thinking/tip',
        ink: () =>
          createElement(InkSpinner, {
            verb: 'Crafting',
            elapsedMs: 7200,
            tokens: 1279,
            thinking: true,
            effort: 'high',
            tip: 'Send another message',
            animate: false,
            width,
          }),
        solid: () => (
          <Spinner
            verb="Crafting"
            elapsedMs={7200}
            tokens={1279}
            thinking
            effort="high"
            tip="Send another message"
            animate={false}
            width={width}
          />
        ),
      },
      {
        name: 'Notices event and warning',
        ink: () =>
          createElement(InkNotices, {
            notices: [
              {id: 'a', text: 'Finished task', kind: 'event'},
              {id: 'b', text: 'Warning: workspace change'},
            ],
            width,
          }),
        solid: () => (
          <Notices
            notices={[
              {id: 'a', text: 'Finished task', kind: 'event'},
              {id: 'b', text: 'Warning: workspace change'},
            ]}
            width={width}
          />
        ),
      },
    ];
    for (const entry of cases)
      test(entry.name, async () => {
        const ink = renderInk(createElement(InkBox, {width, flexDirection: 'column'}, entry.ink()));
        const solid = await renderSolid(entry.solid, {width, rows: 60});
        try {
          await settle();
          expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
        } finally {
          ink.unmount();
          await solid.unmount();
        }
      });
  });
}

test('Text preserves a leading continuation space in a 40-column task dialog hint', async () => {
  const text = '↑/↓ navigate · Enter output · x stop · esc close';
  const width = 36;
  const ink = renderInk(createElement(InkBox, {width}, createElement(InkText, {children: text})));
  const solid = await renderSolid(() => <Text width={width}>{text}</Text>, {width: 40});
  try {
    await settle();
    expect(normalize(ink.lastFrame() ?? '')).toContain('\n · esc close');
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
  } finally {
    ink.unmount();
    await solid.unmount();
  }
});

for (const [name, text] of [
  ['task conversation', 'esc back · m message · ] tool · t toggle · e expand tools · x stop'],
  ['settings', '↓ to navigate · ↑ to switch tabs · Esc to go back · Ctrl+G appearance scope: user'],
  ['usage', '←/→ to switch · d for details · Esc to close · ↑/↓ scroll · r refresh quota'],
  ['permissions', '↓ to navigate · ←/→ to switch · type to search · Enter to remove a rule · Esc to close'],
  ['help', '←/→ to switch · Esc to close'],
]) {
  test(`Text ${name} footer matches Ink at 40 columns`, async () => {
    const width = 38;
    const ink = renderInk(createElement(InkBox, {width}, createElement(InkText, {}, text)));
    const solid = await renderSolid(() => <Text width={width}>{text}</Text>, {width: 40});
    try {
      await settle();
      expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
    } finally {
      ink.unmount();
      await solid.unmount();
    }
  });
}

test('wrapped styled Text keeps continuation styles and recomputes after resize and updates', async () => {
  const [value, setValue] = createSignal('↑/↓ navigate · Enter output · x stop');
  const view = await renderSolid(
    () => (
      <Text>
        <Text color="#ff0000">{value()}</Text>
        <Text color="#00ff00">{' · esc close'}</Text>
      </Text>
    ),
    {width: 36},
  );
  try {
    for (const width of [36, 40, 80, 36]) {
      await view.resize(width);
      const ink = renderInk(
        createElement(
          InkBox,
          {width},
          createElement(InkText, {}, createElement(InkText, {}, value()), createElement(InkText, {}, ' · esc close')),
        ),
      );
      try {
        await settle();
        expect(view.frame()).toBe(normalize(ink.lastFrame() ?? ''));
      } finally {
        ink.unmount();
      }
    }
    const continuation = view.captureSpans().lines[1]!.spans;
    expect(continuation.find(span => span.text.includes('esc close'))?.fg.toInts()).toEqual([0, 255, 0, 255]);
    setValue('Updated 👩‍💻 text');
    await view.flush();
    expect(view.frame()).toBe('Updated 👩‍💻 text · esc close');
    expect(
      view
        .captureSpans()
        .lines[0]!.spans.find(span => span.text.includes('Updated'))
        ?.fg.toInts(),
    ).toEqual([255, 0, 0, 255]);
  } finally {
    await view.unmount();
  }
});

test('default Text keeps source width in flex rows and preserves already wrapped Unicode', async () => {
  const text = 'é Unicode already fits';
  const solid = await renderSolid(
    () => (
      <Box width={40}>
        <Box flexGrow={1} width={0}>
          <Text>{text}</Text>
        </Box>
        <Box flexShrink={0}>
          <Text>fixed hint</Text>
        </Box>
      </Box>
    ),
    {width: 40},
  );
  const ink = renderInk(
    createElement(
      InkBox,
      {width: 40},
      createElement(InkBox, {flexGrow: 1, width: 0}, createElement(InkText, {}, text)),
      createElement(InkBox, {flexShrink: 0}, createElement(InkText, {}, 'fixed hint')),
    ),
  );
  try {
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
    expect(solid.frame()).toContain(text);
  } finally {
    ink.unmount();
    await solid.unmount();
  }
});

test('default Text matches Ink hanging continuation at fractional flex widths', async () => {
  const text = 'Interrupted · What should Cosmew do instead?';
  const ink = renderInk(createElement(InkResultLine, {width: 40, children: createElement(InkText, {}, text)}));
  const solid = await renderSolid(
    () => (
      <ResultLine width={40}>
        <Text>{text}</Text>
      </ResultLine>
    ),
    {width: 40},
  );
  try {
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
  } finally {
    ink.unmount();
    await solid.unmount();
  }
});

test('Diff disclosure matches Ink folded and expanded frames and honors controlled toggles', async () => {
  const [expanded, setExpanded] = createSignal<boolean | undefined>();
  const [active, setActive] = createSignal(true);
  let toggles = 0;
  const props = {diff, width: 40, maxLines: 4};
  const ink = renderInk(createElement(InkDiff, {...props, isActive: true}));
  const solid = await renderSolid(
    () => <Diff {...props} expanded={expanded()} isActive={active()} onToggle={() => toggles++} />,
    {width: 40},
  );
  try {
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
    ink.stdin.write('\x0f');
    await settle();
    await solid.press('\x0f');
    expect(toggles).toBe(1);
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
    setExpanded(false);
    await solid.flush();
    expect(solid.frame()).toContain('expand diff');
    await solid.press('\x0f');
    expect(toggles).toBe(2);
    expect(solid.frame()).toContain('expand diff');
    setActive(false);
    await solid.flush();
    await solid.press('\x0f');
    expect(toggles).toBe(2);
  } finally {
    ink.unmount();
    await solid.unmount();
  }
});

test('ListPicker filters, navigates, rejects disabled selections and cancels', async () => {
  const selections: string[] = [];
  let canceled = 0;
  const view = await renderSolid(
    () => (
      <ListPicker items={items} onSelect={item => selections.push(item.id)} onCancel={() => canceled++} hint={false} />
    ),
    {width: 80},
  );
  try {
    await view.press('\x1b[B');
    await view.press('\r');
    expect(selections).toEqual(['b']);
    await view.press('\x1b[B');
    await view.press('\r');
    expect(selections).toEqual(['b']);
    await view.press('Alpha');
    expect(view.frame()).toContain('Alpha');
    expect(view.frame()).not.toContain('Beta');
    await view.press('\r');
    expect(selections).toEqual(['b', 'a']);
    await view.press('\x1b');
    expect(canceled).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('Markdown and CodeBlock update after mount', async () => {
  const [value, setValue] = createSignal('before');
  const view = await renderSolid(() => <Markdown text={`# ${value()}\n\n\`\`\`ts\n${value()}\n\`\`\``} width={40} />, {
    width: 40,
  });
  try {
    expect(view.frame()).toContain('before');
    setValue('after');
    await view.flush();
    expect(view.frame()).toBe('after\n\nafter');
  } finally {
    await view.unmount();
  }
});

test('styled truncation expands on resize and follows reactive text/colors', async () => {
  const [value, setValue] = createSignal('Alpha '.repeat(18));
  const [color, setColor] = createSignal('#ff0000');
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  const view = await renderSolid(
    () => (
      <Text wrap="truncate-end">
        <Text color={color()}>{value()}</Text>
        <Text color="#00ff00">tail</Text>
      </Text>
    ),
    {width: 40, themeEngine: engine},
  );
  try {
    for (const width of [40, 80, 120, 40]) {
      await view.resize(width);
      const ink = renderInk(
        createElement(
          InkBox,
          {width},
          createElement(
            InkText,
            {wrap: 'truncate-end'},
            createElement(InkText, {color: color()}, value()),
            createElement(InkText, {color: '#00ff00'}, 'tail'),
          ),
        ),
      );
      try {
        await settle();
        expect(view.frame()).toBe(normalize(ink.lastFrame() ?? ''));
      } finally {
        ink.unmount();
      }
    }
    setValue('changed ');
    setColor('#0000ff');
    await view.flush();
    expect(view.frame()).toBe('changed tail');
    const spans = view.captureSpans().lines[0]!.spans;
    expect(spans.find(span => span.text.includes('changed'))?.fg.toInts()).toEqual([0, 0, 255, 255]);
    expect(spans.find(span => span.text.includes('tail'))?.fg.toInts()).toEqual([0, 255, 0, 255]);
  } finally {
    await view.unmount();
  }
});

for (const width of [40, 80, 120])
  test(`compact Panel keeps picker controls visible at ${width} columns`, async () => {
    const options = [
      {id: 'accept', label: 'Accept'},
      {id: 'cancel', label: 'Cancel'},
    ];
    let selected = '';
    const ink = renderInk(
      createElement(
        InkBox,
        {width, flexDirection: 'column'},
        createElement(InkLiveDialog, {
          rows: 8,
          children: createElement(InkPanel, {
            width,
            title: 'Compact panel',
            children: [
              ...Array.from({length: 20}, (_, index) => createElement(InkText, {key: index}, `Body row ${index + 1}`)),
              createElement(InkListPicker, {key: 'picker', items: options, filterable: false, onSelect: () => {}}),
            ],
          }),
        }),
      ),
    );
    const solid = await renderSolid(
      () => (
        <LiveDialog rows={8}>
          <Panel width={width} title="Compact panel">
            <>
              {Array.from({length: 20}, (_, index) => (
                <Text>{`Body row ${index + 1}`}</Text>
              ))}
              <ListPicker items={options} filterable={false} onSelect={item => (selected = item.id)} />
            </>
          </Panel>
        </LiveDialog>
      ),
      {width, rows: 8},
    );
    try {
      await settle();
      expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
      expect(solid.frame()).toContain('❯ Accept');
      expect(solid.frame()).toContain('Esc to close');
      expect(solid.frame()).not.toContain('Body row 20');
      await solid.press('\x1b[B');
      await solid.press('\r');
      expect(selected).toBe('cancel');
    } finally {
      ink.unmount();
      await solid.unmount();
    }
  });

test('compact Panel remeasures controls after filtering and resizing', async () => {
  const terminal = await import('../../ink/hooks/use-terminal-size');
  const size = spyOn(terminal, 'useTerminalSize').mockReturnValue({columns: 80, rows: 12});
  const options = ['Alpha', 'Beta', 'Gamma', 'Delta'].map(label => ({id: label, label}));
  const [rows, setRows] = createSignal(8);
  const inkTree = (height: number) =>
    createElement(
      InkBox,
      {width: 80, flexDirection: 'column'},
      createElement(InkLiveDialog, {
        rows: height,
        children: createElement(InkPanel, {
          width: 80,
          title: 'Compact panel',
          children: [
            createElement(
              InkText,
              {key: 'body'},
              Array.from({length: 20}, (_, index) => `Body ${index + 1}`).join('\n'),
            ),
            createElement(InkListPicker, {key: 'picker', items: options, onSelect: () => {}, hint: false}),
            createElement(InkText, {key: 'footer'}, 'Footer controls'),
          ],
        }),
      }),
    );
  const ink = renderInk(inkTree(8));
  const solid = await renderSolid(
    () => (
      <LiveDialog rows={rows()}>
        <Panel width={80} title="Compact panel">
          <Text>{Array.from({length: 20}, (_, index) => `Body ${index + 1}`).join('\n')}</Text>
          <ListPicker items={options} onSelect={() => {}} hint={false} />
          <Text>Footer controls</Text>
        </Panel>
      </LiveDialog>
    ),
    {width: 80, rows: 12},
  );
  try {
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
    ink.stdin.write('Alpha');
    await solid.press('Alpha');
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
    setRows(12);
    ink.rerender(inkTree(12));
    await solid.flush();
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
    setRows(8);
    ink.rerender(inkTree(8));
    await solid.flush();
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
  } finally {
    size.mockRestore();
    ink.unmount();
    await solid.unmount();
  }
});

test('compact Panel reserves the last child when no control is tagged', async () => {
  const ink = renderInk(
    createElement(InkLiveDialog, {
      rows: 5,
      children: createElement(InkPanel, {
        width: 80,
        title: 'Read only',
        children: [
          createElement(InkText, {key: 'body'}, 'one\ntwo\nthree\nfour\nfive'),
          createElement(InkText, {key: 'footer'}, 'Esc to close'),
          false,
          null,
        ],
      }),
    }),
  );
  const solid = await renderSolid(
    () => (
      <LiveDialog rows={5}>
        <Panel width={80} title="Read only">
          <Text>{'one\ntwo\nthree\nfour\nfive'}</Text>
          <Text>Esc to close</Text>
          {false}
          {null}
        </Panel>
      </LiveDialog>
    ),
    {width: 80, rows: 5},
  );
  try {
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
  } finally {
    ink.unmount();
    await solid.unmount();
  }
});

test('DiffView windowRows preserves the standalone full view independently of explicit offsets', async () => {
  const props = {diff, width: 40, windowRows: true, offset: 2, viewportRows: 1};
  const ink = renderInk(createElement(InkDiffView, props));
  const solid = await renderSolid(() => <DiffView {...props} />, {width: 40});
  try {
    await settle();
    expect(solid.frame()).toBe(normalize(ink.lastFrame() ?? ''));
  } finally {
    ink.unmount();
    await solid.unmount();
  }
});
