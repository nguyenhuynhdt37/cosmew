/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import type {ToolCall, ToolResult} from '@cosmew/contracts';
import {renderTranscript, settle} from '../../testing/feature-harnesses/transcript-render';
import {cleanupTranscript} from '../../testing/feature-harnesses/transcript-render';
afterEach(cleanupTranscript);
import {Spinner, SPINNER_FRAMES, FUTRYN_VERBS, spinnerTokens} from '../../ui/feedback/spinner';
import {parseShellEnvelope, resolveToolStatus, toolDetailSections, toolDisplay} from './tool-display';
import {reduceTranscript} from './state/reducer';
import {Transcript} from './main';
import {TranscriptItem} from './item/main';
import {ThemeEngine} from '../../theme/engine';
import {renderSolid} from '../../testing/render-solid';
import {createClientFixture} from '../../testing/client-fixture';
import {RGBA} from '@opentui/core';

const result = (name: string, content: string): ToolResult => ({callId: 'x', name, status: 'ok', content});
const call = (name: string, input: unknown): ToolCall => ({id: 'x', name, input});

test('Vietnamese transcript translates tool chrome while preserving the command, path, and stdout', async () => {
  const {client} = createClientFixture();
  client.updateUserPreferences({uiLanguage: 'vi'});
  const shell = call('exec_command', {cmd: 'printf Done', workdir: '/fixture/build'});
  const receipt = {...result(shell.name, 'Done'), exitCode: 0};
  const view = await renderSolid(
    () => (
      <TranscriptItem
        width={80}
        detailed
        item={{id: 'vi', role: 'assistant', content: '', toolCalls: [shell], toolResults: [receipt]}}
      />
    ),
    {client, width: 80, rows: 20},
  );
  try {
    expect(view.frame()).toContain('Lệnh: printf Done');
    expect(view.frame()).toContain('Thư mục: /fixture/build');
    expect(view.frame()).toContain('Mã thoát 0');
    expect(view.frame()).toMatch(/Đầu ra:\s*\n[^\n]*\bDone\b/);
  } finally {
    await view.unmount();
  }
});
for (const [name, input, title] of [
  ['read', {path: 'a'}, 'Read(a)'],
  ['glob', {pattern: '*.ts'}, 'Search(pattern: "*.ts", path: ".")'],
  ['grep', {pattern: 'x', path: 'src'}, 'Search(pattern: "x", path: "src")'],
  ['edit', {path: 'a'}, 'Update(a)'],
  ['apply_patch', {patch: '*** Update File: a'}, 'Update(a)'],
  ['write', {path: 'a'}, 'Write(a)'],
  ['exec_command', {cmd: 'pwd'}, 'Bash(pwd)'],
  ['write_stdin', {chars: 'x'}, 'Bash(stdin)'],
  ['web_fetch', {url: 'https://example.com'}, 'Fetch(https://example.com)'],
  ['web_search', {query: 'q'}, 'Web Search("q")'],
  ['agent', {description: 'inspect'}, 'Task(inspect)'],
  ['update_plan', {plan: []}, 'Update Todos'],
  ['lsp', {operation: 'hover'}, 'LSP(hover)'],
  ['skill', {name: 'review'}, 'Skill(review)'],
] as const)
  test(`${name} maps to its display name without changing its tool identity`, () => {
    const value = call(name, input);
    expect(toolDisplay(value).title).toBe(title);
    expect(value.name).toBe(name);
  });
