import {expect, spyOn, test} from 'bun:test';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {FutrynError, type ModelEvent, type ScheduledJobEvent} from '@cosmew/contracts';
import {child} from '../../core/features/picker/test-fixture';
import {captureBackendExit} from './ux-audit-backend';
import {auditFixture, auditTheme, auditTime, editResult, jobFailed} from './ux-audit-fixture';
import {ENTER, ESC, UP, openSolid, type SolidSession, type SolidSessionOptions} from './solid-session';
import {waitForFrame} from './wait';

const directory = join(import.meta.dir, '../../../../../docs/delivery/tui-v4/ux-audit/frames');
const sizes = [
  [40, 15],
  [80, 24],
  [120, 40],
] as const;
const update = process.env.UPDATE_UX_AUDIT === '1';
const usage = {inputTokens: 143, outputTokens: 52, costUSD: null};
const panels = [
  ['config', '/config', 'Settings'],
  ['model', '/model', 'Model / Reasoning effort'],
  ['theme', '/theme', 'Sync with system'],
  ['permissions', '/permissions', 'Recently blocked'],
  ['mcp', '/mcp', 'catalog'],
  ['agents', '/agents', 'explore'],
  ['tasks', '/tasks', 'Run parser tests'],
  ['resume', '/resume', 'Fix parser validation'],
  ['memory', '/memory', 'parser-layout'],
  ['skills', '/skills', '/review'],
  ['usage', '/usage', 'Usage'],
  ['context', '/context', 'System prompt and tool schemas are'],
  ['status', '/status', 'Workspace:'],
  ['diff', '/diff', 'source: Uncommitted'],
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
      reason: 'Verify the parser tests',
      commandSandbox: 'disabled',
      decisions: ['once', 'session', 'always'],
      alwaysRule: 'Bash(bun test:*)',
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
      reason: 'The fixture requires a host-only diagnostic',
      riskLevel: 'high',
      commandSandbox: 'escape',
      decisions: ['once', 'session'],
    },
  ],
] satisfies readonly (readonly [string, string, Permission])[];

for (const [width, rows] of sizes) {
  const dimensions = `${width}x${rows}`;
  async function frame(name: string, plain: string) {
    expect(plain).not.toContain('\x1b');
    expect(plain.split('\n').length).toBeLessThanOrEqual(rows);
    for (const line of plain.split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
    const path = join(directory, `${name}-${dimensions}.txt`);
    // Keep timestamp labels stable across time zones and preserve right alignment.
    const text =
      plain
        .replace(/^( +)(\d{1,2}:\d{2} [AP]M)(?= sample-model\b)/gm, (_, indent: string, time: string) =>
          '10:00 AM'.padStart(indent.length + time.length),
        )
        .replace(/(?<= · done )(\d{1,2}:\d{2} [AP]M)( +)(?=│)/g, (_, time: string, gap: string) =>
          '10:00 AM'.padEnd(time.length + gap.length),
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
    await withShell(
      async ui => {
        await capture(ui, 'onboarding-theme', 'Choose the text style');
        await ui.press(ENTER);
        await capture(ui, 'onboarding-auth', 'Skip for now');
        await ui.press(ENTER);
        await capture(ui, 'onboarding-security', 'Security notes');
        await ui.press(ENTER);
        await capture(ui, 'startup-gate', 'Accessing workspace:');
        await ui.press(UP);
        await ui.press(ENTER);
        await capture(ui, 'welcome', 'No model selected');
      },
      auditFixture({}, true),
      {consent: false, skipOnboarding: false},
    );
    await withShell(async ui => {
      await capture(ui, 'empty-prompt', 'sample-model');
      await ui.type('/mo');
      await capture(ui, 'autocomplete-slash', '/model');
      await ui.press(ESC);
      await ui.press('\x15');
      await ui.type('Review @src/par');
      await capture(ui, 'autocomplete-at', 'src/parser.test.ts');
    });
  });

  test(`UX audit live and completed transcript at ${dimensions}`, async () => {
    const live = Promise.withResolvers<void>();
    const fixture = auditFixture({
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
          await capture(ui, 'turn-streaming', 'Checking parser limits…');
        } finally {
          live.resolve();
        }
        await ui.idle();
        await capture(ui, 'turn-finished', 'Parser limit updated.');
        await ui.handleKey('Ctrl+O');
        await capture(ui, 'transcript-detailed', 'Showing detailed transcript');
      }, fixture);
    } finally {
      fixedClock.mockRestore();
    }
  });

  for (const [name, marker, request] of permissions)
    test(`UX audit ${name} permission at ${dimensions}`, async () => {
      await withShell(async ui => {
        const pending = ui.client.enqueuePermissionRequest(request);
        await capture(ui, `permission-${name}`, marker);
        await ui.press(ESC);
        expect(ui.client.listPermissions().find(item => item.approvalId === pending.approvalId)?.status).toBe('denied');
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
      await capture(ui, 'question', 'Reject input');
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
      await capture(ui, 'plan-approval', 'Ready to code?');
      await ui.press(ESC);
      await ui.idle();
      expect(ui.client.pendingPlanApproval()).toBeNull();
      expect(ui.client.permissionMode()).toBe('plan');
    }, fixture);
  });

  for (const [name, command, marker] of panels)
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
        await capture(ui, name, name === 'diff' && width < 110 ? 'Resize your terminal' : marker);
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
    await withShell(async ui => {
      await ui.type('?');
      await capture(ui, 'help', 'for shell');
      await ui.press(ESC);
      await ui.press(ESC);
      await ui.press(ESC);
      await capture(ui, 'rewind', 'Rewind');
      await ui.press(ESC);
      if (!notify) throw new Error('No scheduled job observer');
      notify(jobFailed);
      await capture(ui, 'notice', /Scheduled\s+parser check failed/);
      await ui.handleKey('Ctrl+B');
      await capture(ui, 'toast', /No foreground task can be moved/);
      await ui.handleKey('Ctrl+C');
      await capture(ui, 'exit-confirmation', 'Press Ctrl-C again to exit');
    }, fixture);
  });

  test(`UX audit provider failure at ${dimensions}`, async () => {
    await withShell(
      async ui => {
        await ui.submit('Explain the parser limit');
        await ui.idle();
        await capture(ui, 'provider-failure', 'RATE_LIMIT');
      },
      auditFixture({
        async *sendTurn() {
          throw new FutrynError('RATE_LIMIT');
        },
      }),
    );
  });

  test(`UX audit backend exit at ${dimensions}`, async () => {
    await frame('backend-exited', await captureBackendExit(width, rows));
  });
}
