import {expect, spyOn, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CommandRuntime, ModelRequest} from '@cosmew/contracts';
import {promptCacheKey, ProviderAdapter} from '@cosmew/models';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {createExploratoryVerifier} from '../../apps/cli/src/bootstrap/verification-explorer';
import {fixtureFetch, memoryVault} from '../fixtures';

const parentTask = 'Inspect the workspace, then delegate the follow-up.';
const childTask = 'CHILD_TASK: inspect evidence.';
const resumedTask = 'RESUMED_TASK: report the evidence again.';

async function runFork(
  options: {
    protocol?: 'responses' | 'anthropic';
    fork?: boolean;
    otherModel?: boolean;
    otherAccount?: boolean;
    isolated?: boolean;
    testDenials?: boolean;
    resume?: boolean;
    customReasoningModel?: boolean;
  } = {},
) {
  const {
    protocol = 'responses',
    fork = true,
    otherModel,
    otherAccount,
    isolated,
    testDenials,
    resume,
    customReasoningModel,
  } = options;
  const modelId = customReasoningModel
    ? 'reasoning-deployment'
    : protocol === 'responses'
      ? 'gpt-5-mini'
      : 'claude-sonnet-4-5';
  const alternateModel = 'gpt-5-nano';
  const fixture = fixtureFetch();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-fork-cache-')));
  const project = join(root, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'AGENTS.md'), 'Project context for this fixture.');
  writeFileSync(join(project, 'note.txt'), 'Stable workspace evidence.');
  if (isolated) {
    for (const args of [
      ['init', '-b', 'main'],
      ['add', '.'],
      ['commit', '-m', 'fixture'],
    ]) {
      const result = Bun.spawnSync([
        'git',
        '-C',
        project,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ]);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    }
  }
  let executedCommands = 0;
  const commands: CommandRuntime = {
    id: 'fork-cache-fixture',
    label: 'Fork cache fixture',
    availability: () => ({ok: true}),
    async run() {
      executedCommands++;
      throw new Error('Unexpected shell execution');
    },
  };
  const fetch = (async (url, init) => {
    if (otherModel && new Request(url, init).method === 'GET')
      return Response.json({data: [{id: modelId}, {id: alternateModel}]});
    return fixture.fetch(url, init);
  }) as typeof globalThis.fetch;
  const app = startup(join(root, 'state'), {
    offline: true,
    permissions: {mode: 'acceptEdits'},
    vault: memoryVault(),
    skillsHome: root,
    memoriesHome: root,
    commands: () => commands,
    fetch,
  });
  const adapterStream = spyOn(ProviderAdapter.prototype, 'stream');
  try {
    fixture.set({
      modelName: modelId,
      script: view => {
        const body = fixture.requests.at(-1)!.body;
        const users = (body.input ?? body.messages).filter((message: {role?: string}) => message.role === 'user');
        if (JSON.stringify(users.at(-1)).includes(resumedTask)) return {text: 'Child resumed.'};
        if (JSON.stringify(users).includes(childTask)) {
          if (testDenials && !view.results.some(result => result.name === 'write'))
            return {
              calls: [
                {name: 'write', input: {path: 'unexpected.txt', content: 'must not execute'}},
                {name: 'exec_command', input: {cmd: 'echo unexpected'}},
              ],
            };
          return {text: 'Child finished.'};
        }
        if (!view.results.length) return {calls: [{name: 'read', input: {path: 'note.txt'}}]};
        const spawned = view.results.find(result => result.name === 'agent');
        if (!spawned)
          return {
            calls: [
              {
                name: 'agent',
                input: {
                  agent_type: 'explore',
                  description: 'Inspect evidence',
                  prompt: childTask,
                  fork_context: fork,
                  ...(otherModel ? {model: alternateModel} : {}),
                  ...(otherAccount ? {model: `${secondAccountId}:${modelId}`} : {}),
                  ...(isolated ? {isolation: 'worktree'} : {}),
                },
              },
            ],
          };
        if (resume) {
          const id = /agent_id: ([\w-]+)/.exec(spawned.content)?.[1];
          if (!id) throw new Error('Missing child session ID');
          if (!view.results.some(result => result.name === 'agent_message'))
            return {calls: [{name: 'agent_message', input: {id, message: resumedTask}}]};
          if (!view.results.some(result => result.name === 'agent_wait'))
            return {calls: [{name: 'agent_wait', input: {ids: [id]}}]};
        }
        return {text: 'Parent finished.'};
      },
    });
    app.registry.add(
      fixture.provider(protocol, {
        auth: 'none',
        ...(customReasoningModel ? {reasoning: {efforts: ['low']}} : {}),
      }),
    );
    const account = await app.accounts.add('fixture', 'main', {kind: 'none'});
    const secondAccountId = otherAccount ? (await app.accounts.add('fixture', 'other', {kind: 'none'})).id : '';
    const client = app.createFutrynClient(project);
    await client.discoverModels({accountId: account.id});
    if (otherAccount) await client.discoverModels({accountId: secondAccountId});
    client.selectModel(modelId, {accountId: account.id});
    client.setAdditionalInstructions('Parent session mode instruction.');
    client.setToolsEnabled(true);
    const unsubscribe = client.onInteractionEvent(event => {
      if (event.type !== 'permission.requested') return;
      const {approvalId, scopeHash, target} = event.request;
      const allow = resume && /^(agent_message|agent_wait): /.test(target);
      client.resolvePermission(approvalId, scopeHash, allow ? 'once' : 'deny');
    });
    try {
      for await (const _ of client.sendMessage(parentTask)) void _;
    } finally {
      unsubscribe();
    }

    const requests = adapterStream.mock.calls.map(([request]) => request);
    const childIndex = requests.findIndex(request =>
      request.messages.some(message => message.role === 'user' && message.content.includes(childTask)),
    );
    expect(childIndex).toBe(2);
    const child = requests[childIndex]!;
    const parent = requests[childIndex - 1]!;
    const wire = fixture.requests.filter(entry => entry.body?.stream);
    return {
      parent,
      child,
      parentWire: wire[1]!.body,
      childWire: wire[2]!.body,
      childFollowUp: testDenials ? requests[childIndex + 1] : undefined,
      resumed: requests.find(request => request.messages.at(-1)?.content === resumedTask),
      file: readFileSync(join(project, 'note.txt'), 'utf8'),
      unexpectedFile: existsSync(join(project, 'unexpected.txt')),
      executedCommands,
    };
  } finally {
    adapterStream.mockRestore();
    await app.shutdownCommands();
    app.db.close();
    rmSync(root, {recursive: true, force: true});
  }
}

