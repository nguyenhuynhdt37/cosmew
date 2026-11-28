/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createElement} from 'react';
import type {ToolCall, ToolResult} from '@cosmew/contracts';
import {Box as InkBox, renderToString} from '../../../ink/render';
import {ThemeProvider as InkThemeProvider} from '../../../ink/theme';
import {Transcript as InkTranscript, UserMessage as InkUserMessage} from '../../../ink/features/transcript';
import {ThemeEngine} from '../../../theme/theme';
import {renderSolid} from '../../testing/render-solid';
import {Transcript, UserMessage, type TranscriptItem as Item} from '.';

const normalize = (frame: string) =>
  frame
    .replace(/\x1b\[[\d;]*m/g, '')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();
const result = (call: ToolCall, content: string, extra: Partial<ToolResult> = {}): ToolResult => ({
  callId: call.id,
  name: call.name,
  status: 'ok',
  content,
  ...extra,
});
const readA: ToolCall = {id: 'read-a', name: 'read', input: {path: 'src/first.ts'}};
const readB: ToolCall = {id: 'read-b', name: 'read', input: {path: 'src/second.ts'}};
const edit: ToolCall = {id: 'edit', name: 'edit', input: {path: 'src/example.ts'}};
const editResult = result(
  edit,
  JSON.stringify({
    changes: [
      {
        path: 'src/example.ts',
        action: 'update',
        diff: '@@ -1,2 +1,2 @@\n-const previous = 1;\n+const next = 2;\n unchanged',
      },
    ],
  }),
);
const bash: ToolCall = {id: 'bash', name: 'exec_command', input: {cmd: 'bun run test'}};
const cases: {name: string; items: Item[]; liveRows?: number}[] = [
  {
    name: 'user wrapping and markdown',
    items: [
      {
        id: 'u',
        role: 'user',
        content:
          '/review src/example.ts with `inline code`, Unicode 界 é and enough ordinary words to wrap across narrow terminal rows',
      },
      {
        id: 'a',
        role: 'assistant',
        content:
          'A **strong** answer with `inline code`.\n\n- first finding\n- second finding\n\n```ts\nconst answer = 42;\n```',
        model: 'sample-model',
        startedAt: 1000,
      },
    ],
  },
  {
    name: 'merged successful reads',
    items: [
      {
        id: 'reads',
        role: 'assistant',
        content: 'Checked both files.',
        toolCalls: [readA, readB],
        toolResults: [result(readA, '1\tfirst\n2\tsecond'), result(readB, '1\tother')],
        parts: [
          {kind: 'tools', callIds: [readA.id, readB.id]},
          {kind: 'text', text: 'Checked both files.'},
        ],
      },
    ],
  },
  {
    name: 'edit receipt and numbered diff',
    items: [
      {
        id: 'edit-turn',
        role: 'assistant',
        content: '',
        toolCalls: [edit],
        toolResults: [editResult],
        parts: [{kind: 'tools', callIds: [edit.id]}],
      },
    ],
  },
  {
    name: 'denied shell output',
    items: [
      {
        id: 'denied',
        role: 'assistant',
        content: '',
        toolCalls: [bash],
        toolResults: [result(bash, 'Permission was denied.\nNo command ran.', {status: 'denied', code: 'DENIED'})],
      },
    ],
  },
  {
    name: 'failed shell preview and metadata',
    items: [
      {
        id: 'failed',
        role: 'assistant',
        content: '',
        toolCalls: [bash],
        toolResults: [
          result(bash, 'Exit code: 2\nWall time: 0.01 s\nOutput:\nassertion failed\nexpected 1\nreceived 2', {
            exitCode: 2,
          }),
        ],
      },
    ],
  },
  {
    name: 'hooks and memory citations',
    items: [
      {
        id: 'hooks',
        role: 'assistant',
        content:
          'Before hook. After hook.\n<oai-mem-citation><citation_entries>notes.md:1-3|note=[project convention]</citation_entries></oai-mem-citation>',
        model: 'model-a',
        parts: [
          {kind: 'text', text: 'Before hook. '},
          {
            kind: 'hook',
            event: {type: 'hook.ran', event: 'PostToolUse', name: 'Check', summary: 'Validation complete'},
          },
          {
            kind: 'text',
            text: 'After hook.\n<oai-mem-citation><citation_entries>notes.md:1-3|note=[project convention]</citation_entries></oai-mem-citation>',
          },
        ],
      },
    ],
  },
  {
    name: 'interruption and finished duration',
    items: [
      {
        id: 'partial',
        role: 'assistant',
        content: 'Partial answer retained.',
        interrupted: true,
        durationMs: 8000,
        startedAt: 1000,
        finishedAt: 9000,
        streaming: false,
      },
      {
        id: 'finished',
        role: 'assistant',
        content: 'Completed answer.',
        durationMs: 12000,
        startedAt: 10000,
        finishedAt: 22000,
        streaming: false,
      },
    ],
  },
  {
    name: 'live reasoning and viewport tail',
    liveRows: 3,
    items: [
      {
        id: 'streaming',
        role: 'assistant',
        content: Array.from(
          {length: 12},
          (_, index) => `Answer row ${index + 1}: enough text to exercise the controlled live tail.`,
        ).join('\n'),
        reasoning: 'Thinking through the problem.',
        streaming: true,
        startedAt: 1000,
        model: 'stream-model',
      },
    ],
  },
];

for (const width of [40, 80, 120]) {
  for (const detailed of [false, true]) {
    for (const fixture of cases) {
      test(`${fixture.name}: ${detailed ? 'detailed' : 'compact'} Ink/Solid frames at ${width} columns`, async () => {
        const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
        const props = {
          items: fixture.items,
          width,
          detailed,
          bounded: true,
          animate: false,
          showSpinner: false,
          liveRows: fixture.liveRows,
          model: 'fallback-model',
          formatTime: () => '11:00 PM',
        };
        const ink = renderToString(
          createElement(InkThemeProvider, {
            engine: themeEngine,
            children: createElement(InkBox, {width, flexDirection: 'column'}, createElement(InkTranscript, props)),
          }),
          {columns: width},
        );
        const solid = await renderSolid(() => <Transcript {...props} />, {width, rows: 200, themeEngine});
        try {
          expect(normalize(solid.frame())).toBe(normalize(ink));
        } finally {
          await solid.unmount();
        }
      });
    }
  }
  test(`queued user wrapping has equivalent Ink/Solid text at ${width} columns`, async () => {
    const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    const props = {
      text: 'Queued prompt with Unicode 界 and `inline code` plus enough ordinary words to wrap. '.repeat(2),
      queued: true,
      width,
    };
    const ink = renderToString(
      createElement(InkThemeProvider, {
        engine: themeEngine,
        children: createElement(InkBox, {width}, createElement(InkUserMessage, props)),
      }),
      {columns: width},
    );
    const solid = await renderSolid(() => <UserMessage {...props} />, {width, themeEngine});
    try {
      expect(normalize(solid.frame())).toBe(normalize(ink));
    } finally {
      await solid.unmount();
    }
  });
}

for (const dark of [false, true]) {
  test(`native transcript color spans retain user and diff backgrounds in ${dark ? 'dark' : 'light'} mode`, async () => {
    const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: dark});
    const view = await renderSolid(
      () => (
        <Transcript
          bounded
          width={40}
          animate={false}
          items={[
            {id: 'user', role: 'user', content: 'hi'},
            {
              id: 'edit',
              role: 'assistant',
              content: '',
              toolCalls: [edit],
              toolResults: [editResult],
              parts: [{kind: 'tools', callIds: [edit.id]}],
            },
          ]}
        />
      ),
      {width: 40, themeEngine},
    );
    try {
      const rows = view.captureSpans().lines;
      const user = rows.find(row => row.spans.some(span => span.text.includes('hi')))!;
      expect(user).toBeDefined();
      const userColor = dark ? [53, 57, 64, 255] : [242, 243, 243, 255];
      expect(user.spans.map(span => span.text).join('')).toHaveLength(40);
      expect(user.spans.every(span => JSON.stringify(span.bg.toInts()) === JSON.stringify(userColor))).toBe(true);
      const removed = rows.find(row => row.spans.some(span => span.text.includes('previous')))!;
      const added = rows.find(row => row.spans.some(span => span.text.includes('next')))!;
      const removedColor = dark ? [66, 59, 60, 255] : [232, 225, 226, 255];
      const addedColor = dark ? [58, 64, 59, 255] : [224, 228, 225, 255];
      expect(
        removed.spans.some(
          span => span.text.includes('previous') && JSON.stringify(span.bg.toInts()) === JSON.stringify(removedColor),
        ),
      ).toBe(true);
      expect(
        added.spans.some(
          span => span.text.includes('next') && JSON.stringify(span.bg.toInts()) === JSON.stringify(addedColor),
        ),
      ).toBe(true);
    } finally {
      await view.unmount();
    }
  });
  test(`native outcome dots distinguish success and error in ${dark ? 'dark' : 'light'} mode`, async () => {
    const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: dark});
    const view = await renderSolid(
      () => (
        <Transcript
          bounded
          detailed
          width={80}
          animate={false}
          items={[
            {id: 'ok', role: 'assistant', content: '', toolCalls: [readA], toolResults: [result(readA, '1\tline')]},
            {
              id: 'error',
              role: 'assistant',
              content: '',
              toolCalls: [readB],
              toolResults: [result(readB, 'failed', {status: 'error'})],
            },
          ]}
        />
      ),
      {width: 80, themeEngine},
    );
    try {
      const rgb = (hex: string): [number, number, number, number] => [
        parseInt(hex.slice(1, 3), 16),
        parseInt(hex.slice(3, 5), 16),
        parseInt(hex.slice(5, 7), 16),
        255,
      ];
      const dots = view
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .filter(span => span.text === '⏺ ');
      expect(dots.map(span => span.fg.toInts())).toEqual([
        rgb(themeEngine.getActiveTokens().success),
        rgb(themeEngine.getActiveTokens().error),
      ]);
      expect(dots[0]!.fg.toInts()).not.toEqual(dots[1]!.fg.toInts());
    } finally {
      await view.unmount();
    }
  });
}
