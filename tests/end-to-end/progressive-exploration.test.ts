import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
/** User budgets used by the budget tests (ADR 0030); there is no default ceiling. */
const MAX_TOOL_ROUNDS = 16,
  MAX_TOOL_CALLS = 32;
import type {ModelEvent} from '@cosmew/contracts';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {
  fixtureServer,
  hasEnabledTools,
  memoryVault,
  scriptedView,
  type ScriptedReply,
  type ScriptedView,
} from '../fixtures';

/**
 * Task 02 (ADR 0020). The "model" here is a deterministic policy: each reply is computed only from
 * the request that reached the fixture server, i.e. from the tool results Futryn really sent back.
 * It contains no file path of the fixture repository except the discovery pattern, so a correct
 * sequence proves the results arrived, were paired with their calls, and could drive the next step.
 */
const denied = (content: string) => /^\[(denied|error)/.test(content);
function explorer(view: ScriptedView): ScriptedReply {
  const results = view.results;
  const last = results.at(-1);
  if (!last) return {calls: [{name: 'glob', input: {pattern: '**/routes.*'}}]};
  if (denied(last.content))
    return {text: `MISSING: ${last.input.path ?? last.name} could not be read: ${last.content}`};
  if (!hasEnabledTools(view)) return {text: 'MISSING: tools were withdrawn before the definition was found'};
  if (last.name === 'glob') {
    const path = last.content
      .split('\n')
      .map(line => line.trim())
      .find(line => /(^|\/)routes\.\w+$/.test(line));
    return path ? {calls: [{name: 'read', input: {path}}]} : {text: 'MISSING: no routes file found'};
  }
  const reads = results.filter(r => r.name === 'read');
  const imported = /import\s*\{\s*(\w+)\s*\}\s*from\s*'\.\/([\w.-]+)'/.exec(reads[0]!.content);
  if (!imported) return {text: `MISSING: ${reads[0]!.input.path} imports nothing to follow`};
  if (reads.length === 1)
    return {
      calls: [
        {
          name: 'read',
          input: {path: join(dirname(last.input.path), imported[2] + (/\.\w+$/.test(imported[2]!) ? '' : '.ts'))},
        },
      ],
    };
  const definition = last.content.split('\n').find(line => line.includes(`function ${imported[1]}`));
  return {
    text: definition
      ? `${imported[1]} is defined in ${last.input.path}: ${definition.replace(/^\s*\d+\t/, '').trim()}`
      : `MISSING: ${imported[1]} is not defined in ${last.input.path}`,
  };
}

/** exec_command is offered only where its OS sandbox is verified (ADR 0022). */
const OFFERED = [
  'read',
  'glob',
  'grep',
  'memory',
  'inspect_settings',
  'tool_output',
  'apply_patch',
  'edit',
  'multiedit',
  'write',
  'update_plan',
  'web_search',
  'web_fetch',
  'lsp',
  'agent',
  'agent_message',
  'agent_wait',
  'agent_close',
];

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

async function make(
  script: (view: ScriptedView) => ScriptedReply,
  files: Record<string, string>,
  protocol: 'chat' | 'anthropic' = 'chat',
) {
  const home = mkdtempSync(join(tmpdir(), 'futryn-explore-home-'));
  const ws = mkdtempSync(join(tmpdir(), 'futryn-explore-ws-'));
  cleanup.push(
    () => rmSync(home, {recursive: true, force: true}),
    () => rmSync(ws, {recursive: true, force: true}),
  );
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(ws, path)), {recursive: true});
    writeFileSync(join(ws, path), text);
  }
  const server = fixtureServer();
  server.set({script});
  cleanup.push(() => server.server.stop(true));
  const app = startup(home, {vault: memoryVault(), skillsHome: home, memoriesHome: home});
  cleanup.push(() => app.db.close());
  app.registry.add(server.provider(protocol, {id: 'tooly', auth: 'none'}));
  await app.accounts.add('tooly', 'main', {kind: 'none'});
  const client = app.createFutrynClient(ws);
  await client.discoverModels();
  client.selectModel('fixture-model');
  client.setToolsEnabled(true); // what folder consent does in the TUI
  /** Model requests only (catalog GETs excluded), as the scripted model saw them. */
  const views = () => server.requests.filter(r => r.body?.messages).map(r => scriptedView(protocol, r.body));
  const audit = () =>
    app.db.query('SELECT tool, target, phase, outcome FROM tool_audit ORDER BY rowid').all() as {
      tool: string;
      target: string | null;
      phase: string;
      outcome: string | null;
    }[];
  const targets = () =>
    audit()
      .filter(r => r.phase === 'completed')
      .map(r => `${r.tool} ${r.target}`);
  return {app, client, server, ws, views, audit, targets};
}
async function ask(client: Awaited<ReturnType<typeof make>>['client'], text: string, signal?: AbortSignal) {
  const events: ModelEvent[] = [];
  let answer = '';
  for await (const event of client.sendMessage(text, {signal})) {
    events.push(event);
    if (event.type === 'textDelta') answer += event.text;
  }
  return {events, answer};
}

