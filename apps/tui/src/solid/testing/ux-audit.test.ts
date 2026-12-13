import {afterAll, beforeAll, expect, spyOn, test} from 'bun:test';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {FutrynError, type ModelEvent, type ScheduledJobEvent} from '@cosmew/contracts';
import {child, session} from '../../core/features/picker/test-fixture';
import {captureBackendExit} from './ux-audit-backend';
import {auditFixture, auditTheme, auditTime, editResult, jobFailed} from './ux-audit-fixture';
import {ENTER, ESC, UP, openSolid, type SolidSession, type SolidSessionOptions} from './solid-session';
import {waitForFrame} from './wait';

const directory = join(import.meta.dir, '../../../../../docs/delivery/tui-v4/ux-audit/frames/u3');
const sizes = [
  [40, 15],
  [80, 24],
  [120, 40],
] as const;
const update = process.env.UPDATE_UX_AUDIT === '1';
const usage = {inputTokens: 143, outputTokens: 52, costUSD: null};

let previousVersionOverride: string | undefined;
let previousVisual: string | undefined;

beforeAll(() => {
  previousVersionOverride = process.env.COSMEW_TUI_VERSION_OVERRIDE;
  previousVisual = process.env.VISUAL;
  process.env.COSMEW_TUI_VERSION_OVERRIDE = '0.2.0';
  process.env.VISUAL = 'code';
});

afterAll(() => {
  if (previousVersionOverride === undefined) delete process.env.COSMEW_TUI_VERSION_OVERRIDE;
  else process.env.COSMEW_TUI_VERSION_OVERRIDE = previousVersionOverride;
  if (previousVisual === undefined) delete process.env.VISUAL;
  else process.env.VISUAL = previousVisual;
});
const panels = [
  ['config', '/config', 'Settings', ['Appearance scope: global', 'Auto-compact', 'ON', 'OFF']],
  ['model', '/model', 'Select model', ['sample-model', 'Sample API', 'Search models', 'effort: default']],
  ['theme', '/theme', 'Sync with system', ['Code colors', 'Auto', 'Enter select', 'Esc cancel']],
  ['permissions', '/permissions', 'Add a new rule…', ['Allow', 'Blocked', 'Enter add rule', 'Esc close']],
  ['mcp', '/mcp', 'catalog', ['Sign in required', 'Search MCP servers']],
  ['agents', '/agents', 'explore', ['AGENT TYPES', 'CHILD RUNS', 'completed']],
  ['tasks', '/tasks', 'Run parser tests', ['done', 'Enter output']],
  ['resume', '/resume', 'Fix parser validation', ['Review test coverage', 'Filter sessions', 'sample-model', 'Ctrl+N']],
  ['memory', '/memory', 'parser-layout', ['Open memory folder', 'Esc']],
  ['skills', '/skills', 'review', ['Enabled', 'Search skills…']],
  ['usage', '/usage', 'Usage', ['No usage yet in this session.', 'Quota not reported', 'Esc to close']],
  [
    'context',
    '/context',
    'Context · estimated usage',
    ['Used ~0 / 100k tokens (0%)', 'Free space', '(80%)', 'Autocompact buffer', '(20%)'],
  ],
  ['status', '/status', 'Workspace:', ['Permissions:', 'Sandbox:', 'OFF', 'Model:', 'sample-model', 'Esc to close']],
  ['diff', '/diff', 'source: Uncommitted', []],
] as const;