test('read and search summaries count returned evidence, exclude metadata and context', () => {
  expect(toolDisplay(call('read', {path: 'a'}), result('read', ' 7\tfoo\n 8\tbar\n\n[50 lines total]')).lines).toEqual([
    'Read 2 lines (ctrl+o to expand)',
  ]);
  expect(toolDisplay(call('glob', {}), result('glob', 'a\nb\n\n[showing 2 of 50 files]')).lines[0]).toContain(
    'Found 2 files',
  );
  expect(toolDisplay(call('grep', {}), result('grep', 'a:2:match\na-3-context\n--\nb:4:match')).lines[0]).toContain(
    'Found 2 lines',
  );
  expect(toolDisplay(call('grep', {}), result('grep', 'No matches.')).lines[0]).toContain('Found 0 lines');
});
test('only confirmed receipts summarize edits; writes count complete written content', () => {
  const receipt = result(
    'edit',
    JSON.stringify({changes: [{path: 'a', action: 'update', diff: '@@ -1,1 +1,2 @@\n-old\n+new\n+next'}]}),
  );
  expect(toolDisplay(call('edit', {path: 'a'}), receipt).lines).toEqual(['Added 2 lines, removed 1 line']);
  const created = result(
    'write',
    JSON.stringify({changes: [{path: 'a', action: 'add', diff: '@@ -0,0 +1,2 @@\n+new\n+next'}]}),
  );
  expect(toolDisplay(call('write', {path: 'a', content: 'new\nnext\n'}), created).lines).toEqual([
    'Wrote 2 lines to a',
  ]);
  expect(toolDisplay(call('edit', {path: 'a'}), {...receipt, status: 'denied'}).lines.join('\n')).not.toContain(
    'Updated a',
  );
});
test('Bash preview retains first four lines and expansion preserves all output', () => {
  const output = result('exec_command', '1\n2\n3\n4\n5\n6');
  expect(toolDisplay(call('exec_command', {}), output).lines).toEqual([
    '1',
    '2',
    '3',
    '4',
    '… +2 lines (ctrl+o to expand)',
  ]);
  expect(toolDisplay(call('exec_command', {}), output, false, true).lines.join('\n')).toBe(output.content);
});
test('denied, failed exit, continuing session and missing results stay distinct', () => {
  const c = call('exec_command', {}),
    r = result('exec_command', 'failed');
  expect(toolDisplay(c, {...r, status: 'denied'})).toMatchObject({
    status: 'denied',
    lines: ['Bash denied', 'failed'],
  });
  expect(toolDisplay(c, {...r, exitCode: 2})).toMatchObject({status: 'error', lines: ['Error: Exit code 2', 'failed']});
  expect(toolDisplay(c, {...r, sessionId: 'session'}).status).toBe('running');
  expect(toolDisplay(c, undefined, false).status).toBe('stopped');
  expect(toolDisplay(c, undefined, true).status).toBe('running');
});
test('spinner uses specified cycle and real usage only, unknown output tokens are omitted', async () => {
  expect(SPINNER_FRAMES.join('')).toBe('·✢✳✶✻✽✻✶✳✢');
  expect(FUTRYN_VERBS.length).toBeGreaterThan(3);
  expect(spinnerTokens(1200)).toBe(' · ↓ 1.2k tokens');
  expect(spinnerTokens(undefined)).toBe('');
  const view = await renderTranscript(() => (
    <Spinner verb="Crafting" elapsedMs={12000} tokens={1200} animate={false} />
  ));
  await settle();
  expect(view.lastFrame()).toContain('(12s · ↓ 1.2k tokens)');
  let state = reduceTranscript({items: []}, {type: 'begin', id: 'a', prompt: 'x', now: 0});
  state = reduceTranscript(state, {type: 'event', event: {type: 'textDelta', text: 'many words'}, now: 1});
  expect(state.items.at(-1)?.usage).toBeUndefined();
  await view.rerender(() => <TranscriptItem item={state.items.at(-1)!} animate={false} />);
  await settle();
  expect(view.lastFrame()).not.toContain('tokens');
  state = reduceTranscript(state, {
    type: 'event',
    event: {type: 'usage', usage: {inputTokens: 5000, outputTokens: 1200, costUSD: null}},
    now: 2,
  });
  await view.rerender(() => <TranscriptItem item={state.items.at(-1)!} animate={false} />);
  await settle();
  expect(view.lastFrame()).toContain('↓ 1.2k tokens');
});

