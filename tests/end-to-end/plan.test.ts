import type {PlanState} from '@cosmew/contracts';
import {CosmewIpcHost, RemoteCosmewClient, type RemoteBackendMessage, type RemoteClientMessage} from '@cosmew/sdk';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {openSolid} from '../../apps/tui/src/testing/solid-session';
import {fixtureServer, memoryVault, type ScriptedReply, type ScriptedView} from '../fixtures';

/** ADR 0042: update_plan — schema, durable plan, Plan mode, pinned checklist. */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const PLAN = {
  explanation: 'Fix the bug',
  plan: [
    {step: 'Reproduce the failure', status: 'completed'},
    {step: 'Fix the parser', status: 'in_progress', activeForm: 'Fixing the parser'},
    {step: 'Run the tests', status: 'pending'},
    {step: 'Rewrite history', status: 'cancelled'},
  ],
};

function dirs() {
  const home = mkdtempSync(join(tmpdir(), 'futryn-plan-home-')),
    root = mkdtempSync(join(tmpdir(), 'futryn-plan-project-'));
  cleanup.push(
    () => rmSync(home, {recursive: true, force: true}),
    () => rmSync(root, {recursive: true, force: true}),
  );
  return {home, root};
}

async function open(
  d: {home: string; root: string},
  script: (view: ScriptedView) => ScriptedReply,
  reuse?: ReturnType<typeof fixtureServer>,
) {
  const server = reuse ?? fixtureServer();
  if (!reuse) cleanup.push(() => server.server.stop(true));
  server.set({script});
  const app = startup(d.home, {vault: memoryVault()});
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.shutdownCommands();
    app.db.close();
  };
  cleanup.push(close);
  if (!reuse) {
    app.registry.add(server.provider('chat', {id: 'plan-model', auth: 'none'}));
    await app.accounts.add('plan-model', 'fixture', {kind: 'none'});
  }
  const client = app.createCosmewClient(d.root);
  await client.discoverModels();
  client.selectModel('fixture-model');
  client.setToolsEnabled(true);
  const tui = await openSolid(client, {width: 100});
  cleanup.push(() => tui.shutdown());
  return {app, client, tui, server, close};
}

test('schema: statuses, at most one in_progress, bounded; invalid input never changes the plan', async () => {
  const root = mkdtempSync(join(tmpdir(), 'futryn-plan-unit-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  const saved: PlanState[] = [];
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: t => t,
    agentState: {updatePlan: plan => saved.push(plan)},
  });
  const call = (input: unknown) => dispatcher.invoke({id: crypto.randomUUID(), name: 'update_plan', input});
  const ok = await call(PLAN);
  expect(ok).toMatchObject({
    status: 'ok',
    content: 'Plan updated: 1/4 completed, 1 in progress, 1 pending, 1 cancelled.',
  });
  for (const bad of [
    {
      plan: [
        {step: 'a', status: 'in_progress'},
        {step: 'b', status: 'in_progress'},
      ],
    },
    {plan: [{step: 'a', status: 'done'}]},
    {plan: [{step: '', status: 'pending'}]},
    {plan: Array.from({length: 51}, (_, i) => ({step: `s${i}`, status: 'pending'}))},
    {plan: [{step: 'a', status: 'pending', extra: 1}]},
  ])
    expect((await call(bad)).status).toBe('error');
  expect(saved).toHaveLength(1);
  // Without wired session state the tool is not offered.
  const bare = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: t => t,
  });
  expect(bare.descriptors().map(d => d.name)).not.toContain('update_plan');
});

test('the plan is durable, offered in Plan mode, pinned above the composer and survives a restart', async () => {
  const d = dirs();
  const first = await open(d, view => {
    if (!view.tools.includes('update_plan')) return {text: 'NO PLAN TOOL'};
    return view.results.length ? {text: 'PLANNED'} : {calls: [{name: 'update_plan', input: PLAN}]};
  });
  // Plan mode offers update_plan (agent.state) but never write tools.
  first.client.setMode('plan');
  await first.tui.submitPrompt('Plan the fix');
  await first.tui.idle();
  const offered = first.server.requests.find(r => r.body?.tools)?.body.tools.map((t: any) => t.function.name);
  expect(offered).toContain('update_plan');
  expect(offered).not.toContain('write');
  expect(first.tui.getTranscript().at(-1)!.content).toContain('PLANNED');
  expect(first.client.plan()).toMatchObject({explanation: 'Fix the bug', items: PLAN.plan});
  const frame = first.tui.computeFrameSnapshot().plainText;
  expect(frame).not.toContain('[----------]');
  expect(frame).toContain('☒ Reproduce the failure');
  expect(frame).toContain('☐ Fix the parser');
  expect(frame).toContain('☐ Run the tests');
  expect(frame).toContain('☒ Rewrite history');
  expect(frame).toContain('⏺ Update Todos');
  const id = first.client.activeSession()!.id;
  await first.close();

  const second = await open(d, () => ({text: 'OK'}), first.server);
  expect(second.client.plan()).toBeNull();
  second.client.resumeSession(id);
  expect(second.client.plan()?.items.map(i => i.status)).toEqual(['completed', 'in_progress', 'pending', 'cancelled']);
});