const repository = {
  'src/routes.ts':
    "import { verifyToken } from './service';\n\nexport function login(request: { token: string }) {\n  return verifyToken(request.token);\n}\n",
  'src/service.ts': "export function verifyToken(token: string) { return token === 'SERVICE_MARKER'; }\n",
  'src/billing.ts': "export const invoice = 'UNRELATED_MARKER';\n",
};

for (const protocol of ['chat', 'anthropic'] as const)
  test(`${protocol}: discovery, then each read is chosen from the previous result; unrelated files stay unread`, async () => {
    const c = await make(explorer, repository, protocol);
    const {answer, events} = await ask(c.client, 'How does the login route check tokens?');
    expect(answer).toBe(
      "verifyToken is defined in src/service.ts: export function verifyToken(token: string) { return token === 'SERVICE_MARKER'; }",
    );
    // The dispatcher ran exactly these, in this order; billing.ts was never touched.
    expect(c.targets()).toEqual(['glob .', 'read src/routes.ts', 'read src/service.ts']);
    expect(JSON.stringify(c.server.requests)).not.toContain('UNRELATED_MARKER');
    // Each later request carried every earlier result, joined to its own call.
    const views = c.views();
    expect(views.map(v => v.results.length)).toEqual([0, 1, 2, 3]);
    for (const view of views) {
      expect(view.orphanResults).toBe(0);
      expect(view.unansweredCalls).toBe(0);
      expect(view.tools).toEqual(OFFERED);
    }
    const final = views.at(-1)!;
    expect(final.results.map(r => [r.name, r.input.path ?? r.input.pattern])).toEqual([
      ['glob', '**/routes.*'],
      ['read', 'src/routes.ts'],
      ['read', 'src/service.ts'],
    ]);
    expect(final.results[1]!.content).toContain("from './service'");
    expect(final.results[2]!.content).toContain('SERVICE_MARKER');
    // Host guidance sits in the system channel of every round and holds no repository text.
    for (const view of views) {
      expect(view.system).toContain(
        'read enough surrounding context (definitions, callers, related tests), batch independent calls',
      );
      expect(view.system).not.toContain('Turn budget:');
      expect(view.system).not.toMatch(/(?:at most|max) \d+ (?:tool calls|calls|request rounds|rounds)/);
      expect(view.system).toContain('Keep using tools until done/blocked.');
      expect(view.system).not.toContain('verifyToken');
    }
    // UI events pair up the same way.
    const calls = events.flatMap(e => (e.type === 'toolCallComplete' ? [e.call.id] : []));
    expect(events.flatMap(e => (e.type === 'toolResult' ? [e.result.callId] : []))).toEqual(calls);
    // Durable history keeps call → result order, so a resumed session sends the same pairs.
    const saved = c.app.conversations.get(c.client.activeSession()!.id)!.messages;
    expect(saved.map(m => m.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
      'tool',
      'assistant',
      'tool',
      'assistant',
    ]);
    for (let i = 1; i < 7; i += 2) expect(saved[i + 1]!.toolCallId).toBe(saved[i]!.toolCalls![0]!.id);
    expect(JSON.stringify(saved)).not.toContain('read only needed ranges, follow real refs, batch independent calls');
  });

