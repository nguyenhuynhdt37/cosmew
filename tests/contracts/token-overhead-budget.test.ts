import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {providerSchema, type CommandRuntime} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {EXEC_LIMITS, ToolDispatcher, execDescriptor} from '@cosmew/tools';
import {explorationGuidance} from '@cosmew/core';
import {WorkspaceRoot} from '@cosmew/workspace';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault, scriptedView, type ScriptedView} from '../fixtures';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const wireBytes = (descriptor: {name: string; description: string; inputSchema: Record<string, unknown>}) =>
  Buffer.byteLength(
    JSON.stringify({name: descriptor.name, description: descriptor.description, inputSchema: descriptor.inputSchema}),
    'utf8',
  );

test('EXEC_LIMITS default output token budget is 8_000 while keeping 20_000 ceiling', () => {
  expect(EXEC_LIMITS.defaultOutputTokens).toBe(8_000);
  expect(EXEC_LIMITS.maxOutputTokens).toBe(20_000);
});

test('built-in tool descriptors stay within wire byte budgets', () => {
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(process.cwd()),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: text => text,
    skills: {instructions: () => 'catalog'} as never,
    memories: {} as never,
    outputArchive: {
      store: {} as never,
      scope: () => ({workspace: '.', session: 'budget-check'}),
      permissionContext: () => '',
    },
    commands: {
      id: 'stub',
      label: 'Stub',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: [],
        network: false,
        tty: true,
        unsandboxed: true,
        shells: ['bash'],
        tools: [],
      }),
      run: async () => ({kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 0}),
      writeStdin: async () => ({kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 0}),
    } as never,
    codeIntel: {available: () => true} as never,
    web: {search: async () => []} as never,
    agentState: {
      updatePlan: () => {},
      askUser: async () => ({kind: 'dismissed'}),
      canAskUser: () => true,
      exitPlan: async () => ({kind: 'approved'}),
    } as never,
    subagents: {
      spawn: async () => ({}) as never,
      sendMessage: async () => ({}) as never,
      wait: async () => ({}) as never,
      close: async () => ({}) as never,
    } as never,
  });

  const descriptors = dispatcher.descriptors();
  const byName = new Map(descriptors.map(d => [d.name, wireBytes(d)]));
  const totalBytes = descriptors.reduce((sum, d) => sum + wireBytes(d), 0);

  expect(totalBytes).toBeLessThanOrEqual(11_150);
  expect(byName.get('exec_command')).toBeLessThanOrEqual(1_230);
  expect(Buffer.byteLength(execDescriptor.description, 'utf8')).toBeLessThanOrEqual(255);
  expect(byName.get('read')).toBeLessThanOrEqual(645);
  expect(byName.get('glob')).toBeLessThanOrEqual(280);
  expect(byName.get('grep')).toBeLessThanOrEqual(835);
  expect(byName.get('memory')).toBeLessThanOrEqual(580);
  expect(byName.get('request_user_input')).toBeLessThanOrEqual(825);
  expect(byName.get('update_plan')).toBeLessThanOrEqual(545);

  const planDispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(process.cwd()),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: text => text,
    skills: {instructions: () => 'catalog'} as never,
    memories: {} as never,
    outputArchive: {
      store: {} as never,
      scope: () => ({workspace: '.', session: 'budget-check-23'}),
      permissionContext: () => '',
    },
    commands: {
      id: 'stub',
      label: 'Stub',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: [],
        network: false,
        tty: true,
        unsandboxed: true,
        shells: ['bash'],
        tools: [],
      }),
      run: async () => ({kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 0}),
      writeStdin: async () => ({kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 0}),
    } as never,
    codeIntel: {available: () => true} as never,
    web: {search: async () => []} as never,
    agentState: {
      updatePlan: () => {},
      askUser: async () => ({kind: 'dismissed'}),
      canAskUser: () => true,
      canEnterPlanMode: () => true,
      enterPlanMode: () => ({mode: 'plan'}),
      canWritePlan: () => true,
      savePlanDraft: () => ({revision: 1}),
      canProposePlan: () => true,
      proposePlan: async () => ({kind: 'approved'}),
    } as never,
    subagents: {
      spawn: async () => ({}) as never,
      sendMessage: async () => ({}) as never,
      wait: async () => ({}) as never,
      close: async () => ({}) as never,
    } as never,
  });
  const full23 = planDispatcher.descriptors();
  expect(full23).toHaveLength(23);
  const full23Bytes = full23.reduce((sum, d) => sum + wireBytes(d), 0);
  const full23Names = full23.map(d => d.name);
  const full23GuidanceBytes = Buffer.byteLength(explorationGuidance(full23Names), 'utf8');
  expect(full23Bytes).toBeLessThanOrEqual(11_960);
  expect(full23GuidanceBytes).toBeLessThanOrEqual(9_600);
  expect(full23Bytes + full23GuidanceBytes).toBeLessThanOrEqual(21_600);
  for (const modelId of ['gpt-5.4', 'claude-sonnet-4-6', 'gemini-2.5-pro', 'deepseek-v3']) {
    const familyGuidanceBytes = Buffer.byteLength(explorationGuidance(full23Names, {}, undefined, modelId), 'utf8');
    expect(familyGuidanceBytes).toBeLessThanOrEqual(9_600);
    expect(full23Bytes + familyGuidanceBytes).toBeLessThanOrEqual(21_600);
  }

  const restrictedRules = {
    allow: [],
    ask: [],
    deny: [
      'Bash',
      'Tool(agent)',
      'WebSearch',
      'Tool(web_fetch)',
      'Tool(memory)',
      'Tool(skill)',
      'Tool(inspect_settings)',
    ],
  };
  const restrictedDispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(process.cwd()),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: text => text,
    skills: {instructions: () => 'catalog'} as never,
    memories: {} as never,
    outputArchive: {
      store: {} as never,
      scope: () => ({workspace: '.', session: 'budget-check-restricted'}),
      permissionContext: () => '',
    },
    permissionRules: () => restrictedRules,
    commands: {
      id: 'stub',
      label: 'Stub',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: [],
        network: false,
        tty: true,
        unsandboxed: true,
        shells: ['bash'],
        tools: [],
      }),
      run: async () => ({kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 0}),
      writeStdin: async () => ({kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 0}),
    } as never,
    codeIntel: {available: () => true} as never,
    web: {search: async () => []} as never,
    agentState: {
      updatePlan: () => {},
      askUser: async () => ({kind: 'dismissed'}),
      canAskUser: () => true,
      canEnterPlanMode: () => true,
      enterPlanMode: () => ({mode: 'plan'}),
      canWritePlan: () => true,
      savePlanDraft: () => ({revision: 1}),
      canProposePlan: () => true,
      proposePlan: async () => ({kind: 'approved'}),
    } as never,
    subagents: {
      spawn: async () => ({}) as never,
      sendMessage: async () => ({}) as never,
      wait: async () => ({}) as never,
      close: async () => ({}) as never,
    } as never,
  });
  const restricted = restrictedDispatcher.descriptors();
  const restrictedNames = restricted.map(d => d.name);
  for (const hidden of [
    'exec_command',
    'write_stdin',
    'agent',
    'agent_message',
    'agent_wait',
    'agent_close',
    'web_search',
    'web_fetch',
    'memory',
    'skill',
    'inspect_settings',
  ]) {
    expect(restrictedNames).not.toContain(hidden);
  }
  const restrictedGuidance = explorationGuidance(restrictedNames);
  expect(restrictedGuidance).toContain('No command tool.');
  expect(restrictedGuidance).toContain('trust applied change receipts without re-reading unchanged edits');
  const restrictedWireBytes =
    restricted.reduce((sum, d) => sum + wireBytes(d), 0) + Buffer.byteLength(restrictedGuidance, 'utf8');
  expect(full23Bytes + full23GuidanceBytes - restrictedWireBytes).toBeGreaterThanOrEqual(6_000);
});