type Permission = Parameters<SolidSession['client']['enqueuePermissionRequest']>[0];
const permissions = [
  [
    'bash',
    'Bash command',
    {
      capability: 'process.execute',
      action: 'exec_command',
      target: 'bun test apps/tui',
      review: {cwd: '/fixture'},
      reason: 'Verify the parser tests',
      commandSandbox: 'disabled',
      decisions: ['once', 'session', 'always'],
      alwaysRule: 'Bash(bun test apps/tui)',
    },
  ],
  [
    'edit',
    'Edit file',
    {
      capability: 'fs.write',
      action: 'edit',
      target: 'src/parser.ts',
      reason: 'Update the parser limit',
      diffPreview: '--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -7,1 +7,1 @@\n-const limit = 3;\n+const limit = 5;',
    },
  ],
  [
    'web',
    'Fetch',
    {
      capability: 'network.connect',
      action: 'web_fetch',
      target: 'https://example.test/parser/reference',
      reason: 'Review public parser documentation',
      decisions: ['once', 'session', 'always'],
      alwaysRule: 'WebFetch(domain:example.test)',
    },
  ],
  [
    'mcp',
    'MCP tool',
    {
      capability: 'mcp.call',
      action: 'mcp__catalog__search',
      target: 'mcp__catalog__search',
      review: {arguments: '{\n  "query": "parser"\n}'},
      reason: 'Search the documentation catalog',
    },
  ],
  [
    'outside-workspace',
    'Read file',
    {
      capability: 'fs.read',
      action: 'read',
      target: '/external/shared/parser-options.ts',
      reason: 'Read a file outside the working directories',
      riskLevel: 'high',
    },
  ],
  [
    'outside-cwd',
    'Bash command',
    {
      capability: 'process.execute',
      action: 'exec_command (outside the working directories)',
      target: 'pwd',
      reason: 'Run from /external/shared',
      review: {cwd: '/external/shared', outsideWorkspace: true},
      commandSandbox: 'disabled',
      decisions: ['once'],
    },
  ],
  [
    'sandbox-escape',
    'NO SANDBOX',
    {
      capability: 'process.execute',
      action: 'exec_command · NO SANDBOX',
      target: 'bun test apps/tui',
      reason: 'Run without the sandbox.',
      review: {cwd: '/fixture', justification: 'Run a host-only diagnostic'},
      riskLevel: 'high',
      commandSandbox: 'escape',
      decisions: ['once', 'session'],
    },
  ],
  [
    'write',
    'Create file',
    {
      capability: 'fs.write',
      action: 'write',
      target: 'src/parser-fixture.ts',
      diffPreview: '--- /dev/null\n+++ b/src/parser-fixture.ts\n@@ -0,0 +1 @@\n+export const max = 5;',
      reason: 'Add a fixture',
      decisions: ['once'],
    },
  ],
  [
    'patch',
    'Edit file',
    {
      capability: 'fs.write',
      action: 'apply_patch',
      target: 'src/parser.ts',
      diffPreview: '--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -1 +1 @@\n-old limit\n+new limit',
      reason: 'Apply a verified patch',
    },
  ],
  [
    'outside-edit',
    'Outside working directories',
    {
      capability: 'fs.write',
      action: 'edit',
      target: '/external/very-long-directory/shared/parser-options.ts',
      review: {outsideWorkspace: true},
      diffPreview: '--- a/parser-options.ts\n+++ b/parser-options.ts\n@@ -1 +1 @@\n-old limit\n+new limit',
      reason: 'Access outside the working directories needs approval',
    },
  ],
  [
    'web-search',
    'Web Search',
    {
      capability: 'network.search',
      action: 'Search the public web',
      target: 'https://search.example.test',
      review: {arguments: 'parser validation'},
      reason: 'Sends the query to the search provider.',
    },
  ],
  [
    'network-domain',
    'Network access',
    {
      capability: 'network.connect',
      action: 'Allow network access to net.example.test',
      target: 'net.example.test:443',
      reason: 'A sandboxed command is connecting to this host.',
      decisions: ['once', 'session', 'always'],
      alwaysRule: 'domain:net.example.test',
    },
  ],
  [
    'excluded',
    'NO SANDBOX',
    {
      capability: 'process.execute',
      action: 'exec_command',
      target: 'git status',
      review: {cwd: '/fixture'},
      reason: 'Matches sandbox.excludedCommands.',
      commandSandbox: 'excluded',
      decisions: ['once', 'session', 'always'],
      alwaysRule: 'Bash(git status)',
    },
  ],
  [
    'settings-trust',
    'Trust settings',
    {
      capability: 'settings.trust',
      action: 'Trust repository local settings',
      target: '/fixture/.cosmew/settings.local.json',
      reason: 'This file would allow WebSearch. A change in content requires a fresh approval.',
      review: {arguments: 'allow WebSearch\nadd working directory /fixture/tools'},
      decisions: ['session', 'always'],
    },
  ],
] satisfies readonly (readonly [string, string, Permission])[];

const subjects: Record<string, readonly string[]> = {
  bash: ['Sandbox off', 'bun test apps/tui', 'Cwd: /fixture'],
  edit: ['src/parser.ts', '7 -const limit = 3;', '7 +const limit = 5;'],
  web: ['https://example.test/parser/reference', 'WebFetch(domain:example.test)'],
  mcp: ['Server: catalog', 'Tool: search', '"query": "parser"'],
  'outside-workspace': ['Outside working directories', 'parser-options.ts'],
  'outside-cwd': ['Outside working directories', 'pwd', 'Cwd: /external/shared'],
  'sandbox-escape': ['Full user permissions', 'bun test apps/tui', 'Run a host-only diagnostic'],
  write: ['parser-fixture.ts', 'export const max = 5;'],
  patch: ['src/parser.ts', '-old limit', '+new limit'],
  'outside-edit': ['Outside working directories', 'parser-options.ts', '-old limit', '+new limit'],
  'web-search': ['https://search.example.test', 'Query: parser validation'],
  'network-domain': ['net.example.test:443'],
  excluded: ['Full user permissions', 'git status', 'Reason: sandbox.excludedCommands'],
  'settings-trust': ['settings.local.json', 'allow WebSearch'],
};