test('negative: when routes.ts points elsewhere the model follows the new evidence, not service.ts', async () => {
  const c = await make(explorer, {
    ...repository,
    'src/routes.ts':
      "import { verifyToken } from './token-check';\n\nexport const login = (token: string) => verifyToken(token);\n",
    'src/token-check.ts':
      "export function verifyToken(token: string) { return token.length > 0 && 'TOKEN_CHECK_MARKER'; }\n",
  });
  const {answer} = await ask(c.client, 'How does the login route check tokens?');
  expect(answer).toContain('verifyToken is defined in src/token-check.ts');
  expect(answer).toContain('TOKEN_CHECK_MARKER');
  expect(c.targets()).toEqual(['glob .', 'read src/routes.ts', 'read src/token-check.ts']);
  expect(JSON.stringify(c.server.requests)).not.toContain('SERVICE_MARKER');
});

test('missing evidence is reported: the followed file does not exist', async () => {
  const c = await make(explorer, {
    'src/routes.ts': "import { verifyToken } from './gone';\nexport const login = verifyToken;\n",
  });
  const {answer} = await ask(c.client, 'How does the login route check tokens?');
  expect(answer).toStartWith('MISSING: src/gone.ts could not be read');
  expect(c.views()).toHaveLength(4); // no retry loop after the failed read
});

test('independent reads are batched in one model round and each result keeps its own call', async () => {
  const batch = (view: ScriptedView): ScriptedReply =>
    view.results.length
      ? {text: view.results.map(r => `${r.input.path}=${r.content.replace(/^\s*\d+\t/, '')}`).join(';')}
      : {
          calls: [
            {name: 'read', input: {path: 'a.txt'}},
            {name: 'read', input: {path: 'b.txt'}},
            {name: 'grep', input: {pattern: 'gamma'}},
          ],
        };
  const c = await make(batch, {'a.txt': 'alpha\n', 'b.txt': 'beta\n', 'c.txt': 'gamma\n'});
  const {answer} = await ask(c.client, 'compare');
  expect(c.views()).toHaveLength(2); // three calls, one round trip
  expect(answer).toStartWith('a.txt=alpha;b.txt=beta;');
  const final = c.views()[1]!;
  expect(final.results.map(r => r.name)).toEqual(['read', 'read', 'grep']);
  expect(final.results[2]!.content).toContain('c.txt:1');
  expect(final.orphanResults + final.unansweredCalls).toBe(0);
  const saved = c.app.conversations.get(c.client.activeSession()!.id)!.messages;
  expect(saved.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'tool', 'assistant']);
  expect(saved.slice(2, 5).map(m => m.toolCallId)).toEqual(saved[1]!.toolCalls!.map(call => call.id));
});

test('permission denial ends that path: the secret never leaves and the model reports it', async () => {
  const c = await make(explorer, {
    'src/routes.ts': "import { verifyToken } from './signing.key';\nexport const login = verifyToken;\n",
    'src/signing.key': 'KEY_MATERIAL_MARKER\n',
  });
  const turn = ask(c.client, 'How does the login route check tokens?');
  const end = Date.now() + 4000;
  while (!c.client.listPendingPermissions().length && Date.now() < end) await Bun.sleep(10);
  const pending = c.client.listPendingPermissions();
  expect(pending).toHaveLength(1);
  expect(pending[0]!.target).toBe('src/signing.key');
  c.client.resolvePermission(pending[0]!.approvalId, pending[0]!.scopeHash, 'deny');
  const {answer} = await turn;
  expect(answer).toStartWith('MISSING: src/signing.key could not be read: [denied: DENIED]');
  expect(JSON.stringify(c.server.requests)).not.toContain('KEY_MATERIAL_MARKER');
  expect(c.views()).toHaveLength(4); // glob, read routes, denied read, answer: no retry
  expect(c.client.listToolGrants()).toEqual([]);
});