test('subagents omit the full skill catalog and skill tool while still loading explicitly mentioned skills', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-subagent-skills-')));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  const project = join(root, 'project');
  const home = join(root, 'home');
  const state = join(home, '.futryn');
  mkdirSync(join(project, '.cosmew/skills/demo-skill'), {recursive: true});
  mkdirSync(join(project, '.cosmew/skills/other-skill'), {recursive: true});
  mkdirSync(state, {recursive: true, mode: 0o700});
  writeFileSync(
    join(project, '.cosmew/skills/demo-skill/SKILL.md'),
    '---\nname: demo-skill\ndescription: DEMO_CATALOG_MARKER\n---\nEXPLICIT_DEMO_SKILL_BODY\n',
  );
  writeFileSync(
    join(project, '.cosmew/skills/other-skill/SKILL.md'),
    '---\nname: other-skill\ndescription: OTHER_CATALOG_MARKER\n---\nOTHER_SKILL_BODY\n',
  );

  const commandRuntime: CommandRuntime = {
    id: 'test-stub',
    label: 'Test Stub',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['read-only', 'workspace-write', 'danger-full-access'],
      network: false,
      tty: false,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    async run() {
      return {kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 1};
    },
  };

  let parentView: (ScriptedView & {user: string[]}) | undefined;
  let plainChildView: (ScriptedView & {user: string[]}) | undefined;
  let explicitChildView: (ScriptedView & {user: string[]}) | undefined;
  let callCounter = 0;

  const fetchFixture = (async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'GET') {
      return Response.json({data: [{id: 'fixture-model', supported_parameters: ['tools']}]});
    }
    const body = await request.json();
    const user = (body.messages ?? [])
      .filter((m: {role?: string}) => m.role === 'user')
      .map((m: {content?: unknown}) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
    const view = {...scriptedView('chat', body), user};
    if (!body.stream) {
      return Response.json({
        id: 'probe',
        object: 'chat.completion',
        created: 123,
        model: 'fixture-model',
        choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 4, completion_tokens: 2, total_tokens: 6},
      });
    }

    let reply: {text?: string; calls?: {id: string; name: string; input: unknown}[]};
    if (view.system.includes('You are an explore subagent')) {
      if (user.some((text: string) => text.includes('EXPLICIT_CHILD_PROMPT'))) {
        explicitChildView = view;
        reply = {text: 'explicit child done'};
      } else {
        plainChildView = view;
        reply = {text: 'plain child done'};
      }
    } else {
      parentView ??= view;
      if (!view.results.length) {
        reply = {
          calls: [
            {
              id: 'child-plain',
              name: 'agent',
              input: {
                agent_type: 'explore',
                description: 'plain inspect',
                prompt: 'Inspect workspace without skills.',
              },
            },
            {
              id: 'child-explicit',
              name: 'agent',
              input: {
                agent_type: 'explore',
                description: 'explicit skill inspect',
                prompt: 'EXPLICIT_CHILD_PROMPT use $demo-skill for this task.',
              },
            },
          ],
        };
      } else {
        reply = {text: 'parent done'};
      }
    }

    const base = {id: `chunk-${++callCounter}`, object: 'chat.completion.chunk', created: 123, model: 'fixture-model'};
    const toolCalls = reply.calls?.map((c, index) => ({
      index,
      id: c.id,
      type: 'function',
      function: {name: c.name, arguments: JSON.stringify(c.input)},
    }));
    const packets = [
      {
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              ...(reply.text ? {content: reply.text} : {}),
              ...(toolCalls?.length ? {tool_calls: toolCalls} : {}),
            },
            finish_reason: null,
          },
        ],
      },
      {
        ...base,
        choices: [{index: 0, delta: {}, finish_reason: toolCalls?.length ? 'tool_calls' : 'stop'}],
        usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15},
      },
    ];
    return new Response(packets.map(p => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n', {
      headers: {'content-type': 'text/event-stream'},
    });
  }) as typeof globalThis.fetch;

  const app = startup(state, {
    permissions: {mode: 'acceptEdits'},
    vault: memoryVault(),
    fetch: fetchFixture,
    skillsHome: home,
    memoriesHome: home,
    commands: () => commandRuntime,
  });
  cleanup.push(async () => {
    await app.shutdownCommands();
    app.db.close();
  });
  app.registry.add(
    providerSchema.parse({
      id: 'fixture',
      name: 'Fixture',
      protocol: 'chat',
      baseURL: 'https://fixture.invalid/v1',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    }),
  );
  await app.accounts.add('fixture', 'main', {kind: 'none'});
  const client = app.createFutrynClient(project);
  await client.discoverModels();
  client.selectModel('fixture-model');
  client.setToolsEnabled(true);

  for await (const _ of client.sendMessage('Run both subagents')) {
  }

  expect(parentView).toBeDefined();
  expect(parentView!.tools).toContain('skill');
  expect(parentView!.user.join('\n')).toContain('DEMO_CATALOG_MARKER');
  expect(parentView!.user.join('\n')).toContain('OTHER_CATALOG_MARKER');

  expect(plainChildView).toBeDefined();
  expect(plainChildView!.tools).not.toContain('skill');
  expect(plainChildView!.user.join('\n')).not.toContain('DEMO_CATALOG_MARKER');
  expect(plainChildView!.user.join('\n')).not.toContain('OTHER_CATALOG_MARKER');

  expect(explicitChildView).toBeDefined();
  expect(explicitChildView!.tools).not.toContain('skill');
  expect(explicitChildView!.user.join('\n')).toContain('EXPLICIT_DEMO_SKILL_BODY');
  expect(explicitChildView!.user.join('\n')).not.toContain('OTHER_CATALOG_MARKER');
});