test('Update Todos renders acknowledged checklist and never renders denied proposals as applied', async () => {
  const c = call('update_plan', {
    plan: [
      {step: 'Read', status: 'completed'},
      {step: 'Code', status: 'in_progress'},
      {step: 'Test', status: 'pending'},
    ],
  });
  const item = {
    id: 't',
    role: 'assistant' as const,
    content: '',
    toolCalls: [c],
    toolResults: [result(c.name, 'Plan updated')],
  };
  const view = await renderTranscript(() => <TranscriptItem item={item} />);
  await settle();
  expect(view.lastFrame()).toContain('⏺ Update Todos');
  expect(view.lastFrame()).toContain('☒ Read');
  expect(view.lastFrame()).toContain('☐ Code');
  expect(view.lastFrame()).toContain('☐ Test');
  await view.rerender(() => (
    <TranscriptItem item={{...item, toolResults: [{...result(c.name, 'refused'), status: 'denied'}]}} />
  ));
  await settle();
  expect(view.lastFrame()).toContain('Update Todos denied');
  expect(view.lastFrame()).not.toContain('☒ Read');
});

test('Update Todos settles trailing in_progress step on a cleanly completed turn when no pending steps remain', async () => {
  const planCall = {
    ...call('update_plan', {
      plan: [
        {step: 'Step 1 diagrams', status: 'completed'},
        {step: 'Write final v10.docx and v10_ban_in.pdf outputs', status: 'in_progress'},
      ],
    }),
    id: 'c-plan',
  };
  const readCall = {...call('read', {path: 'v10.docx'}), id: 'c-read'};
  const finishedItem = {
    id: 'settled-turn',
    role: 'assistant' as const,
    content: 'All outputs written.',
    streaming: false,
    toolCalls: [planCall, readCall],
    toolResults: [
      {...result(planCall.name, 'Plan updated'), callId: planCall.id},
      {...result(readCall.name, 'ok'), callId: readCall.id},
    ],
  };
  const view = await renderTranscript(() => <TranscriptItem item={finishedItem} />);
  await settle();
  expect(view.lastFrame()).toContain('☒ Step 1 diagrams');
  expect(view.lastFrame()).toContain('☒ Write final v10.docx and v10_ban_in.pdf outputs');
  expect(view.lastFrame()).not.toContain('☐ Write final v10.docx and v10_ban_in.pdf outputs');

  // Nếu turn bị interrupted hoặc tool phía sau thất bại thì không được đánh dấu completed giả
  await view.rerender(() => <TranscriptItem item={{...finishedItem, interrupted: true}} />);
  await settle();
  expect(view.lastFrame()).toContain('☐ Write final v10.docx and v10_ban_in.pdf outputs');
});

test('terminal control bytes in titles and tool output are sanitized before Ink rendering', async () => {
  const c = call('read', {path: 'a\x1b]52;c;payload\x07'});
  const view = await renderTranscript(() => (
    <TranscriptItem
      detailed
      item={{id: 'a', role: 'assistant', content: '', toolCalls: [c], toolResults: [result('read', 'line\x1b[2J')]}}
    />
  ));
  await settle();
  expect(view.lastFrame()).toContain('Read(a)');
  expect(view.lastFrame()).not.toContain('payload');
  expect(view.lastFrame()).not.toContain('\x1b');
});

test('system-revoked approvals are distinguished from user denial in tool output', () => {
  const c = call('write', {path: 'a.ts'});
  const r = {
    ...result('write', 'Permissions changed while approval was pending. No changes were made; request approval again.'),
    status: 'denied' as const,
    code: 'APPROVAL_REVOKED',
  };
  const display = toolDisplay(c, r);
  expect(display.lines[0]).toBe('Write needs a new approval');
  expect(display.lines.join('\n')).not.toContain('User rejected');
  expect(display.lines.join('\n')).toContain('No changes were made');
  expect(toolDisplay(c, {...r, code: 'DENIED'}).lines[0]).toBe('Write denied');
});