test('cancellation between rounds stops the loop and commits no partial tool history', async () => {
  const abort = new AbortController();
  const c = await make(view => {
    if (view.results.length === 2) abort.abort();
    return explorer(view);
  }, repository);
  await expect(ask(c.client, 'How does the login route check tokens?', abort.signal)).rejects.toMatchObject({
    code: 'CANCELLED',
  });
  expect(c.targets()).toEqual(['glob .', 'read src/routes.ts']); // service.ts was requested by the model but never read
  const saved = c.app.conversations.get(c.client.activeSession()!.id)!.messages;
  expect(saved.some(m => m.role === 'tool' || m.toolCalls)).toBe(false);
  // The conversation is usable afterwards.
  c.server.set({script: () => ({text: 'still here'})});
  expect((await ask(c.client, 'hello')).answer).toBe('still here');
});

/** A dependency chain longer than any budget: every file names the next one. */
const chain = Object.fromEntries(
  Array.from({length: 40}, (_, i) => [`chain/f${i + 1}.txt`, `next: chain/f${i + 2}.txt\n`]),
);
const follow = (view: ScriptedView): ScriptedReply => {
  const read = view.results.filter(r => !denied(r.content));
  if (!hasEnabledTools(view))
    return {
      text: `STOPPED after ${read.length} files; ${/next: (\S+)/.exec(read.at(-1)!.content)![1]} and later were not inspected`,
    };
  return {
    calls: [{name: 'read', input: {path: read.length ? /next: (\S+)/.exec(read.at(-1)!.content)![1] : 'chain/f1.txt'}}],
  };
};

test(`user round budget: after ${MAX_TOOL_ROUNDS} tool rounds the tools are withdrawn, the model is told, and it reports the gap`, async () => {
  const c = await make(follow, chain);
  c.client.setTurnBudget({maxSteps: MAX_TOOL_ROUNDS});
  const {answer} = await ask(c.client, 'follow the chain');
  const views = c.views();
  expect(views).toHaveLength(MAX_TOOL_ROUNDS + 1);
  expect(views.slice(0, -1).every(v => hasEnabledTools(v) && v.tools.length === OFFERED.length)).toBe(true);
  const final = views.at(-1)!;
  expect(hasEnabledTools(final)).toBe(false);
  if (final.toolChoice === 'none') expect(final.system).toBe(views.at(-2)!.system);
  else expect(final.system).toContain('request-round budget the user set for this turn is used up');
  expect(views.slice(0, -1).some(v => v.system.includes('used up'))).toBe(false);
  expect(c.targets()).toEqual(Array.from({length: MAX_TOOL_ROUNDS}, (_, i) => `read chain/f${i + 1}.txt`));
  expect(answer).toBe(
    `STOPPED after ${MAX_TOOL_ROUNDS} files; chain/f${MAX_TOOL_ROUNDS + 1}.txt and later were not inspected`,
  );
  expect(views.at(-1)!.unansweredCalls).toBe(0);
});

test(`user call budget: only ${MAX_TOOL_CALLS} calls run in a turn; the rest get a paired refusal and are never executed`, async () => {
  const wide = (view: ScriptedView): ScriptedReply =>
    hasEnabledTools(view)
      ? {
          calls: Array.from({length: 5}, (_, i) => ({
            name: 'read',
            input: {path: `chain/f${view.results.length + i + 1}.txt`},
          })),
        }
      : {text: `STOPPED: ${view.results.filter(r => denied(r.content)).length} calls refused`};
  const c = await make(wide, chain);
  c.client.setTurnBudget({maxToolCalls: MAX_TOOL_CALLS});
  const {answer, events} = await ask(c.client, 'read widely');
  expect(c.targets()).toHaveLength(MAX_TOOL_CALLS);
  expect(c.targets().at(-1)).toBe(`read chain/f${MAX_TOOL_CALLS}.txt`);
  const results = events.flatMap(e => (e.type === 'toolResult' ? [e.result] : []));
  expect(results).toHaveLength(35);
  expect(results.slice(MAX_TOOL_CALLS).every(r => r.status === 'error' && r.code === 'TOOL_BUDGET')).toBe(true);
  expect(answer).toBe('STOPPED: 3 calls refused');
  const views = c.views();
  const final = views.at(-1)!;
  expect(hasEnabledTools(final)).toBe(false);
  if (final.toolChoice === 'none') expect(final.system).toBe(views.at(-2)!.system);
  else expect(final.system).toContain('tool-call budget the user set for this turn is used up');
  expect(final.unansweredCalls).toBe(0);
  expect(final.orphanResults).toBe(0);
  expect(JSON.stringify(c.server.requests)).not.toContain('chain/f34.txt\\n'); // f33's content names f34; f33 was never read
}, 20_000);

