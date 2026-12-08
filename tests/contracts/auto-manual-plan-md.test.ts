import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {CONTRACT_VERSION, type PlanProposal, type ToolDescriptor} from '@cosmew/contracts';
import {BUILTIN_PROFILES, filterSubagentTools, isToolAllowedForProfile} from '@cosmew/agents';
import {explorationGuidance} from '@cosmew/core';
import {assembleHandoff} from '../../packages/core/src/context/model-compaction';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {createHandlers} from '../../packages/tools/src/handlers/index';
import {WorkspaceRoot} from '@cosmew/workspace';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {routeCommand, type CommandHost} from '../../apps/tui/src/core/features/commands';
import {fixtureServer, memoryVault, type ScriptedView} from '../fixtures';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function setupInteractive() {
  const home = mkdtempSync(join(tmpdir(), 'cosmew-auto-plan-home-'));
  const ws = mkdtempSync(join(tmpdir(), 'cosmew-auto-plan-ws-'));
  cleanup.push(
    () => rmSync(home, {recursive: true, force: true}),
    () => rmSync(ws, {recursive: true, force: true}),
  );
  const server = fixtureServer();
  cleanup.push(() => server.server.stop(true));
  const app = startup(home, {vault: memoryVault(), skillsHome: home, memoriesHome: home});
  app.redactor.register('secret-plan-key');
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.shutdownCommands();
    app.db.close();
  };
  cleanup.push(close);
  app.registry.add(server.provider('chat', {id: 'plan-provider', auth: 'none'}));
  await app.accounts.add('plan-provider', 'main', {kind: 'none'});
  const client = app.createFutrynClient(ws);
  await client.discoverModels();
  client.selectModel('fixture-model');
  client.setToolsEnabled(true);
  client.setUserInputAvailable(true);
  client.createSession();
  return {home, ws, server, app, client, close};
}

test('CONTRACT_VERSION is 1.112 and guidance stays within prompt size budgets with all plan tools', () => {
  expect(CONTRACT_VERSION).toBe('1.112');
  const full = explorationGuidance([
    'read',
    'grep',
    'glob',
    'edit',
    'write',
    'apply_patch',
    'exec_command',
    'update_plan',
    'enter_plan_mode',
    'write_plan',
    'exit_plan_mode',
    'request_user_input',
    'tool_output',
    'agent',
    'agent_message',
  ]);
  expect(Buffer.byteLength(full)).toBeLessThanOrEqual(9600);
  expect(full).toContain('write_plan');
  expect(full).toContain('exit_plan_mode');

  const auto = explorationGuidance(['read', 'grep', 'edit', 'enter_plan_mode']);
  expect(auto).toContain('enter_plan_mode');
  expect(auto).toContain('implement directly when the user asks to build or change code with clear goals');
  expect(auto).toContain(
    'call enter_plan_mode only when the user asks for a plan first or major architectural trade-offs are genuinely ambiguous',
  );
});