test('toolDetailSections extracts command, cwd, exit code, duration and output from shell envelopes', () => {
  const cmdCall = call('exec_command', {cmd: 'bun test apps/tui', workdir: 'apps/tui'});
  const ok = toolDetailSections(
    cmdCall,
    {
      callId: 'x',
      name: 'exec_command',
      status: 'ok',
      exitCode: 0,
      content:
        'Exit code: 0\nWall time: 0.14 s\nLeader exit: exited.\nOutput capture: confirmed.\nOutput:\npass 1\npass 2',
    },
    false,
  );
  expect(ok).toEqual({
    command: 'bun test apps/tui',
    cwd: 'apps/tui',
    exitLabel: 'Exit 0',
    exitError: false,
    duration: '0.14 s',
    notes: [],
    outputHeading: 'Output:',
    outputLines: ['pass 1', 'pass 2'],
  });
  const failed = toolDetailSections(
    cmdCall,
    {
      callId: 'x',
      name: 'exec_command',
      status: 'ok',
      exitCode: 2,
      durationMs: 320,
      content: 'assertion failed\nexpected 1',
    },
    false,
  );
  expect(failed).toMatchObject({
    command: 'bun test apps/tui',
    cwd: 'apps/tui',
    exitLabel: 'Exit 2',
    exitError: true,
    duration: '320ms',
    outputHeading: 'Output:',
    outputLines: ['assertion failed', 'expected 1'],
  });
});