test('rereading an unchanged file returns a short notice; a changed file returns its new content', async () => {
  let ws = '';
  const reread = (view: ScriptedView): ScriptedReply => {
    if (view.results.length === 2) writeFileSync(join(ws, 'notes.txt'), 'second version\n');
    return view.results.length < 3 ? {calls: [{name: 'read', input: {path: 'notes.txt'}}]} : {text: 'done'};
  };
  const c = await make(reread, {'notes.txt': 'first version\n'});
  ws = c.ws;
  await ask(c.client, 'watch notes');
  const contents = c
    .views()
    .at(-1)!
    .results.map(r => r.content);
  expect(contents[0]).toContain('first version');
  expect(contents[1]).toStartWith('[unchanged]');
  expect(contents[1]).not.toContain('first version');
  expect(contents[2]).toContain('second version');
  // Every reread still went through the dispatcher (permission check + audit).
  expect(c.targets()).toEqual(['read notes.txt', 'read notes.txt', 'read notes.txt']);
});

test('chat without folder consent has no tools and states the execution limitation', async () => {
  const c = await make(() => ({text: 'plain'}), repository);
  c.client.setToolsEnabled(false);
  expect((await ask(c.client, 'hello')).answer).toBe('plain');
  expect(c.views()[0]).toMatchObject({tools: []});
  expect(c.views()[0]!.system).toContain('No project tools are available in this request.');
  expect(c.views()[0]!.system).toContain('do not claim work is running');
});

for (const protocol of ['chat', 'anthropic'] as const)
  test(`${protocol}: migrated registry routes all exposed tools and persists exact call/result pairs`, async () => {
    const calls = [
      {name: 'glob', input: {pattern: '*.txt'}},
      {name: 'grep', input: {pattern: 'MIGRATION_MARKER'}},
      {name: 'read', input: {path: 'notes.txt'}},
    ];
    const c = await make(
      view => (view.results.length ? {text: view.results.map(r => r.name + ':' + r.content).join('\n')} : {calls}),
      {'notes.txt': 'MIGRATION_MARKER'},
      protocol,
    );
    const {events, answer} = await ask(c.client, 'Inspect the project');
    expect(answer).toContain('MIGRATION_MARKER');
    const results = events.flatMap(e => (e.type === 'toolResult' ? [e.result] : []));
    expect(results.map(r => r.name)).toEqual(calls.map(c => c.name));
    expect(results.every(r => r.status === 'ok')).toBe(true);
    for (const view of c.views()) {
      expect(view.tools).toEqual(OFFERED);
      expect(view.orphanResults).toBe(0);
      expect(view.unansweredCalls).toBe(0);
    }
    const saved = c.app.conversations.get(c.client.activeSession()!.id)!.messages;
    expect(saved.filter(m => m.role === 'tool').map(m => m.toolCallId)).toEqual(results.map(r => r.callId));
    // Reads of one response run concurrently (ADR 0030), so audit completion order may differ; every call is audited once.
    const completed = c.audit().filter(r => r.phase === 'completed');
    expect(completed.map(r => r.tool).sort()).toEqual(calls.map(c => c.name).sort());
  });