test('chat turn auto-settles final in_progress step on completion and clears settled todos when a new user turn begins', async () => {
  const d = dirs();
  let releaseTurn2!: () => void;
  const turn2Gate = new Promise<void>(resolve => {
    releaseTurn2 = resolve;
  });
  let round = 0;
  const sseServer = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.endsWith('/models')) {
        return Response.json({data: [{id: 'fixture-model', context_length: 128000}]});
      }
      round++;
      if (round === 1) {
        return new Response(
          `data: ${JSON.stringify({
            id: 'c1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_plan_last',
                      type: 'function',
                      function: {
                        name: 'update_plan',
                        arguments: JSON.stringify({
                          plan: [
                            {step: 'Regenerate diagrams', status: 'completed'},
                            {step: 'Apply login updates', status: 'completed'},
                            {
                              step: 'Write final v10.docx and v10_ban_in.pdf outputs',
                              status: 'in_progress',
                              activeForm: 'Writing final v10.docx and v10_ban_in.pdf outputs',
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          })}\n\ndata: ${JSON.stringify({
            id: 'c1',
            object: 'chat.completion.chunk',
            choices: [{index: 0, delta: {}, finish_reason: 'tool_calls'}],
            usage: {prompt_tokens: 10, completion_tokens: 10, total_tokens: 20},
          })}\n\ndata: [DONE]\n\n`,
          {headers: {'content-type': 'text/event-stream'}},
        );
      }
      if (round === 2) {
        return new Response(
          `data: ${JSON.stringify({
            id: 'c2',
            object: 'chat.completion.chunk',
            choices: [{index: 0, delta: {content: 'All outputs generated.'}, finish_reason: null}],
          })}\n\ndata: ${JSON.stringify({
            id: 'c2',
            object: 'chat.completion.chunk',
            choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
            usage: {prompt_tokens: 10, completion_tokens: 8, total_tokens: 18},
          })}\n\ndata: [DONE]\n\n`,
          {headers: {'content-type': 'text/event-stream'}},
        );
      }
      await turn2Gate;
      return new Response(
        `data: ${JSON.stringify({
          id: 'c3',
          object: 'chat.completion.chunk',
          choices: [{index: 0, delta: {content: 'Summary of edits.'}, finish_reason: null}],
        })}\n\ndata: ${JSON.stringify({
          id: 'c3',
          object: 'chat.completion.chunk',
          choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
          usage: {prompt_tokens: 10, completion_tokens: 6, total_tokens: 16},
        })}\n\ndata: [DONE]\n\n`,
        {headers: {'content-type': 'text/event-stream'}},
      );
    },
  });
  cleanup.push(() => sseServer.stop(true));

  const template = fixtureServer();
  cleanup.push(() => template.server.stop(true));
  const app = startup(d.home, {vault: memoryVault()});
  cleanup.push(async () => {
    await app.shutdownCommands();
    app.db.close();
  });
  app.registry.add({
    ...template.provider('chat', {id: 'plan-e2e', auth: 'none'}),
    baseURL: `http://127.0.0.1:${sseServer.port}/v1`,
  });
  await app.accounts.add('plan-e2e', 'fixture', {kind: 'none'});
  const backendClient = app.createCosmewClient(d.root);
  for (const step of ['theme', 'auth', 'security'] as const) backendClient.completeOnboardingStep(step);
  await backendClient.discoverModels();
  backendClient.selectModel('fixture-model');
  backendClient.trustWorkspace();
  backendClient.setToolsEnabled(true);

  const toHost = new Set<(msg: RemoteClientMessage) => void>();
  const toClient = new Set<(msg: RemoteBackendMessage) => void>();
  const host = new CosmewIpcHost(
    backendClient,
    {
      send(msg) {
        queueMicrotask(() => toClient.forEach(fn => fn(msg)));
      },
      onMessage(fn) {
        toHost.add(fn);
        return () => toHost.delete(fn);
      },
    },
    {detachOnDisconnect: true},
  );
  cleanup.push(() => host.dispose());

  const remote = await RemoteCosmewClient.connect(
    {
      send(msg) {
        queueMicrotask(() => toHost.forEach(fn => fn(msg)));
      },
      onMessage(fn) {
        toClient.add(fn);
        return () => toClient.delete(fn);
      },
      onExit: () => () => {},
      close: () => toClient.clear(),
    },
    {immutableSnapshotReads: true},
  );
  cleanup.push(() => remote.shutdown(50));

  const tui = await openSolid(remote as any, {width: 110, skipOnboarding: false, consent: false});
  cleanup.push(() => tui.shutdown());

  // Turn 1 hoàn tất không cần vòng solo closing call
  await tui.submitPrompt('Build v10 outputs');
  await tui.idle();
  await tui.flush();

  const sessionId = remote.activeSession()!.id;
  expect(remote.plan()?.items.map(item => item.status)).toEqual(['completed', 'completed', 'completed']);
  expect(app.conversations.loadPlan(sessionId)?.items.map(item => item.status)).toEqual([
    'completed',
    'completed',
    'completed',
  ]);
  expect(tui.frame()).toContain('☒ Write final v10.docx and v10_ban_in.pdf outputs');

  // Turn 2 bắt đầu câu hỏi mới -> không được hiện lại checklist cũ của Turn 1 dưới Working…
  await tui.type('bạn đã sửa những gì v');
  await tui.press('\r');
  await new Promise(resolve => setTimeout(resolve, 100));
  await tui.flush();
  const midTurn2Frame = tui.frame();
  expect(midTurn2Frame).not.toContain('Writing final v10.docx and v10_ban_in.pdf outputs');
  expect(midTurn2Frame).not.toContain('3/3 completed');
  expect(remote.plan()).toBeNull();

  releaseTurn2();
  await tui.idle();
});