for (const [width, rows] of [
  [40, 15],
  [80, 24],
  [120, 40],
] as const) {
  test(`U3 Ctrl+O detailed view shows structured shell sections and aligned timestamps at ${width}x${rows}`, async () => {
    const bash = call('exec_command', {cmd: 'bun test apps/tui', workdir: 'apps/tui'});
    const output = Array.from({length: 18}, (_, i) => `row-${i + 1}`).join('\n');
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await theme.setTheme('dark');
    const view = await renderSolid(
      () => (
        <Transcript
          bounded
          detailed
          width={width}
          animate={false}
          showSpinner={false}
          formatTime={() => '10:00 AM'}
          items={[
            {
              id: 'turn-1',
              role: 'assistant',
              content: 'Check failed.',
              model: 'very-long-model-identifier-for-alignment-check',
              toolCalls: [bash],
              toolResults: [
                {
                  callId: bash.id,
                  name: bash.name,
                  status: 'ok',
                  exitCode: 2,
                  content: `Exit code: 2\nWall time: 0.14 s\nOutput:\n${output}`,
                },
              ],
              parts: [
                {kind: 'tools', callIds: [bash.id]},
                {kind: 'text', text: 'Check failed.', at: 1},
              ],
            },
          ]}
        />
      ),
      {width, rows: Math.max(rows, 28), themeEngine: theme},
    );
    try {
      const frame = view.frame();
      expect(frame).toContain('Command: bun test apps/tui');
      expect(frame).toContain('Cwd: apps/tui');
      expect(frame).toContain('Exit 2 · 0.14 s');
      expect(frame).toContain('Output:');
      expect(frame).toContain('row-1');
      expect(frame).toContain('… +6 lines');
      expect(frame).toContain('row-18');
      const stampLine = frame.split('\n').find(line => line.includes('10:00 AM'))!;
      expect(stampLine).toBeDefined();
      expect(Bun.stringWidth(stampLine.trimEnd())).toBe(width - 1);
      const exitSpan = view
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .find(span => span.text.includes('Exit 2'));
      expect(exitSpan?.fg.equals(RGBA.fromHex(theme.getActiveTokens().error))).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  test(`U3 transcript hierarchy styles turn and summary errors with the error role at ${width}x${rows}`, async () => {
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await theme.setTheme('dark');
    const failedCall = call('exec_command', {cmd: 'false'});
    const view = await renderSolid(
      () => (
        <Transcript
          bounded
          width={width}
          animate={false}
          showSpinner={false}
          formatTime={() => '10:00 AM'}
          items={[
            {id: 'u', role: 'user', content: 'Run check'},
            {
              id: 'a',
              role: 'assistant',
              content: 'Partial note.',
              toolCalls: [failedCall],
              toolResults: [{callId: failedCall.id, name: failedCall.name, status: 'ok', exitCode: 1, content: ''}],
              parts: [
                {kind: 'tools', callIds: [failedCall.id]},
                {kind: 'text', text: 'Partial note.'},
              ],
              errorText:
                'Provider rate limit reached.\nWait 3 s, then Up and Enter to retry.\nRequest failed [RATE_LIMIT].',
            },
          ]}
        />
      ),
      {width, rows: Math.max(rows, 20), themeEngine: theme},
    );
    try {
      const frame = view.frame();
      expect(frame).toContain('❯ Run check');
      expect(frame).toContain('Ran 1 shell command · 1 failed');
      expect(frame).toContain('✕ Provider rate limit reached.');
      expect(frame).toContain('Request failed [RATE_LIMIT].');
      const spans = view.captureSpans().lines.flatMap(line => line.spans);
      const errColor = RGBA.fromHex(theme.getActiveTokens().error);
      expect(spans.some(span => span.text.includes('failed') && span.fg.equals(errColor))).toBe(true);
      expect(spans.some(span => span.text.includes('✕') && span.fg.equals(errColor))).toBe(true);
      expect(spans.some(span => span.text.includes('Provider rate') && span.fg.equals(errColor))).toBe(true);
    } finally {
      await view.unmount();
    }
  });
}

test('MCP tool calls format mcp__<server>__<tool> as MCP(server · tool) while preserving call.name', async () => {
  const mcpCall = call('mcp__github__search_issues', {query: 'bug'});
  const display = toolDisplay(mcpCall, result(mcpCall.name, 'Found 2 issues'));
  expect(display.title).toBe('MCP(github · search_issues)');
  expect(mcpCall.name).toBe('mcp__github__search_issues');
  expect(toolDisplay(mcpCall, {...result(mcpCall.name, 'refused'), status: 'denied'}).lines[0]).toBe(
    'MCP(github · search_issues) denied',
  );

  const view = await renderTranscript(() => (
    <TranscriptItem
      width={80}
      item={{
        id: 'mcp-turn',
        role: 'assistant',
        content: '',
        toolCalls: [mcpCall],
        toolResults: [result(mcpCall.name, 'Found 2 issues')],
      }}
    />
  ));
  await settle();
  expect(view.lastFrame()).toContain('⏺ MCP(github · search_issues)');
  expect(view.lastFrame()).not.toContain('mcp__github__search_issues');
});

test('turn duration formats sub-second non-zero durations as <1s while keeping 0s and >=1s intact', async () => {
  const view = await renderTranscript(() => (
    <Transcript
      bounded
      width={80}
      animate={false}
      formatTime={() => '11:00 PM'}
      items={[
        {id: 'subsec', role: 'assistant', content: 'Fast.', startedAt: 1000, durationMs: 420, finishedAt: 1420},
        {id: 'zero', role: 'assistant', content: 'Zero.', startedAt: 2000, durationMs: 0, finishedAt: 2000},
        {id: 'normal', role: 'assistant', content: 'Normal.', startedAt: 3000, durationMs: 1400, finishedAt: 4400},
      ]}
    />
  ));
  await settle();
  const frame = view.lastFrame()!;
  expect(frame).toContain('for <1s · done 11:00 PM');
  expect(frame).toContain('for 0s · done 11:00 PM');
  expect(frame).toContain('for 1s · done 11:00 PM');
});

test('compact toolDisplay and expanded toolDetailSections parse all shell envelopes consistently', () => {
  const cmd = call('exec_command', {cmd: 'bun test'});
  const cases: {
    name: string;
    result: ToolResult;
    expectedEnvelope: boolean;
    expectedOutput: string[];
    expectedCompactFirstLine: string;
  }[] = [
    {
      name: 'full dispatcher envelope',
      result: {
        callId: '1',
        name: 'exec_command',
        status: 'ok',
        exitCode: 0,
        content:
          'Exit code: 0\nWall time: 0.14 s\nLeader exit: exited.\nDescendant termination: confirmed.\nOutput capture: confirmed.\nOutput:\nline 1\nline 2',
      },
      expectedEnvelope: true,
      expectedOutput: ['line 1', 'line 2'],
      expectedCompactFirstLine: 'line 1',
    },
    {
      name: 'minimal exit + wall time envelope without Output capture line',
      result: {
        callId: '2',
        name: 'exec_command',
        status: 'ok',
        exitCode: 2,
        content: 'Exit code: 2\nWall time: 0.01 s\nOutput:\nassertion failed\nexpected 1',
      },
      expectedEnvelope: true,
      expectedOutput: ['assertion failed', 'expected 1'],
      expectedCompactFirstLine: 'Error: Exit code 2',
    },
    {
      name: 'timeout envelope with partial output heading',
      result: {
        callId: '3',
        name: 'exec_command',
        status: 'error',
        content:
          'Timed out after 5000 ms; termination requested.\nWall time: 5.00 s\nOutput (capture ended before EOF):\npartial row',
      },
      expectedEnvelope: true,
      expectedOutput: ['partial row'],
      expectedCompactFirstLine: 'Error: Timed out after 5000 ms; termination requested.',
    },
    {
      name: 'running session envelope',
      result: {
        callId: '4',
        name: 'exec_command',
        status: 'ok',
        sessionId: 'sess-1',
        content: 'Running session: sess-1. Poll or send input with write_stdin.\nWall time: 0.25 s\nOutput:\nbooting',
      },
      expectedEnvelope: true,
      expectedOutput: ['booting'],
      expectedCompactFirstLine: 'booting',
    },
    {
      name: 'program output containing fake Wall time and Output capture metadata is NOT stripped',
      result: {
        callId: '5',
        name: 'exec_command',
        status: 'ok',
        exitCode: 0,
        content: 'Program banner\nWall time: 9.99 s\nOutput capture: confirmed.\nOutput:\nreal line',
      },
      expectedEnvelope: false,
      expectedOutput: ['Program banner', 'Wall time: 9.99 s', 'Output capture: confirmed.', 'Output:', 'real line'],
      expectedCompactFirstLine: 'Program banner',
    },
  ];

  for (const item of cases) {
    const raw = item.result.content.split('\n');
    const parsed = parseShellEnvelope(raw);
    expect(parsed.isEnvelope, item.name).toBe(item.expectedEnvelope);
    expect(parsed.outputLines, item.name).toEqual(item.expectedOutput);

    const compact = toolDisplay(cmd, item.result, false, false);
    const expanded = toolDetailSections(cmd, item.result, false);
    expect(expanded.outputLines, item.name).toEqual(item.expectedOutput);
    expect(compact.lines[0], item.name).toBe(item.expectedCompactFirstLine);
    if (item.expectedEnvelope) {
      expect(compact.lines, item.name).not.toContain('Wall time: 0.01 s');
      expect(compact.lines, item.name).not.toContain('Output:');
    } else {
      expect(compact.lines.slice(0, 4), item.name).toEqual(item.expectedOutput.slice(0, 4));
    }
  }

  expect(resolveToolStatus(undefined, true)).toBe('running');
  expect(resolveToolStatus(undefined, false)).toBe('stopped');
  expect(resolveToolStatus(result('read', 'x'), false)).toBe('ok');
  expect(resolveToolStatus({...result('read', 'x'), sessionId: 's'}, false)).toBe('running');
  expect(resolveToolStatus({...result('read', 'x'), status: 'denied'}, false)).toBe('denied');
  expect(resolveToolStatus({...result('read', 'x'), exitCode: 1}, false)).toBe('error');
  expect(resolveToolStatus({...result('read', 'x'), exitCode: null}, false)).toBe('error');
});