/** ADR 0030: with no user budget, the loop keeps going while the model asks for tools. */
test('no default ceiling: one turn runs 40 model rounds and 40+ tool calls until the model is done', async () => {
  const toEnd = (view: ScriptedView): ScriptedReply => {
    const last = view.results.at(-1);
    if (last && denied(last.content)) return {text: `DONE after ${view.results.length - 1} files`};
    return {calls: [{name: 'read', input: {path: last ? /next: (\S+)/.exec(last.content)![1] : 'chain/f1.txt'}}]};
  };
  const c = await make(toEnd, chain);
  const {answer, events} = await ask(c.client, 'follow the whole chain');
  expect(answer).toBe('DONE after 40 files');
  expect(c.views().length).toBe(42); // 41 tool rounds (40 reads + the missing f41) and the answer
  expect(events.filter(e => e.type === 'toolResult')).toHaveLength(41);
  expect(c.views().every(v => v.orphanResults === 0 && v.unansweredCalls === 0)).toBe(true);
  const receipt = c.app.conversations.get(c.client.activeSession()!.id)!;
  expect(receipt.messages.filter(m => m.role === 'tool')).toHaveLength(41);
}, 20_000);

test('several calls in one response: reads run together, results stay paired and ordered', async () => {
  const wide = (view: ScriptedView): ScriptedReply =>
    view.results.length
      ? {text: view.results.map(r => r.input.path).join(',')}
      : {calls: Array.from({length: 6}, (_, i) => ({name: 'read', input: {path: `chain/f${6 - i}.txt`}}))};
  const c = await make(wide, chain);
  const {answer, events} = await ask(c.client, 'read six');
  expect(answer).toBe('chain/f6.txt,chain/f5.txt,chain/f4.txt,chain/f3.txt,chain/f2.txt,chain/f1.txt');
  const calls = events.flatMap(e => (e.type === 'toolCallComplete' ? [e.call.id] : []));
  expect(events.flatMap(e => (e.type === 'toolResult' ? [e.result.callId] : []))).toEqual(calls);
});

test('a user time budget stops tool use with a named stop reason, not a hidden ceiling', async () => {
  const c = await make(follow, chain);
  c.client.setTurnBudget({maxDurationMs: 1000});
  const slow = (view: ScriptedView): ScriptedReply => {
    const until = Date.now() + 120;
    while (Date.now() < until) {
      /* busy model */
    }
    return follow(view);
  };
  c.server.set({script: slow});
  const {answer} = await ask(c.client, 'follow slowly');
  expect(answer).toStartWith('STOPPED after');
  const views = c.views();
  const final = views.at(-1)!;
  expect(hasEnabledTools(final)).toBe(false);
  if (final.toolChoice === 'none') expect(final.system).toBe(views.at(-2)!.system);
  else expect(final.system).toContain('time budget the user set for this turn is used up');
  const id = c.client.activeSession()!.id;
  const receipt = c.app.db
    .query('select data from turn_receipts where conversation = ? order by revision desc')
    .get(id) as {data: string};
  expect(JSON.parse(receipt.data).stopReason).toBe('budget_time');
});

test('middle evidence in a bounded read page reaches the next model request and determines the dependency hop', async () => {
  // The import is outside the old 12k prefix / 6k suffix context view, but inside one real read page.
  const padding = Array.from({length: 180}, (_, i) => `// ${i} ${'padding '.repeat(13)}\n`).join('');
  const c = await make(explorer, {
    ...repository,
    'src/routes.ts': padding + repository['src/routes.ts'] + padding,
  });
  const {answer} = await ask(c.client, 'Follow the login implementation and report the real token check.');
  expect(answer).toContain('verifyToken is defined in src/service.ts');
  expect(answer).toContain('SERVICE_MARKER');
  expect(c.targets()).toEqual(['glob .', 'read src/routes.ts', 'read src/service.ts']);
  expect(c.views().every(v => v.orphanResults === 0 && v.unansweredCalls === 0)).toBe(true);
  expect(JSON.stringify(c.server.requests)).not.toContain('UNRELATED_MARKER');
});