test.each(['responses', 'anthropic'] as const)(
  '%s shares the exact parent request prefix for eligible forks',
  async protocol => {
    const {parent, child, parentWire, childWire} = await runFork({protocol});
    expect(parent.cacheKey).toBeTruthy();
    expect(child.cacheKey).toBe(parent.cacheKey);
    expect(parent.instructions).toContain('Parent session mode instruction.');
    expect(child.instructions).toBe(parent.instructions);
    expect(JSON.stringify(child.tools)).toBe(JSON.stringify(parent.tools));
    expect(parent.messages.some(message => message.content.includes('Project context for this fixture.'))).toBe(true);
    expect(
      parent.messages.some(
        message => message.role === 'tool' && message.content.includes('Stable workspace evidence.'),
      ),
    ).toBe(true);
    expect(JSON.stringify(child.messages.slice(0, parent.messages.length))).toBe(JSON.stringify(parent.messages));
    expect(child.messages).toHaveLength(parent.messages.length + 1);
    const task = child.messages.at(-1)!;
    expect(task.role).toBe('user');
    expect(task.content).toContain('You are an explore subagent');
    expect(task.content).toContain('Inherited parent conversation context');
    expect(task.content).toEndWith(childTask);
    expect(childWire.tools).toEqual(parentWire.tools);
    if (protocol === 'responses') {
      expect(childWire.prompt_cache_key).toBe(promptCacheKey(parent.cacheKey!));
      expect(childWire.input.slice(0, parentWire.input.length)).toEqual(parentWire.input);
    } else {
      expect(childWire.system).toEqual(parentWire.system);
      const blocks = (wire: typeof parentWire) =>
        wire.messages.flatMap((message: {role: string; content: Record<string, unknown>[]}) =>
          message.content.map(({cache_control: _cacheControl, ...content}) => ({role: message.role, ...content})),
        );
      expect(blocks(childWire).slice(0, blocks(parentWire).length)).toEqual(blocks(parentWire));
      expect(childWire.tools.at(-1).cache_control).toEqual({type: 'ephemeral'});
    }
  },
);