test('auto plan .md lifecycle: enter_plan_mode -> write_plan (.md 0600 redacted) -> exit_plan_mode -> approve -> chat', async () => {
  const {home, ws, server, client, close} = await setupInteractive();
  const views: ScriptedView[] = [];
  let approvalPromise: Promise<void> | undefined;

  client.onPlanProposed(proposal => {
    expect(proposal.status).toBe('proposed');
    expect(proposal.title).toBe('Auth Token Refresh');
    expect(proposal.plan).toContain('[redacted');
    expect(proposal.plan).not.toContain('secret-plan-key');
    expect(proposal.path).toBeTruthy();
    expect(basename(proposal.path!)).toMatch(/^auth-token-refresh-[0-9a-f]{8}-1\.md$/);
    expect(statSync(proposal.path!).mode & 0o777).toBe(0o600);
    expect(readFileSync(proposal.path!, 'utf8')).toBe(proposal.plan);
    approvalPromise = Promise.resolve().then(() => {
      client.resolvePlanApproval('acceptEdits');
    });
  });

  server.set({
    script: view => {
      views.push(view);
      const hasEntered = view.results.some(r => r.name === 'enter_plan_mode');
      const hasDraft = view.results.some(r => r.name === 'write_plan');
      const hasExit = view.results.some(r => r.name === 'exit_plan_mode');
      if (!hasEntered) {
        expect(view.tools).toContain('enter_plan_mode');
        expect(view.tools).toContain('edit');
        expect(view.tools).not.toContain('write_plan');
        expect(view.tools).not.toContain('exit_plan_mode');
        return {
          calls: [
            {
              name: 'enter_plan_mode',
              input: {
                reason: 'Refactor token refresh across multiple modules',
                title: 'Auth Token Refresh',
              },
            },
          ],
        };
      }
      if (!hasDraft) {
        expect(client.mode()).toBe('plan');
        expect(client.permissionMode()).toBe('plan');
        expect(view.tools).not.toContain('enter_plan_mode');
        expect(view.tools).not.toContain('edit');
        expect(view.tools).not.toContain('write');
        expect(view.tools).toContain('write_plan');
        expect(view.tools).toContain('exit_plan_mode');
        return {
          calls: [
            {
              name: 'write_plan',
              input: {
                plan: '# Auth Token Refresh\n\n- Use [redacted secret] secret-plan-key guard\n- Update client refresh flow',
              },
            },
          ],
        };
      }
      if (!hasExit) {
        return {calls: [{name: 'exit_plan_mode', input: {}}]};
      }
      return {text: 'Plan approved and ready to execute.'};
    },
  });

  const events: string[] = [];
  for await (const ev of client.sendMessage('Refactor auth token refresh cleanly across SDK and CLI')) {
    events.push(ev.type);
  }
  await approvalPromise;

  expect(views.length).toBeGreaterThanOrEqual(4);
  expect(client.mode()).toBe('chat');
  expect(client.permissionMode()).toBe('acceptEdits');
  const proposal = client.planProposal()!;
  expect(proposal.status).toBe('approved');
  expect(proposal.resolution).toBe('acceptEdits');
  expect(basename(proposal.path!)).toMatch(/^auth-token-refresh-[0-9a-f]{8}-1\.md$/);

  const sessionId = client.activeSession()!.id;
  await close();

  // Restart preserves chat mode & approved proposal history without restoring execution authority.
  const app2 = startup(home, {vault: memoryVault(), skillsHome: home, memoriesHome: home});
  cleanup.push(async () => {
    await app2.shutdownCommands();
    app2.db.close();
  });
  const resumedClient = app2.createFutrynClient(ws);
  resumedClient.resumeSession(sessionId);
  expect(resumedClient.mode()).toBe('chat');
  expect(resumedClient.permissionMode()).toBe('default');
  expect(resumedClient.planProposal()?.status).toBe('approved');
  expect(resumedClient.planProposal()?.path).toBe(proposal.path);
  expect(events.length).toBeGreaterThan(0);
});

test('headless runs and all subagents never receive enter_plan_mode, write_plan, or exit_plan_mode', async () => {
  const {ws, server, client} = await setupInteractive();
  client.setUserInputAvailable(false); // headless mode (cosmew exec)

  const seenTools: string[][] = [];
  server.set({
    script: view => {
      seenTools.push(view.tools);
      return {text: 'Headless done.'};
    },
  });
  for await (const _ of client.sendMessage('Do headless task')) {
    /* consume */
  }
  expect(seenTools[0]).not.toContain('enter_plan_mode');
  expect(seenTools[0]).not.toContain('write_plan');
  expect(seenTools[0]).not.toContain('exit_plan_mode');

  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(ws),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: t => t,
    agentState: {
      updatePlan: () => {},
      canEnterPlanMode: () => true,
      enterPlanMode: () => ({mode: 'plan'}),
      canWritePlan: () => true,
      savePlanDraft: () => ({revision: 1}),
      canProposePlan: () => true,
      proposePlan: async () => ({kind: 'approved', mode: 'manual'}),
    },
  });
  const allParentDescriptors: ToolDescriptor[] = createHandlers({
    workspace: new WorkspaceRoot(ws),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: (t: string) => t,
    agentState: dispatcher.descriptors().length ? {updatePlan: () => {}} : undefined,
  }).map(h => h.descriptor);

  for (const profile of Object.values(BUILTIN_PROFILES)) {
    const filtered = filterSubagentTools(allParentDescriptors, profile, {depth: 1, maxDepth: 2});
    expect(filtered.map(d => d.name)).not.toContain('enter_plan_mode');
    expect(filtered.map(d => d.name)).not.toContain('write_plan');
    expect(filtered.map(d => d.name)).not.toContain('exit_plan_mode');
    expect(isToolAllowedForProfile('enter_plan_mode', profile, {depth: 1, maxDepth: 2})).toBe(false);
    expect(isToolAllowedForProfile('write_plan', profile, {depth: 1, maxDepth: 2})).toBe(false);
    expect(isToolAllowedForProfile('exit_plan_mode', profile, {depth: 1, maxDepth: 2})).toBe(false);
  }
});