test('investigation follows middle evidence, makes a focused edit, and verifies the changed behavior', async () => {
  const padding = Array.from({length: 180}, (_, i) => `// ${i} ${'padding '.repeat(13)}\n`).join('');
  const c = await make(
    view => {
      const edited = view.results.find(r => r.name === 'edit');
      if (edited) {
        const verified = view.results.find(
          r =>
            r.name === 'read' &&
            r.callId !== view.results.find(x => x.input.path === edited.input.path)?.callId &&
            r.content.includes('token.trim()'),
        );
        return verified
          ? {text: `Changed and read back ${verified.input.path}; runtime behavior still needs checking.`}
          : {calls: [{name: 'read', input: {path: edited.input.path}}]};
      }
      const last = view.results.at(-1);
      if (last?.name === 'read' && last.content.includes('function verifyToken')) {
        const definition = last.content
          .split('\n')
          .find(line => line.includes('function verifyToken'))!
          .replace(/^\s*\d+\t/, '');
        return {
          calls: [
            {
              name: 'edit',
              input: {
                path: last.input.path,
                old_string: definition,
                new_string: definition.replace('token ===', 'token.trim() ==='),
              },
            },
          ],
        };
      }
      return explorer(view);
    },
    {...repository, 'src/routes.ts': padding + repository['src/routes.ts'] + padding},
  );
  c.client.setPermissionMode('acceptEdits');
  const {answer} = await ask(
    c.client,
    'Accept surrounding whitespace in login tokens. Preserve case sensitivity and unrelated code.',
  );
  expect(answer).toContain('Changed and read back src/service.ts');
  expect(readFileSync(join(c.ws, 'src/routes.ts'), 'utf8')).toBe(padding + repository['src/routes.ts'] + padding);
  expect(readFileSync(join(c.ws, 'src/billing.ts'), 'utf8')).toBe(repository['src/billing.ts']);
  const module = await import(join(c.ws, 'src/service.ts'));
  expect(module.verifyToken(' SERVICE_MARKER ')).toBe(true);
  expect(module.verifyToken('service_marker')).toBe(false);
  expect(module.verifyToken('wrong')).toBe(false);
  expect(c.targets().filter(t => !t.startsWith('edit '))).toEqual([
    'glob .',
    'read src/routes.ts',
    'read src/service.ts',
    'read src/service.ts',
  ]);
  expect(
    c
      .views()
      .at(-1)!
      .results.find(r => r.name === 'edit')?.input.path,
  ).toBe('src/service.ts');
  expect(c.views().every(v => v.orphanResults === 0 && v.unansweredCalls === 0)).toBe(true);
});

test('archived output retrieval crosses the real model/tool boundary and drives a later source read', async () => {
  const padding = Array.from({length: 180}, (_, i) => `// ${i} ${'padding '.repeat(13)}\n`).join('');
  const c = await make(
    view => {
      const archive = view.results.find(r => r.name === 'tool_output');
      if (archive) {
        const imported = /from '\.\/([\w.-]+)'/.exec(archive.content);
        if (!imported) return {text: 'MISSING: archive did not preserve the dependency evidence'};
        const path = `src/${imported[1]}.ts`;
        const definition = view.results.find(r => r.name === 'read' && r.input.path === path);
        return definition
          ? {text: `Observed dependency ${path}: ${definition.content}`}
          : {calls: [{name: 'read', input: {path}}]};
      }
      const page = view.results.find(r => r.name === 'read');
      if (page) {
        const id = /\[tool_output output_id=([\da-f-]+);/.exec(page.content)?.[1];
        return id
          ? {calls: [{name: 'tool_output', input: {output_id: id, query: 'import', limit: 1000}}]}
          : {text: 'MISSING: no archive handle'};
      }
      return explorer(view);
    },
    // Keep the import inside the returned page and put enough lines after it to exceed 50 KiB.
    {...repository, 'src/routes.ts': padding + repository['src/routes.ts'] + padding.repeat(2)},
  );
  const {answer} = await ask(c.client, 'Use the archived import evidence to locate the token implementation.');
  expect(answer).toContain('Observed dependency src/service.ts');
  expect(answer).toContain('SERVICE_MARKER');
  expect(c.audit().some(r => r.tool === 'tool_output' && r.phase === 'completed' && r.outcome === 'ok')).toBe(true);
  const results = c.views().at(-1)!.results;
  expect(results.find(r => r.name === 'read' && r.input.path === 'src/routes.ts')?.content).toMatch(
    /continue with offset \d+/,
  );
  const result = results.find(r => r.name === 'tool_output')!;
  expect(result.content).toContain('"coverage"');
  expect(c.views().every(v => v.orphanResults === 0 && v.unansweredCalls === 0)).toBe(true);
});