test('a forked explore child receives the parent schemas, and its write and shell calls are denied', async () => {
  const {child, childFollowUp, file, unexpectedFile, executedCommands} = await runFork({testDenials: true});
  expect(child.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['write', 'exec_command']));
  const denials = childFollowUp?.messages.slice(child.messages.length).filter(message => message.role === 'tool');
  expect(denials?.map(message => message.toolName)).toEqual(['write', 'exec_command']);
  for (const denial of denials ?? []) expect(denial.content).toStartWith('[denied: DENIED]');
  expect(file).toBe('Stable workspace evidence.');
  expect(unexpectedFile).toBe(false);
  expect(executedCommands).toBe(0);
});

test('a Responses fork preserves the system role of a custom model with a different child effort', async () => {
  const {parent, child, parentWire, childWire} = await runFork({customReasoningModel: true});
  expect(parent.reasoningEffort).toBeUndefined();
  expect(child.reasoningEffort).toBe('low');
  expect(childWire.reasoning.effort).toBe('low');
  expect(childWire.input.slice(0, parentWire.input.length)).toEqual(parentWire.input);
});

test.each([
  ['fresh child', {fork: false}],
  ['different model', {otherModel: true}],
  ['different account', {otherAccount: true}],
  ['worktree', {isolated: true}],
] as const)('%s gets a separate prompt cache prefix', async (_name, options) => {
  const {parent, child} = await runFork(options);
  expect(child.cacheKey).toBeTruthy();
  expect(child.cacheKey).not.toBe(parent.cacheKey);
  expect(child.instructions).not.toBe(parent.instructions);
  expect(child.instructions).toContain('You are an explore subagent');
  expect(child.tools.map(tool => tool.name)).not.toContain('write');
});

test('agent_message resumes an eligible fork with its own cache key, role instructions, and tools', async () => {
  const {parent, child, resumed} = await runFork({resume: true});
  expect(child.cacheKey).toBe(parent.cacheKey);
  expect(resumed?.cacheKey).toBeTruthy();
  expect(resumed?.cacheKey).not.toBe(parent.cacheKey);
  expect(resumed?.instructions).toContain('You are an explore subagent');
  expect(resumed?.tools.map(tool => tool.name)).not.toContain('write');
  expect(resumed?.messages.some(message => message.role === 'user' && message.content.endsWith(childTask))).toBe(true);
});

test('each QA run uses one non-empty cache key across its steps', async () => {
  const requests: ModelRequest[] = [];
  const verifier = createExploratoryVerifier({
    async *stream(request) {
      requests.push(request);
      if (request.tools.length)
        yield {type: 'toolCallComplete', call: {id: request.requestId, name: 'read', input: {path: 'note.txt'}}};
      else yield {type: 'textDelta', text: '{"status":"unknown","summary":"No decisive evidence.","evidenceIds":[]}'};
      yield {
        type: 'completed',
        finishReason: request.tools.length ? 'tool-calls' : 'stop',
        usage: {inputTokens: 100, outputTokens: 10, costUSD: null},
      };
    },
    tools: {
      descriptors: () => [
        {name: 'read', capability: 'fs.read', description: 'Read a file', inputSchema: {type: 'object'}},
      ],
      invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: 'Fixture evidence.'}),
    },
  });
  const review = () =>
    verifier.review(
      {
        selection: {accountId: 'fixture', modelId: 'fixture'},
        observationPacket: 'Inspect the workspace.',
        budget: {maxSteps: 3, maxToolCalls: 3, maxDurationMs: 10_000, maxTokens: 30_000},
        qaMode: 'readonly',
      },
      new AbortController().signal,
    );
  await review();
  expect(requests).toHaveLength(3);
  const firstKey = requests[0]?.cacheKey;
  expect(firstKey).toBeTruthy();
  expect(requests.splice(0).map(request => request.cacheKey)).toEqual([firstKey, firstKey, firstKey]);
  await review();
  expect(requests).toHaveLength(3);
  const secondKey = requests[0]?.cacheKey;
  expect(secondKey).toBeTruthy();
  expect(secondKey).not.toBe(firstKey);
  expect(requests.map(request => request.cacheKey)).toEqual([secondKey, secondKey, secondKey]);
});
