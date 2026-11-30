import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {providerPresets} from '@cosmew/models';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function direct(toolsCapability: 'supported' | 'unsupported' | 'unknown') {
  const dir = mkdtempSync(join(tmpdir(), 'futryn-status-tools-'));
  const app = startup(dir, {vault: memoryVault()});
  cleanups.push(() => {
    app.db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  app.registry.add(providerPresets.find(p => p.id === 'openai')!);
  const key = crypto.randomUUID();
  await app.vault.set(key, 'sk-fixture-key');
  const account = await app.accounts.add('openai', 'direct', {kind: 'keyring', key}, 'sk-fixture-key');
  const client = app.createFutrynClient(dir);
  client.addManualModel('gpt-fixture', account.id);
  client.selectModel('gpt-fixture');
  app.settings.update(s => {
    const model = s.catalogs.find(c => c.accountId === account.id)!.models.find(m => m.id === 'gpt-fixture')!;
    model.capabilities.tools = toolsCapability;
  });
  return {app, client, account};
}

test('status lists Futryn tools only when consent, a Futryn-run backend and a tools-capable model all hold', async () => {
  const {client} = await direct('supported');
  // No folder consent: nothing is offered and the status says so.
  expect(client.status()).toMatchObject({toolsEnabled: false, workspaceReadStatus: 'disabled'});
  expect(client.availableTools()).toEqual([]);
  client.setToolsEnabled(true);
  expect(client.status()).toMatchObject({toolsEnabled: true, workspaceReadStatus: 'read-only'});
  expect(client.status().executionBackend?.kind).toBe('hannes');
  expect(client.availableTools()).toContain('read');
});

test('a model that cannot call tools gets no tool list and toolsEnabled false, even with folder consent', async () => {
  const {client} = await direct('unsupported');
  client.setToolsEnabled(true);
  expect(client.status()).toMatchObject({toolsEnabled: false, workspaceReadStatus: 'unavailable'});
  expect(client.availableTools()).toEqual([]);
});

test('model requests select edit tools by model ID while host command-file creation still uses apply_patch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-edit-tools-'));
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace);
  const seen: {model: string; tools: {function: {name: string}}[]; messages: {role: string; content: string}[]}[] = [];
  const fetchFixture = (async (_input, init) => {
    if (init?.body) {
      const body = JSON.parse(String(init.body)) as (typeof seen)[number];
      if (body.tools?.length) seen.push(body);
    }
    return new Response(
      'data: {"id":"edit-tools","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      {headers: {'content-type': 'text/event-stream'}},
    );
  }) as typeof fetch;
  const app = startup(join(dir, 'state'), {offline: true, vault: memoryVault(), fetch: fetchFixture});
  cleanups.push(async () => {
    await app.shutdownCommands();
    app.db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  app.registry.add({
    id: 'fixture',
    name: 'Fixture',
    protocol: 'chat',
    baseURL: 'https://fixture.invalid/v1',
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
  });
  const account = await app.accounts.add('fixture', 'Fixture', {kind: 'none'});
  const client = app.createFutrynClient(workspace);
  client.setToolsEnabled(true);
  const cases = [
    ['gpt-5.2', true],
    ['openai/o3-mini', true],
    ['codex-mini-latest', true],
    ['gemini-2.5-pro', false],
    ['deepseek/deepseek-chat', false],
    ['bedrock/us.anthropic.claude-sonnet-4-5-v1:0', false],
    ['example/opaque-model', true],
    ['claude-sonnet-4-5', false],
  ] as const;
  for (const [id, patchOffered] of cases) {
    client.addManualModel(id, account.id);
    client.selectModel(id);
    for await (const _ of client.sendMessage('Reply OK.')) {
      /* drain */
    }
    const request = seen.at(-1)!;
    expect(request.model).toBe(id);
    const names = request.tools.map(tool => tool.function.name);
    expect(names).toEqual(expect.arrayContaining(['edit', 'multiedit', 'write']));
    expect(names.includes('apply_patch')).toBe(patchOffered);
    expect(client.availableTools().includes('apply_patch')).toBe(patchOffered);
    expect(request.messages.filter(m => m.role === 'system').some(m => m.content.includes('apply_patch'))).toBe(
      patchOffered,
    );
  }

  client.setPermissionMode('acceptEdits');
  const content = 'Write a short changelog.\n';
  expect(await client.createCommandFile('changelog.md', content)).toMatchObject({
    name: 'apply_patch',
    status: 'ok',
  });
  expect(readFileSync(join(workspace, 'changelog.md'), 'utf8')).toBe(content);
});

test('hooks report active support with empty default list and MCP exposes management capability flags', async () => {
  const {client} = await direct('supported');
  expect(client.hooks()).toEqual({supported: true, enabled: true, hooks: [], untrustedPendingCount: 0});
  expect(client.capabilities()).toMatchObject({
    generalToolsExecution: 'implemented',
    hooks: 'implemented',
    delegatedSubagents: 'implemented',
  });
  const report = client.mcpServers();
  expect(report.supported).toEqual({stdioManagement: true, oauthManagement: true});
  expect(report.servers.every(server => typeof server.toolCount === 'number')).toBe(true);
  expect(client.sendQueuedNow()).toBe('idle');
  expect(client.retractQueuedInput()).toBe('');
});

test('SDK queued snapshot includes durable inbox and retract returns text once', async () => {
  const {app, client} = await direct('supported');
  const session = client.createSession();
  app.conversations.enqueueNextTurn(session.id, 'first');
  app.conversations.enqueueNextTurn(session.id, 'second');
  expect(client.queuedInput().map(p => p.content)).toEqual(['first', 'second']);
  const copy = client.queuedInput() as {steerId: string; content: string}[];
  copy[0]!.content = 'changed by caller';
  expect(client.queuedInput()[0]!.content).toBe('first');
  expect(client.retractQueuedInput()).toBe('first\nsecond');
  expect(client.queuedInput()).toEqual([]);
  expect(client.retractQueuedInput()).toBe('');
});
