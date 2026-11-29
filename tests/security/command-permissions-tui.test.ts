import {expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import type {CommandRequest, CommandRuntime} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {toolPermissionRequest} from '../../apps/cli/src/bootstrap/approvals';
import {dialogFixture} from '../../apps/tui/src/core/features/picker/test-fixture';
import {openSolid, type SolidSession} from '../../apps/tui/src/solid/testing/solid-session';
import {waitForFrame} from '../../apps/tui/src/solid/testing/wait';

const cases = [
  {
    name: 'external cwd',
    enabled: true,
    excludedCommands: [],
    input: {cmd: 'echo fixture', workdir: '..'},
    focus: '❯ 1. Yes',
  },
  {name: 'disabled', enabled: false, excludedCommands: [], input: {cmd: 'echo fixture'}, focus: '❯ 1. Yes'},
  {name: 'sandboxed', enabled: true, excludedCommands: [], input: {cmd: 'echo fixture'}, focus: '❯ 1. Yes'},
  {
    name: 'escape',
    enabled: true,
    excludedCommands: [],
    input: {cmd: 'echo fixture', dangerouslyDisableSandbox: true, justification: 'Fixture needs host access'},
    focus: '❯ 3. No',
  },
  {name: 'excluded', enabled: true, excludedCommands: ['echo'], input: {cmd: 'echo fixture'}, focus: '❯ 3. No'},
] as const;

for (const width of [80, 36]) {
  for (const scenario of cases) {
    test(`Bash permission with sandbox ${scenario.name} at ${width} columns`, async () => {
      const directory = mkdtempSync(join(tmpdir(), 'cosmew-ink-permission-'));
      const root = join(realpathSync.native(directory), 'project');
      mkdirSync(root);
      const launches: CommandRequest[] = [];
      const commands: CommandRuntime = {
        id: 'command-permission-fixture',
        label: 'fixture',
        availability: () => ({ok: true}),
        capabilities: () => ({
          modes: ['workspace-write', 'danger-full-access'],
          network: true,
          tty: false,
          unsandboxed: true,
          shells: ['bash'],
          tools: [],
        }),
        async run(request) {
          launches.push(request);
          return {
            kind: 'exited',
            exitCode: 0,
            signal: null,
            output: 'fixture command ran',
            omittedBytes: 0,
            durationMs: 1,
          };
        },
      };
      const {client} = dialogFixture();
      client.trustWorkspace();
      const dispatcher = new ToolDispatcher({
        workspace: new WorkspaceRoot(root),
        grants: new SessionGrants(),
        commands,
        sandbox: () => ({
          enabled: scenario.enabled,
          autoAllowBash: false,
          allowUnsandboxed: true,
          excludedCommands: [...scenario.excludedCommands],
          additionalDirectories: [],
          network: false,
          permissionMode: client.permissionMode(),
        }),
        redact: text => text,
        approve: (request, signal) => client.requestPermission(toolPermissionRequest(request), signal),
      });
      const abort = new AbortController();
      let ink: SolidSession | undefined;
      let pending: ReturnType<ToolDispatcher['invoke']> | undefined;
      try {
        ink = await openSolid(client, {width});
        pending = dispatcher.invoke({id: 'fixture-bash', name: 'exec_command', input: scenario.input}, abort.signal);
        const current = {lastFrame: ink.frame};
        await ink.nextPermission();
        const frame = await waitForFrame(current, frame => frame.includes('Bash command'));
        const warning = scenario.name === 'escape' || scenario.name === 'excluded';
        expect(frame.includes('NO SANDBOX')).toBe(warning);
        expect(frame.replace(/\s+/g, ' ').toLowerCase().includes('full user permissions')).toBe(warning);
        expect(frame).toContain(scenario.focus);
        if (scenario.name === 'external cwd') {
          const cwd = basename(dirname(root));
          expect(frame).toContain('Outside working directories');
          expect(frame.split('\n').find(line => line.includes('Cwd:'))).toContain(cwd);
          expect(frame).not.toContain('save this rule');
        }
        const sandboxHint = 'Sandbox off · /sandbox to enable';
        expect(frame.includes(sandboxHint)).toBe(scenario.name === 'disabled');
        expect(launches).toEqual([]);
        await ink.handleKey(scenario.name === 'sandboxed' || scenario.name === 'external cwd' ? 'Escape' : 'Enter');
        await waitForFrame(current, frame => !frame.includes('Bash command'));
        const result = await pending;
        if (scenario.name === 'disabled') {
          expect(result.status).toBe('ok');
          expect(result.content).toContain('fixture command ran');
          expect(launches).toHaveLength(1);
          expect(launches[0]).toMatchObject({command: 'echo fixture', sandbox: {unsandboxed: true}});
        } else {
          expect(result.status).toBe('denied');
          expect(launches).toEqual([]);
        }
      } finally {
        abort.abort();
        await pending?.catch(() => undefined);
        await ink?.close();
        rmSync(directory, {recursive: true, force: true});
      }
    });
  }
}