test('unified /plan mode (setMode) and Shift+Tab (setPermissionMode) both offer write_plan, exit_plan_mode and PLAN instructions', async () => {
  const {server, client} = await setupInteractive();
  // Path 1: /plan -> client.setMode('plan') while permissionMode stays 'default'
  client.setMode('plan');
  expect(client.canProposePlan()).toBe(true);
  let seen: ScriptedView | undefined;
  server.set({
    script: view => {
      seen = view;
      return {text: 'Structured manual plan'};
    },
  });
  for await (const _ of client.sendMessage('Plan endpoint design')) {
    /* consume */
  }
  expect(seen!.tools).toContain('write_plan');
  expect(seen!.tools).toContain('exit_plan_mode');
  expect(seen!.tools).not.toContain('enter_plan_mode');
  expect(seen!.system).toContain('Current session mode: PLAN.');

  // Path 2: Shift+Tab -> setPermissionMode('plan') while mode() is 'chat'
  client.setMode('chat');
  client.setPermissionMode('plan');
  expect(client.canProposePlan()).toBe(true);
  seen = undefined;
  for await (const _ of client.sendMessage('Plan via Shift+Tab')) {
    /* consume */
  }
  expect(seen!.tools).toContain('write_plan');
  expect(seen!.tools).toContain('exit_plan_mode');
  expect(seen!.tools).not.toContain('enter_plan_mode');
  expect(seen!.system).toContain('Current session mode: PLAN.');
});

test('/plan show, /plan open, and multi-word /plan open prompt routing work cleanly with user-authored context injection', async () => {
  const {server, client} = await setupInteractive();
  const notices: string[] = [];
  const submitted: string[] = [];
  let nextEdit: string | undefined;

  const host: CommandHost = {
    client,
    busy: () => false,
    open() {},
    notice: text => notices.push(text),
    reset() {},
    editPlanFile: async _initial => nextEdit,
    submit: prompt => {
      submitted.push(prompt);
      return true;
    },
    exit() {},
  };

  await routeCommand(host, '/plan show');
  expect(notices.at(-1)).toContain('No Markdown plan saved');

  nextEdit = '# User Plan\n\n## Steps\n1. Add endpoint\n';
  await routeCommand(host, '/plan open');
  expect(notices.at(-1)).toMatch(/^Plan saved \(rev 1\) · .*\.md\.$/);
  const first = client.planProposal()!;
  expect(first.status).toBe('draft');
  expect(first.source).toBe('user');
  expect(readFileSync(first.path!, 'utf8')).toBe('# User Plan\n\n## Steps\n1. Add endpoint');

  await routeCommand(host, '/plan show');
  expect(notices.at(-1)).toContain(`Plan (draft, rev 1) · ${first.path}`);

  // Send a chat turn: user-authored draft is injected into contextNotes.
  server.set({
    script: () => ({text: 'Following your plan.'}),
  });
  for await (const _ of client.sendMessage('Implement step 1')) {
    /* consume */
  }
  const latestBody = JSON.stringify(server.requests.at(-1)?.body ?? {});
  expect(latestBody).toContain('User-authored session plan (.md');
  expect(latestBody).toContain('1. Add endpoint');

  // Edit again via /plan open -> rev 2.
  nextEdit = '# User Plan\n\n## Steps\n1. Add endpoint\n2. Add test\n';
  await routeCommand(host, '/plan open');
  expect(notices.at(-1)).toContain('Plan saved (rev 2)');

  // Multi-word "/plan open login modal" routes as a planning request, NOT as /plan open editor command.
  client.setMode('chat');
  nextEdit = 'SHOULD_NOT_BE_CALLED';
  await routeCommand(host, '/plan open login modal');
  expect(client.mode()).toBe('plan');
  expect(submitted.at(-1)).toBe('Planning request:\nopen login modal');
});

test('assembleHandoff retains approved and draft Markdown plan documents across compaction', () => {
  const approved: PlanProposal = {
    id: crypto.randomUUID(),
    sessionId: 'sess-1',
    title: 'Cache Hardening',
    plan: '# Cache Hardening\n1. Validate key prefixes\n2. Add unit test',
    createdAt: new Date().toISOString(),
    path: '/tmp/plans/cache-hardening-1.md',
    revision: 1,
    status: 'approved',
    source: 'agent',
    resolution: 'acceptEdits',
  };
  const handoffApproved = assembleHandoff('Summary body', [], null, approved);
  expect(handoffApproved).toContain('Approved plan document (host record, /tmp/plans/cache-hardening-1.md):');
  expect(handoffApproved).toContain('1. Validate key prefixes');

  const cancelled: PlanProposal = {...approved, status: 'cancelled'};
  const handoffCancelled = assembleHandoff('Summary body', [], null, cancelled);
  expect(handoffCancelled).not.toContain('plan document');
});