for (const [width, rows] of sizes) {
  const dimensions = `${width}x${rows}`;
  async function frame(name: string, plain: string) {
    expect(plain).not.toContain('\x1b');
    expect(plain.split('\n').length).toBeLessThanOrEqual(rows);
    for (const line of plain.split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
    const path = join(directory, `${name}-${dimensions}.txt`);
    // Keep timestamp labels and platform-specific Alt/Option modifier names stable across CI hosts.
    const normalizedPlain = process.platform === 'darwin' ? plain : plain.replace(/\balt\+([pv])\b/g, 'opt+$1');
    const text =
      normalizedPlain
        .replace(/^( +)(\d{1,2}:\d{2} [AP]M)(?= sample-model\b)/gm, (_, indent: string, time: string) =>
          '10:00 AM'.padStart(indent.length + time.length),
        )
        .replace(/(?<= · done )(\d{1,2}:\d{2} [AP]M)( +)(?=│)/g, (_, time: string, gap: string) =>
          '10:00 AM'.padEnd(time.length + gap.length),
        )
        .replace(/( +)(just now|\d+[mhd] ago)(?= · \d+m {2}│)/g, (_, gap: string, age: string) =>
          '1d ago'.padStart(gap.length + age.length),
        )
        .replace(/(?<= · done )\d{1,2}:\d{2} [AP]M$/gm, '10:00 AM') + '\n';
    if (update) {
      await mkdir(directory, {recursive: true});
      await writeFile(path, text);
    }
    expect(text, path).toBe(await readFile(path, 'utf8'));
  }

  async function capture(ui: SolidSession, name: string, ready: string | RegExp) {
    let plain: string;
    try {
      plain = await waitForFrame({lastFrame: ui.frame}, value =>
        typeof ready === 'string' ? value.includes(ready) : ready.test(value),
      );
    } catch (error) {
      throw new Error(`Could not capture ${name}-${dimensions} (${ready})`, {cause: error});
    }
    await frame(name, plain);
    return plain;
  }

  async function withShell(
    run: (ui: SolidSession) => Promise<void>,
    fixture = auditFixture(),
    options: Pick<SolidSessionOptions, 'consent' | 'skipOnboarding'> = {},
  ) {
    const ui = await openSolid(fixture.client, {
      width,
      rows,
      planEditorLabel: 'vi',
      themeEngine: await auditTheme(fixture.client),
      ...options,
    });
    try {
      await run(ui);
    } finally {
      await ui.close();
    }
  }

  test(`UX audit first run and composer at ${dimensions}`, async () => {
    const fixedClock = spyOn(Date, 'now').mockReturnValue(Date.parse(auditTime) + 9 * 24 * 60 * 60 * 1000);
    try {
      await withShell(
        async ui => {
          const language = await capture(ui, 'onboarding-language', 'Language / Ngôn ngữ');
          expect(language).toContain('Step 1 of 5');
          expect(language).toContain('Tiếng Việt');
          await ui.press(ENTER);
          const theme = await capture(ui, 'onboarding-theme', 'Choose a theme');
          expect(theme).toContain('Step 2 of 5');
          expect(theme).toContain('Enter select · s skip');
          expect(theme).toContain('Esc back');
          expect(theme).toContain('run /theme');
          await ui.press(ENTER);
          const auth = await capture(ui, 'onboarding-auth', 'Skip for now');
          for (const text of ['Step 3 of 5', 'Search providers', 'Skip for now', 'Enter to select'])
            expect(auth).toContain(text);
          await ui.press(ENTER);
          const security = await capture(ui, 'onboarding-security', 'Security notes');
          for (const text of ['Step 4 of 5', 'Cosmew can make mistakes.', 'Enter to continue'])
            expect(security).toContain(text);
          await ui.press(ENTER);
          const gate = await capture(ui, 'startup-gate', 'Accessing workspace:');
          for (const text of [
            'Step 5 of 5',
            '/fixture',
            'read, edit, and run files',
            'Trust grants no tool permissions.',
            '❯ No, exit',
            'Yes, I trust this folder',
          ]) {
            expect(gate).toContain(text);
          }
          await ui.press(UP);
          await ui.press(ENTER);
          const welcome = await capture(ui, 'welcome', 'No account connected');
          expect(welcome).toContain('/login to connect an account');
        },
        auditFixture({}, true),
        {consent: false, skipOnboarding: false},
      );
      await withShell(async ui => {
        const empty = await capture(ui, 'empty-prompt', 'Suggestion · Explain this codebase');
        expect(empty).toContain('? help');
        expect(empty.split('\n').at(-1)).toContain('sample-model');

        await ui.type('/mo');
        const commands = await capture(ui, 'autocomplete-slash', 'Commands · 2 matches');
        expect(commands).toContain('❯ /model');
        expect(commands).toContain('enter run');
        expect(commands).toContain(width === 40 ? '↑/↓ · esc' : '↑/↓ select · esc dismiss');
        await ui.press(ESC);
        await ui.press('\x15');

        await ui.type('Review @src/par');
        const files = await capture(ui, 'autocomplete-at', 'Files · 3 matches');
        expect(files).toContain('src/parser.test.ts');
        expect(files).toContain('enter insert');
        await ui.press(ESC);
        await ui.press('\x15');

        await ui.type('$rev');
        const skills = await capture(ui, 'autocomplete-skills', 'Skills · 1 match');
        expect(skills).toContain('❯ $review');
        expect(skills).toContain('enter insert');
        await ui.press(ESC);
        await ui.press('\x15');

        await ui.type('Review the parser');
        await ui.handleKey('Ctrl+J');
        await ui.type('Check the tests');
        const multiline = await capture(ui, 'composer-multiline', 'Multiline · line 2/2');
        expect(multiline).toContain('Check the tests');
      });
    } finally {
      fixedClock.mockRestore();
    }
  });

  test(`UX audit live and completed transcript at ${dimensions}`, async () => {
    const live = Promise.withResolvers<void>();
    const inbox: {steerId: string; content: string}[] = [];
    const fixture = auditFixture({
      queuedInput: () => inbox,
      steerTurn: (_id, content) => {
        inbox.push({steerId: 'follow-up', content});
        return {accepted: true, turnId: 'in-progress', steerId: 'follow-up'};
      },
      retractQueuedEntries: () =>
        inbox.splice(0).map(input => ({id: input.steerId, type: 'text', content: input.content})),
      async *sendTurn(_id, _content, signal): AsyncIterable<ModelEvent> {
        yield {type: 'textDelta', text: 'Checking parser limits…'};
        const release = () => live.resolve();
        signal?.addEventListener('abort', release, {once: true});
        try {
          await live.promise;
          signal?.throwIfAborted();
        } finally {
          signal?.removeEventListener('abort', release);
        }
        yield {type: 'toolCallComplete', call: {id: 'read-parser', name: 'read', input: {path: 'src/parser.ts'}}};
        yield {
          type: 'toolResult',
          result: {callId: 'read-parser', name: 'read', status: 'ok', content: '7\tconst limit = 3;'},
        };
        yield {
          type: 'toolCallComplete',
          call: {
            id: 'edit-parser',
            name: 'edit',
            input: {path: 'src/parser.ts', old_string: '3', new_string: '5'},
          },
        };
        yield {type: 'toolResult', result: editResult};
        yield {type: 'textDelta', text: '\nParser limit updated.'};
        yield {type: 'completed', finishReason: 'stop', usage};
      },
    });
    const fixedClock = spyOn(Date, 'now').mockReturnValue(Date.parse(auditTime));
    try {
      await withShell(async ui => {
        try {
          await ui.submit('Review the parser limit');
          const streaming = await capture(
            ui,
            'turn-streaming',
            /Checking parser limits…[\s\S]*Responding…[\s\S]*Esc to interrupt/,
          );
          const activity = streaming.split('\n').find(line => line.includes('Responding…'));
          expect(activity).toStartWith('✻ Responding…');
          if (width === 40) expect(streaming).not.toContain('Tip:');
          else expect(activity).toContain('Tip:');
          await ui.submit('Also check the boundary condition');
          const queued = await capture(ui, 'composer-queued', 'Queued · 1');
          expect(queued).toContain('Also check the boundary condition');
          expect(queued).toContain('Esc to interrupt');
          // Retract the input to keep the next captured state a single completed turn.
          await ui.press(UP);
          await ui.press('\x15');
        } finally {
          live.resolve();
        }
        await ui.idle();
        const finished = await capture(ui, 'turn-finished', 'Parser limit updated.');
        expect(finished).not.toContain('Update(src/parser.ts) (click or ctrl+o to expand)');
        await ui.handleKey('Ctrl+O');
        const detailed = await capture(
          ui,
          'transcript-detailed',
          width === 40 ? 'Detailed transcript · ctrl+o back' : 'Showing detailed transcript',
        );
        expect(detailed).toContain('ctrl+o');
        expect(detailed).not.toContain('…verbose');
      }, fixture);
    } finally {
      fixedClock.mockRestore();
    }
  });

  test(`UX audit detailed shell tool sections at ${dimensions}`, async () => {
    const shellOutput = Array.from({length: 18}, (_, i) => `test-line-${i + 1}`).join('\n');
    const fixture = auditFixture({
      async *sendTurn(): AsyncIterable<ModelEvent> {
        yield {
          type: 'toolCallComplete',
          call: {id: 'run-tests', name: 'exec_command', input: {cmd: 'bun test apps/tui', workdir: 'apps/tui'}},
        };
        yield {
          type: 'toolResult',
          result: {
            callId: 'run-tests',
            name: 'exec_command',
            status: 'ok',
            exitCode: 2,
            content: `Exit code: 2\nWall time: 0.14 s\nOutput:\n${shellOutput}`,
          },
        };
        yield {type: 'textDelta', text: 'Parser suite reported one failure.'};
        yield {type: 'completed', finishReason: 'stop', usage};
      },
    });
    const fixedClock = spyOn(Date, 'now').mockReturnValue(Date.parse(auditTime));
    try {
      await withShell(async ui => {
        await ui.submit('Run the parser test suite');
        await ui.idle();
        await ui.handleKey('Ctrl+O');
        const detailed = await capture(
          ui,
          'transcript-detailed-bash',
          width === 40 ? 'Detailed transcript · ctrl+o back' : 'Showing detailed transcript',
        );
        expect(detailed).toContain('… +6 lines');
        expect(detailed).toContain('test-line-18');
        if (width >= 80) {
          expect(detailed).toContain('Cwd: apps/tui');
          expect(detailed).toContain('Exit 2 · 0.14 s');
          expect(detailed).toContain('Output:');
        }
        if (width === 120) {
          expect(detailed).toContain('Command: bun test apps/tui');
        } else {
          await ui.press('\x1b[5~');
          await ui.press('\x1b[5~');
          expect(ui.frame()).toContain('Command: bun test apps/tui');
          expect(ui.frame()).toContain('Cwd: apps/tui');
          expect(ui.frame()).toContain('Exit 2 · 0.14 s');
        }
      }, fixture);
    } finally {
      fixedClock.mockRestore();
    }
  });

  for (const [name, marker, request] of permissions)
    test(`UX audit ${name} permission at ${dimensions}`, async () => {
      await withShell(async ui => {
        const pending = ui.client.enqueuePermissionRequest(request);
        const view = await capture(ui, `permission-${name}`, marker);
        const display = view.split('\n');
        const firstChoice = display.findIndex(line => /^\s*❯?\s*1\. /.test(line));
        expect(firstChoice).toBeGreaterThan(0);
        const choices = pending.decisions.length + 1 + Number(request.capability === 'fs.write');
        for (const subject of subjects[name]!) expect(display.slice(0, firstChoice).join('\n')).toContain(subject);
        for (let option = 1; option <= choices; option++)
          expect(view).toMatch(new RegExp(`^ +(?:❯ )?${option}\\. `, 'm'));
        const denyFirst = ['settings-trust', 'sandbox-escape', 'excluded'].includes(name);
        expect(view).toContain(
          `❯ ${denyFirst ? choices : 1}. ${name === 'settings-trust' || denyFirst ? 'No' : 'Yes'}`,
        );
        if (name === 'excluded' || name === 'sandbox-escape') {
          expect(pending.decisions).toEqual(['once', 'session']);
          expect(view).not.toContain('always');
        }
        expect(view).toContain('Esc to cancel');
        await ui.press(ESC);
        expect(ui.client.listPermissions().find(item => item.approvalId === pending.approvalId)?.status).toBe('denied');
      });
    });

  test(`UX audit long review keeps its subject and choices together at ${dimensions}`, async () => {
    await withShell(async ui => {
      const pending = ui.client.enqueuePermissionRequest({
        capability: 'process.execute',
        action: 'Run WITHOUT SANDBOX',
        target: [
          'Check parser configuration before reading additional diagnostic output',
          ...Array.from({length: 24}, (_, i) => `review-line-${i + 1}`),
          'final-review-line',
        ].join('\n'),
        reason: 'This command needs host access.',
        review: {
          cwd: '/fixture/a-very-long-directory-name/parser-fixtures',
          justification: 'The model needs host diagnostics for its parser report.',
        },
        commandSandbox: 'escape',
        decisions: ['once', 'session'],
      });
      const verify = (view: string) => {
        for (const text of [
          'NO SANDBOX',
          'Check parser configuration',
          'parser-fixtures',
          'Reason: The model needs host',
          '1. Yes',
          '2. Yes',
          '❯ 3. No',
          'PgUp/PgDn',
          'more lines',
        ]) {
          expect(view).toContain(text);
        }
        expect(ui.client.listPendingPermissions()[0]?.approvalId).toBe(pending.approvalId);
      };
      verify(await capture(ui, 'permission-long-review', 'more lines'));
      for (let page = 0; page < 40 && !ui.frame().includes('final-review-line'); page++) await ui.press('\x1b[6~');
      verify(ui.frame());
      expect(ui.frame()).toContain('final-review-line');
      await ui.press(ESC);
      expect(ui.client.listPermissions().find(item => item.approvalId === pending.approvalId)?.status).toBe('denied');
    });
  });

  test(`UX audit the largest question keeps every choice visible at ${dimensions}`, async () => {
    await withShell(async ui => {
      const ask = ui.client.askUser([
        {
          id: 'checks',
          header: 'Check types',
          question: 'Which parser checks should run?' + ' Review each description before selecting.'.repeat(8),
          multiple: true,
          options: Array.from({length: 6}, (_, i) => ({
            label: `Parser check ${i + 1}`,
            description: `Describe check ${i + 1}. ` + 'Check input and expected output. '.repeat(8),
          })),
        },
        {id: 'scope', header: 'Scope', question: 'Which project?', options: [{label: 'Parser', description: ''}]},
      ]);
      const view = await capture(ui, 'question-long-review', 'Parser check 6');
      expect(view).toMatch(/Which parser checks should run\?[\s\S]*❯ 1\. /);
      for (const text of [
        '1. [ ] Parser check 1',
        '6. [ ] Parser check 6',
        '7. Type something.',
        'Next',
        '8. Chat about this',
        'Esc cancel',
        'PgUp/PgDn',
      ])
        expect(view).toContain(text);
      await ui.press(ESC);
      expect(await ask).toEqual({kind: 'dismissed'});
    });
  });

  test(`UX audit question and plan at ${dimensions}`, async () => {
    await withShell(async ui => {
      const outcome = ui.client.askUser([
        {
          id: 'mode',
          header: 'Mode',
          question: 'How should the parser handle invalid input?',
          options: [
            {label: 'Reject input', description: 'Return a validation error'},
            {label: 'Use the default', description: 'Keep parsing with a safe limit'},
          ],
        },
        {
          id: 'tests',
          header: 'Tests',
          question: 'Which tests should be run?',
          multiple: true,
          options: [
            {label: 'Unit tests', description: 'Run focused parser cases'},
            {label: 'Integration tests', description: 'Run the end-to-end parser cases'},
          ],
        },
      ]);
      const view = await capture(ui, 'question', 'Reject input');
      expect(view).toMatch(/How should the parser handle invalid[\s\S]*input\?[\s\S]*❯ 1\. Reject input/);
      for (const text of ['Mode', '2. Use the default', '3. Type something.', '4. Chat about this', 'Esc cancel']) {
        expect(view).toContain(text);
      }
      await ui.press(ESC);
      expect(await outcome).toEqual({kind: 'dismissed'});
    });
    const fixture = auditFixture({
      async *sendTurn(_id, _content, signal) {
        await fixture.client.proposePlan(
          '# Parser validation\n\n1. Check the parser limit.\n2. Run focused tests.',
          signal,
        );
      },
    });
    await withShell(async ui => {
      ui.client.setPermissionMode('plan');
      await ui.submit('Plan a parser validation fix');
      const view = await capture(ui, 'plan-approval', 'Ready to code?');
      expect(view).toMatch(/Check the parser limit\.[\s\S]*❯ 1\. Yes/);
      for (const text of ['2. Yes, manually approve edits', '3. Tell Cosmew what to change', 'Esc to cancel'])
        expect(view).toContain(text);
      await ui.press(ESC);
      await ui.idle();
      expect(ui.client.pendingPlanApproval()).toBeNull();
      expect(ui.client.permissionMode()).toBe('plan');
    }, fixture);
  });

  test(`UX audit long plan review scrolls independently of approval at ${dimensions}`, async () => {
    const fixture = auditFixture({
      async *sendTurn(_id, _content, signal) {
        await fixture.client.proposePlan(
          '# Parser review\n\n' +
            Array.from({length: 27}, (_, i) => `${i + 1}. Inspect parser step ${i + 1}.`).join('\n'),
          signal,
        );
      },
    });
    await withShell(async ui => {
      ui.client.setPermissionMode('plan');
      await ui.submit('Review parser validation');
      const view = await capture(ui, 'plan-approval-long', 'more lines');
      expect(view).toMatch(/Inspect parser step 1\.[\s\S]*❯ 1\. Yes/);
      expect(view).toContain('PgUp/PgDn');
      await ui.press('\x1b[6~');
      expect(ui.frame()).not.toContain('Inspect parser step 1.');
      expect(ui.frame()).toMatch(
        /❯ 1\. Yes[\s\S]*2\. Yes, manually approve edits[\s\S]*3\. Tell Cosmew what to change/,
      );
      await ui.press(ESC);
      await ui.idle();
      expect(ui.client.permissionMode()).toBe('plan');
    }, fixture);
  });

  for (const [name, command, marker, markers] of panels)
    test(`UX audit ${command} at ${dimensions}`, async () => {
      const fixture = auditFixture(
        name === 'agents'
          ? {
              subagents: () => [
                {
                  ...child,
                  description: 'Inspect parser tests',
                  status: 'completed',
                  createdAt: auditTime,
                  finishedAt: '2026-11-29T10:00:12Z',
                },
              ],
            }
          : {},
      );
      if (name === 'tasks' || name === 'agents') fixture.client.createSession();
      await withShell(async ui => {
        await ui.executeSlashCommand(command);
        const view = await capture(ui, name, marker);
        for (const required of markers) expect(view).toContain(required);
        if (name === 'mcp') {
          expect(view).toContain('Browse');
          expect(view).toContain('Sign in required');
          expect(view).toContain('sign in space');
        }
        if (name === 'config' && width >= 80) expect(view).toMatch(/Display mode +FULLSCREEN/);
        if (name === 'diff') {
          expect(view).toContain('modified');
          if (width >= 110) {
            expect(view).toContain('tab focus · ctrl+x b source');
            expect(view).not.toContain('[ ask ]');
          } else {
            expect(view).toContain('layer: all');
            expect(view).toContain('Diff');
          }
        }
        if (name === 'tasks') {
          await ui.press(ENTER);
          await capture(ui, 'background-task', '3 parser tests passed.');
        }
      }, fixture);
    });

  test(`UX audit help, rewind, notice and exit at ${dimensions}`, async () => {
    let notify: ((event: ScheduledJobEvent) => void) | undefined;
    const fixture = auditFixture({
      observeScheduledJobs: listener => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    });
    fixture.client.createSession();
    const fixedClock = spyOn(Date, 'now').mockReturnValue(Date.parse(auditTime) + 9 * 24 * 60 * 60 * 1000);
    try {
      await withShell(async ui => {
        await ui.type('?');
        const help = await capture(ui, 'help', width < 96 ? 'Shortcuts · Esc close' : '! for shell mode');
        expect(help).toContain('ctrl+g');
        expect(help).not.toMatch(/toctrl|inputctrl/);
        await ui.press(ESC);
        await ui.press(ESC);
        await ui.press(ESC);
        const rewind = await capture(ui, 'rewind', 'Rewind');
        expect(rewind).toContain('Current state');
        expect(rewind).toContain('Enter review restore options');
        await ui.press(UP);
        await ui.press(ENTER);
        const restore = await capture(ui, 'rewind-confirm', 'Rewind · Restore options');
        for (const text of [
          'Review the parser limit',
          '1. Restore code and conversation',
          '2. Restore conversation only',
          '3. Restore code only',
          '4. Summarize from here',
          '5. Never mind',
          'Esc back',
        ]) {
          expect(restore).toContain(text);
        }
        await ui.press(ESC);
        await ui.press(ESC);
        if (!notify) throw new Error('No scheduled job observer');
        notify(jobFailed);
        const notice = await capture(ui, 'notice', /Scheduled\s+parser check failed/);
        expect(notice).toContain('⚠ Scheduled parser check failed.');
        expect(notice).toContain('parser-check');
        await ui.handleKey('Ctrl+B');
        const toast = await capture(ui, 'toast', /No foreground task can be moved/);
        expect(toast.match(/No foreground task can be moved/g)).toHaveLength(1);
        expect(toast).toContain('ℹ No foreground task');
        await ui.type('Draft to recover');
        await ui.handleKey('Ctrl+C');
        await capture(ui, 'deleted-text-hint', 'ctrl+y to paste deleted text');
        await ui.handleKey('Ctrl+Y');
        expect(ui.frame()).toContain('Draft to recover');
        await ui.handleKey('Ctrl+C');
        await ui.handleKey('Ctrl+C');
        await capture(ui, 'exit-confirmation', 'Ctrl+C again to exit');
      }, fixture);
    } finally {
      fixedClock.mockRestore();
    }
  });

  for (const [code, cause, action, retryAfter] of [
    ['RATE_LIMIT', 'Provider rate limit reached.', 'Wait 3 s, then Up and Enter to retry.', 2100],
    ['AUTH', 'Provider sign-in failed.', 'Use /login or /model.'],
    ['TRANSPORT', 'Provider connection failed.', 'Up then Enter retries the request.'],
    ['POLICY', 'Policy blocked this request.', 'Use /model to choose an allowed model.'],
    ['PROVIDER_BILLING', 'Provider credits or quota ran out.', 'Check billing or use /model.'],
    ['NOT_FOUND', 'Provider or model was not found.', 'Use /model to pick another model.'],
    ['INVALID_INPUT', 'The request was rejected as invalid.', 'Check /effort, /model or /doctor.'],
  ] as const) {
    test(`UX audit ${code} recovery at ${dimensions}`, async () => {
      await withShell(
        async ui => {
          await ui.submit('Explain the parser limit');
          await ui.idle();
          const failed = await capture(
            ui,
            code === 'RATE_LIMIT' ? 'provider-failure' : `provider-${code.toLowerCase().replaceAll('_', '-')}`,
            `[${code}]`,
          );
          expect(failed).toContain(cause);
          expect(failed).toContain(action);
          if (code === 'INVALID_INPUT') expect(failed).toContain('Tool access was not changed.');
          expect(failed.indexOf(action)).toBeLessThan(failed.indexOf(`[${code}]`));
        },
        auditFixture({
          async *sendTurn() {
            throw new FutrynError(code, !!retryAfter, retryAfter ?? null);
          },
        }),
      );
    });
  }

  test(`UX audit empty managers at ${dimensions}`, async () => {
    await withShell(
      async ui => {
        for (const [name, title, action] of [
          ['resume', 'No saved chats to resume yet.', 'Ctrl+N start a chat'],
          ['agents', 'Search agents…', 'AGENT TYPES'],
          ['tasks', 'No background tasks', 'Ctrl+B moves a running task here.'],
          ['memory', 'No saved memories yet.', 'Ask Cosmew to remember a detail.'],
          ['skills', 'No skills available', 'Search skills…'],
          ['mcp', 'Search MCP servers…', 'GET STARTED'],
        ]) {
          await ui.executeSlashCommand(`/${name}`);
          const empty = await capture(ui, `${name}-empty`, action!);
          expect(empty).toContain(title!);
          await ui.press(ESC);
        }
      },
      auditFixture({
        listSessions: () => [],
        backgroundTasks: () => [],
        subagents: () => [],
        memories: () => [],
        skills: () => ({skills: [], warnings: [], errors: []}),
        mcpManagerSnapshot: async () => ({
          supported: true,
          servers: [],
          problems: [],
          configPath: '/fixture-config/mcp.json',
        }),
      }),
    );
  });

  test(`UX audit running agent exposes Stop at ${dimensions}`, async () => {
    const running = {...child, createdAt: auditTime, status: 'running' as const};
    let stopped: string | undefined;
    const fixture = auditFixture({
      subagents: () => [running],
      inspectSubagent: () => running,
      stopSubagent: id => {
        stopped = id;
        return true;
      },
    });
    fixture.client.createSession();
    await withShell(async ui => {
      const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(auditTime) + 5000);
      try {
        await ui.executeSlashCommand('/agents');
        await ui.type('Inspect rendering');
        await ui.press(ENTER);
        const menu = await capture(ui, 'agent-running-actions', 'Stop agent');
        expect(menu).toMatch(/(?:❯|┃|>)\s+View transcript/);
        expect(menu).not.toContain('Stop agent (unavailable)');
        fixture.client.emitReactiveEvent('subagent.progress');
        await ui.handleKey('Down');
        await ui.handleKey('Down');
        expect(ui.frame()).toMatch(/(?:❯|┃|>)\s+Stop agent/);
        await ui.press(ENTER);
        expect(stopped).toBe(running.id);
      } finally {
        clock.mockRestore();
      }
    }, fixture);
  });

  test(`UX audit backend exit at ${dimensions}`, async () => {
    const diagnostic = await captureBackendExit(width, rows);
    expect(diagnostic).toContain('Cosmew backend process exited.');
    expect(diagnostic).toContain('BACKEND_EXITED · exit 23 · signal none');
    expect(diagnostic.replace(/ \\\n/g, ' ')).toContain(`cosmew --resume ${session.id}`);
    expect(diagnostic).toContain('Diagnostic logs: terminal stderr.');
    await frame('backend-exited', diagnostic);
  });
}
