import {expect, spyOn, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CosmewIpcHost, RemoteCosmewClient, type RemoteBackendMessage, type RemoteClientMessage} from '@cosmew/sdk';
import * as workspaceTools from '@cosmew/workspace';
import {FileAppearanceStore} from '../../apps/cli/src/bootstrap/user-settings';
import {createVerificationSessionChecks} from '../../apps/cli/src/bootstrap/verification-session';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {runExec} from '../../apps/cli/src/exec';
import {formatDiagnosticCorrection} from '../../packages/core/src/agent/verification-diagnostics';
import {chatReply} from '../fixtures/context-integrity';
import {memoryVault} from '../fixtures';
import {
  formatResumeVerificationNotice,
  projectVerificationCheckStatus,
  providerSchema,
  recoveredVerification,
  type HeadlessEvent,
  type ModelEvent,
  type VerificationSnapshot,
  type VerificationVerdict,
} from '@cosmew/contracts';

const passed: VerificationVerdict = {
  turnId: 'phase6',
  mode: 'strict',
  status: 'pass',
  stopReason: 'verified',
  generation: 0,
  criteria: [],
  evidence: [],
  required: 1,
  passed: 1,
  budget: {limits: {}, used: {steps: 0, toolCalls: 0, tokens: 0, durationMs: 0, knownCostUSD: 0}, corrections: 0},
};

test('verification status makes historical evidence and incomplete checks visible', () => {
  const snapshot: VerificationSnapshot = {mode: 'strict', settingsMode: 'strict', verdict: passed};
  expect(projectVerificationCheckStatus(snapshot)).toMatchObject({state: 'verified', shortLabel: '✔ 1/1'});
  for (const freshness of ['changed', 'unavailable', 'pending'] as const)
    expect(projectVerificationCheckStatus({...snapshot, freshness})).toMatchObject({
      state: 'needs_recheck',
      needsAction: true,
    });
  expect(projectVerificationCheckStatus({...snapshot, verdict: null}).state).toBe('unchecked');
  expect(projectVerificationCheckStatus({...snapshot, verdict: {...passed, status: 'fail', passed: 0}}).state).toBe(
    'unmet',
  );
  expect(
    projectVerificationCheckStatus({
      ...snapshot,
      verdict: {...passed, stopReason: 'in_progress', correctionRounds: 1, maxCorrectionRounds: 2},
    }),
  ).toMatchObject({state: 'checking', shortLabel: '… r1/2'});
  expect(formatResumeVerificationNotice({...snapshot, verdict: null})).toBeNull();
  const notice = formatResumeVerificationNotice({
    ...snapshot,
    mode: 'off',
    resumedFromMode: 'strict',
    freshness: 'changed',
  });
  expect(notice).toContain('strict');
  expect(notice).toContain('off');
  expect(notice).toContain('/verify check');
  expect(notice).not.toContain('\n');
});

const model = 'context-fixture';
const oracle = 'tests/cart.test.ts';
const command = 'bun test ' + oracle;
const requirement = 'Run `' + command + '` and verify.';
const rerun =
  '<task-notification>\nVerification rerun requested\nUse fresh evidence for current requirements.\n</task-notification>';
const reply = {text: 'Done.'};
const check = () => ({id: crypto.randomUUID(), name: 'exec_command', input: {cmd: command}});

async function fixture(run: (fixture: Fixture) => Promise<void>) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-r01-phase6-')));
  const workspace = join(root, 'workspace');
  const state = join(root, 'state');
  const source = join(workspace, 'src', 'x.ts');
  const oraclePath = join(workspace, oracle);
  let app: ReturnType<typeof startup> | undefined;
  let modelRequests = 0;
  let commandRuns = 0;
  const requestTools: string[][] = [];
  const replies: Parameters<typeof chatReply>[0][] = [];
  const fetchFixture: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method === 'GET') return Response.json({data: [{id: model}]});
      const body = (await request.json()) as {stream?: boolean; tools?: {function?: {name: string}}[]};
      if (!body.stream)
        return Response.json({
          id: 'fixture',
          object: 'chat.completion',
          model,
          choices: [{index: 0, message: {role: 'assistant', content: 'ready'}, finish_reason: 'stop'}],
        });
      modelRequests++;
      requestTools.push(body.tools?.flatMap(tool => (tool.function ? [tool.function.name] : [])) ?? []);
      return chatReply(replies.shift() ?? reply);
    },
    {preconnect: () => {}},
  );
  const start = (deny = false) =>
    startup(state, {
      vault: memoryVault(),
      offline: true,
      fetch: fetchFixture,
      permissions: {allow: [`Bash(${command})`], ...(deny ? {deny: [`Bash(${command})`]} : {})},
      commands: () => ({
        id: 'r01-phase6-fixture',
        label: 'Contract command fixture',
        availability: () => ({ok: true}),
        capabilities: () => ({
          modes: ['danger-full-access'],
          network: true,
          tty: false,
          unsandboxed: true,
          shells: ['bash'],
          tools: [],
        }),
        run: async () => {
          commandRuns++;
          return {kind: 'exited', exitCode: 0, signal: null, output: '1 pass', omittedBytes: 0, durationMs: 1};
        },
      }),
    });
  const close = async () => {
    if (!app) return;
    await app.shutdownCommands();
    app.db.close();
    app = undefined;
  };
  try {
    mkdirSync(join(workspace, 'src'), {recursive: true});
    mkdirSync(join(workspace, 'tests'), {recursive: true});
    writeFileSync(source, 'export const x = 1;\n');
    writeFileSync(oraclePath, 'import {test} from "bun:test"; test("cart", () => {});\n');
    const git = (...args: string[]) => execFileSync('git', args, {cwd: workspace, stdio: 'ignore'});
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'seed verification');
    app = start();
    app.registry.add(
      providerSchema.parse({
        id: 'phase6-fixture',
        name: 'Phase 6 fixture',
        protocol: 'chat',
        baseURL: 'https://phase6.invalid/v1',
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
      }),
    );
    await app.accounts.add('phase6-fixture', 'phase6-fixture', {kind: 'none'});
    const bootstrap = app.createFutrynClient(workspace);
    await bootstrap.discoverModels();
    bootstrap.selectModel(model);
    const makeClient = () => {
      const client = app!.createFutrynClient(workspace);
      client.setPromptsAvailable(false);
      client.setToolsEnabled(true);
      return client;
    };
    const send = async (client: ReturnType<typeof makeClient>, prompt: string, ...script: typeof replies) => {
      replies.push(...script);
      const events: ModelEvent[] = [];
      for await (const event of client.sendMessage(prompt)) events.push(event);
      expect(replies).toHaveLength(0);
      return events;
    };
    await run({
      get app() {
        return app!;
      },
      workspace,
      source,
      oraclePath,
      makeClient,
      send,
      replies,
      requestTools,
      get modelRequests() {
        return modelRequests;
      },
      get commandRuns() {
        return commandRuns;
      },
      async restart(deny = false) {
        await close();
        app = start(deny);
      },
      async seed(persistMode = true) {
        const client = makeClient();
        const id = client.createSession().id;
        client.setVerificationMode('strict', persistMode ? 'session' : 'run');
        await client.setVerificationOptions({maxCorrectionRounds: 0});
        await send(client, requirement, check(), reply);
        expect(client.verification().verdict).toMatchObject({status: 'pass', maxCorrectionRounds: 0});
        return {id, client};
      },
    });
  } finally {
    await close();
    rmSync(root, {recursive: true, force: true});
  }
}

interface Fixture {
  app: ReturnType<typeof startup>;
  workspace: string;
  source: string;
  oraclePath: string;
  makeClient(): ReturnType<ReturnType<typeof startup>['createFutrynClient']>;
  send(
    client: ReturnType<Fixture['makeClient']>,
    prompt: string,
    ...script: Parameters<typeof chatReply>[0][]
  ): Promise<ModelEvent[]>;
  replies: Parameters<typeof chatReply>[0][];
  requestTools: string[][];
  modelRequests: number;
  commandRuns: number;
  restart(deny?: boolean): Promise<void>;
  seed(persistMode?: boolean): Promise<{id: string; client: ReturnType<Fixture['makeClient']>}>;
}

test('legacy interactive QA settings cannot advertise or run QA, and mechanical verification still passes', async () => {
  await fixture(async f => {
    const store = new FileAppearanceStore({stateDirectory: join(f.workspace, '..', 'state')});
    store.writeVerification({
      mode: 'strict',
      maxCorrectionRounds: 0,
      independentReview: true,
      exploratory: true,
      qaSubagent: 'interactive',
      qaBlocking: true,
      qaBrowser: {baseUrl: 'http://localhost:4173'},
      isolateProbesToQa: true,
    });
    const client = f.makeClient();
    client.createSession();
    expect(client.verification()).toMatchObject({mode: 'strict', options: {maxCorrectionRounds: 0}});
    expect(client.verification().options?.qaSubagent).toBeUndefined();
    await expect(client.setVerificationOptions({qaSubagent: 'interactive'})).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    const events = await f.send(client, requirement, check(), {id: 'retired-qa', name: 'verify_qa', input: {}}, reply);
    expect(f.requestTools.flat()).toContain('exec_command');
    expect(f.requestTools.flat()).not.toContain('verify_qa');
    expect(f.modelRequests).toBe(3);
    expect(f.commandRuns).toBe(1);
    expect(client.verification().verdict).toMatchObject({status: 'pass'});
    expect(client.verification().verdict?.exploratory).toBeUndefined();
    expect(events.some(event => event.type === 'verification.updated' && !!event.verdict.qaActivity)).toBe(false);
    expect(events.find(event => event.type === 'toolResult' && event.result.callId === 'retired-qa')).toMatchObject({
      result: {status: 'error', code: 'UNKNOWN_TOOL'},
    });
    expect(store.readVerification().qaSubagent).toBe('interactive');
    expect(await client.recheckVerification()).toMatchObject({verdict: {status: 'pass'}, recheck: {ran: 1}});
    expect(f.modelRequests).toBe(3);
  });
}, 25_000);

test('restart preserves a passed criterion, detects source drift and accepts fresh evidence from an unchanged oracle', async () => {
  await fixture(async f => {
    const {id} = await f.seed();
    await f.restart();
    const client = f.makeClient();
    client.resumeSession(id);
    expect(client.verification().freshness).toBe('pending');
    expect((await client.checkVerificationFreshness()).freshness).toBe('current');
    writeFileSync(f.source, 'export const x = 2;\n');
    client.resumeSession(id);
    expect((await client.checkVerificationFreshness()).freshness).toBe('changed');
    await client.setVerificationOptions({maxCorrectionRounds: 0});
    const events = await f.send(client, 'Continue the same task.', reply);
    const started = events.find(e => e.type === 'verification.started');
    const journal = client
      .getSession(id)
      ?.recovery?.turns.at(-1)
      ?.events.map(e => e.data);
    expect(journal?.find(e => e.type === 'verification.started')).toEqual(started);
    expect(journal?.find(e => e.type === 'verification.workspace')).toMatchObject({
      observation: {unscopedChange: true, workspace: {reopenedBaseline: true, pathsIncomplete: true}},
    });
    expect(client.verification().verdict).toMatchObject({
      status: 'unknown',
      evidence: [{stale: true}],
      diagnostic: {regressedCriteria: [expect.any(String)]},
    });
    await f.send(client, rerun, check(), reply);
    expect(client.verification().verdict).toMatchObject({
      status: 'pass',
      criteria: [{oracles: [{path: oracle, status: 'pinned'}]}],
      evidence: [{stale: true}, {stale: false}],
    });
    writeFileSync(f.oraclePath, 'import {test} from "bun:test"; test("edited cart", () => {});\n');
    await f.restart();
    const resumed = f.makeClient();
    resumed.resumeSession(id);
    await resumed.setVerificationOptions({maxCorrectionRounds: 0});
    await f.send(resumed, rerun, check(), reply);
    expect(resumed.verification().verdict).toMatchObject({
      status: 'unknown',
      criteria: [
        {
          oracles: expect.arrayContaining([
            {path: oracle, status: 'modified', digest: expect.any(String), canonicalPath: oracle},
          ]),
        },
      ],
    });
  });
}, 25_000);

test('session overrides persist across startup, inherit on fork and report a historical mode mismatch', async () => {
  await fixture(async f => {
    const {id, client} = await f.seed();
    client.setVerificationMode('off');
    const forkId = client.forkSession().id;
    await f.restart();
    const resumed = f.makeClient();
    resumed.resumeSession(id);
    expect(await resumed.checkVerificationFreshness()).toMatchObject({
      mode: 'off',
      settingsMode: 'off',
      resumedFromMode: 'strict',
    });
    expect(resumed.getSession(id)?.verification).toEqual({
      mode: 'strict',
      status: 'pass',
      passed: 1,
      required: 1,
      stopReason: 'verified',
    });
    expect(resumed.listSessions().find(s => s.id === id)?.verification).toMatchObject({mode: 'strict', status: 'pass'});
    resumed.resumeSession(forkId);
    expect(resumed.verification().mode).toBe('off');
  });
}, 15_000);

test('Off resume without a verdict performs zero fingerprint captures', async () => {
  const create = workspaceTools.createWorkspaceFingerprint;
  let captures = 0;
  const fingerprint = spyOn(workspaceTools, 'createWorkspaceFingerprint').mockImplementation(root => {
    const port = create(root);
    return {
      capture: (...args) => {
        captures++;
        return port.capture(...args);
      },
    };
  });
  try {
    await fixture(async f => {
      const client = f.makeClient();
      const id = client.createSession().id;
      await f.send(client, 'A session with verification off.', reply);
      await f.restart();
      const resumed = f.makeClient();
      resumed.resumeSession(id);
      expect(await resumed.checkVerificationFreshness()).toMatchObject({mode: 'off', verdict: null});
      expect(resumed.verification().freshness).toBeUndefined();
      expect(captures).toBe(0);
    });
  } finally {
    fingerprint.mockRestore();
  }
}, 15_000);

test('the user mode store keeps the 200 most recently updated overrides', () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), 'cosmew-phase6-modes-'));
  try {
    const modes = Object.fromEntries(Array.from({length: 200}, () => [crypto.randomUUID(), 'off']));
    const [first, second] = Object.keys(modes);
    writeFileSync(join(stateDirectory, 'settings.json'), JSON.stringify({sessionVerificationModes: modes}));
    const store = new FileAppearanceStore({stateDirectory});
    store.writeSessionVerificationMode(first!, 'strict');
    store.writeSessionVerificationMode(crypto.randomUUID(), 'off');
    const stored = new FileAppearanceStore({stateDirectory}).readSessionVerificationModes();
    expect(Object.keys(stored)).toHaveLength(200);
    expect(stored[first!]).toBe('strict');
    expect(stored[second!]).toBeUndefined();
  } finally {
    rmSync(stateDirectory, {recursive: true, force: true});
  }
});

test('legacy light and adaptive modes in user settings and session overrides normalize to off', () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), 'cosmew-phase6-legacy-modes-'));
  try {
    const lightId = crypto.randomUUID();
    const adaptiveId = crypto.randomUUID();
    const strictId = crypto.randomUUID();
    writeFileSync(
      join(stateDirectory, 'settings.json'),
      JSON.stringify({
        verification: {mode: 'adaptive'},
        sessionVerificationModes: {
          [lightId]: 'light',
          [adaptiveId]: 'adaptive',
          [strictId]: 'strict',
        },
      }),
    );
    const store = new FileAppearanceStore({stateDirectory});
    expect(store.readVerification().mode).toBe('off');
    expect(store.readSessionVerificationModes()).toEqual({
      [lightId]: 'off',
      [adaptiveId]: 'off',
      [strictId]: 'strict',
    });
  } finally {
    rmSync(stateDirectory, {recursive: true, force: true});
  }
});

test('runtime evidence forces resume drift without a workspace capture', async () => {
  let captures = 0;
  const checks = createVerificationSessionChecks(
    () => ({
      capture: async () => {
        captures++;
        return {coverage: 'complete', records: new Map(), oracles: new Map(), digest: 'fixture'};
      },
    }),
    async () => undefined,
    async call => ({callId: call.id, name: call.name, status: 'denied', content: ''}),
  );
  const signal = new AbortController().signal;
  expect(await checks.checkFreshness({workspaceDigest: '', pinnedOracles: [], hasRuntimeEvidence: true}, signal)).toBe(
    'changed',
  );
  expect(await checks.checkFreshness({workspaceDigest: '', pinnedOracles: []}, signal)).toBe('unavailable');
  expect(captures).toBe(0);
});

test('mechanical recheck respects plan and deny rules, then updates evidence without provider requests', async () => {
  await fixture(async f => {
    const {id} = await f.seed();
    writeFileSync(f.source, 'export const x = 3;\n');
    await f.restart(true);
    const denied = f.makeClient();
    denied.resumeSession(id);
    const runs = f.commandRuns;
    const requests = f.modelRequests;
    expect(await denied.recheckVerification()).toMatchObject({freshness: 'changed', recheck: {ran: 0}});
    expect(f.commandRuns).toBe(runs);
    await f.restart();
    const client = f.makeClient();
    client.resumeSession(id);
    client.setPermissionMode('plan');
    expect(await client.recheckVerification()).toMatchObject({freshness: 'changed', recheck: {ran: 0}});
    expect(f.commandRuns).toBe(runs);
    client.setPermissionMode('default');
    const result = await client.recheckVerification(client.verification().verdict!.criteria[0]!.id);
    expect(result).toMatchObject({freshness: 'current', recheck: {ran: 1}, verdict: {status: 'pass'}});
    expect(result.verdict?.evidence.map(e => e.stale)).toEqual([true, false]);
    expect(f.modelRequests).toBe(requests);
    expect(f.commandRuns).toBe(runs + 1);
    writeFileSync(f.oraclePath, '// externally edited oracle\n');
    expect(await client.recheckVerification()).toMatchObject({
      recheck: {ran: 0},
      verdict: {status: 'unknown', criteria: [{oracles: [{status: 'modified'}]}]},
    });
    expect(f.commandRuns).toBe(runs + 1);
  });
}, 25_000);

test('IPC v6 carries verification options, freshness and a zero-token recheck', async () => {
  await fixture(async f => {
    const {client} = await f.seed();
    const requests = new Set<(message: RemoteClientMessage) => void>();
    const responses = new Set<(message: RemoteBackendMessage) => void>();
    const host = new CosmewIpcHost(client, {
      send: message => responses.forEach(listener => listener(JSON.parse(JSON.stringify(message)))),
      onMessage(listener) {
        requests.add(listener);
        return () => requests.delete(listener);
      },
    });
    const remote = await RemoteCosmewClient.connect({
      send: message => requests.forEach(listener => listener(JSON.parse(JSON.stringify(message)))),
      onMessage(listener) {
        responses.add(listener);
        return () => responses.delete(listener);
      },
      onExit: () => () => {},
      close: () => responses.clear(),
    });
    try {
      expect(await remote.setVerificationOptions({maxCorrectionRounds: 3})).toMatchObject({
        options: {maxCorrectionRounds: 3},
      });
      await expect(remote.setVerificationOptions({qaModel: {modelId: 'qa-fixture'}})).rejects.toMatchObject({
        code: 'UNSUPPORTED',
      });
      expect(remote.verification().options).toEqual({maxCorrectionRounds: 3});
      expect(await remote.checkVerificationFreshness()).toMatchObject({freshness: 'current'});
      const modelRequests = f.modelRequests;
      const runs = f.commandRuns;
      expect(await remote.recheckVerification()).toMatchObject({
        freshness: 'current',
        verdict: {status: 'pass'},
        recheck: {ran: 1},
      });
      expect(f.modelRequests).toBe(modelRequests);
      expect(f.commandRuns).toBe(runs + 1);
    } finally {
      await host.dispose();
    }
  });
}, 15_000);

test('returning the SDK iterator during verification settles the in-progress verdict from recovery', async () => {
  await fixture(async f => {
    const {id, client} = await f.seed();
    const stream = client.sendMessage('Continue with the same task.')[Symbol.asyncIterator]();
    for (let next = await stream.next(); !next.done; next = await stream.next())
      if (next.value.type === 'verification.started') break;
    expect(client.verification().verdict?.stopReason).toBe('in_progress');
    await stream.return?.();
    const recovery = client.getSession(id)?.recovery;
    expect(recovery?.turns.at(-1)?.state).toBe('cancelled');
    expect(client.verification().verdict).toEqual(recoveredVerification(recovery));
    expect(client.verification().verdict?.stopReason).toBe('cancelled');
  });
}, 15_000);

test('truncated diagnostic lines remain parseable quoted JSON through escape boundaries', () => {
  const texts = ['a', 'b', 'c', 'd'].map(prefix => prefix + '"\\🛒\n\u2028\u0001'.repeat(100));
  const correction = formatDiagnosticCorrection(
    passed,
    {
      symptoms: texts,
      reproSteps: texts,
      candidateModules: texts,
      evidenceSnippets: texts.map(detail => ({source: 'fixture', detail})),
    },
    1,
    2,
    text => text,
  );
  const lines = correction.split('\n').filter(line => line.startsWith('- "'));
  expect(lines.length).toBeGreaterThan(8);
  for (const line of lines) expect(typeof JSON.parse(line.slice(2))).toBe('string');
  expect(lines.some(line => line.endsWith('…"'))).toBe(true);
});

test('exec --resume emits restored freshness only with verification enabled', async () => {
  await fixture(async f => {
    const {id} = await f.seed(false);
    await f.restart();
    const lines: string[] = [];
    const output = spyOn(process.stdout, 'write').mockImplementation(value => {
      lines.push(String(value));
      return true;
    });
    try {
      await runExec(f.app, {
        prompt: 'Continue the same task.',
        workspace: f.workspace,
        resume: id,
        json: true,
        verify: 'strict',
      });
      const enabled = lines.splice(0).flatMap(line => (line.trim() ? [JSON.parse(line) as HeadlessEvent] : []));
      expect(enabled.find(e => e.type === 'verification' && e.phase === 'restored')).toMatchObject({
        contractVersion: '1.98',
        freshness: 'current',
        verdict: {status: 'pass'},
      });
      expect(
        await runExec(f.app, {
          prompt: 'Continue the same task.',
          workspace: f.workspace,
          resume: id,
          json: true,
          verify: 'off',
        }),
      ).toBe(0);
      const off = lines.flatMap(line => (line.trim() ? [JSON.parse(line) as HeadlessEvent] : []));
      expect(off.every(e => e.contractVersion === '1.85')).toBe(true);
      expect(off.some(e => e.type === 'verification')).toBe(false);
    } finally {
      output.mockRestore();
    }
  });
}, 25_000);

test('exec reports the earlier gating verdict when the drained final turn passes', async () => {
  await fixture(async f => {
    const {id, client} = await f.seed();
    await client.setVerificationOptions({maxCorrectionRounds: 0});
    // Force the first turn to need fresh evidence, then drain a test-running follow-up.
    writeFileSync(f.source, 'export const x = 4;\n');
    f.replies.push(reply, check(), reply);
    const create = spyOn(f.app, 'createFutrynClient').mockReturnValue(client);
    const queue = spyOn(client, 'takeQueuedMessage').mockReturnValueOnce(rerun).mockReturnValue(undefined);
    const messages: string[] = [];
    const stdout = spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = spyOn(process.stderr, 'write').mockImplementation(value => {
      messages.push(String(value));
      return true;
    });
    try {
      expect(await runExec(f.app, {prompt: rerun, workspace: f.workspace, resume: id, json: false})).toBe(3);
      expect(client.verification().verdict?.status).toBe('pass');
      expect(messages.find(line => line.startsWith('Verification (strict)'))).toContain('⚠ 1 unmet');
    } finally {
      stderr.mockRestore();
      stdout.mockRestore();
      queue.mockRestore();
      create.mockRestore();
    }
  });
}, 25_000);

test('recheckVerification persists updated verdict and workspaceDigest across SQLite restart', async () => {
  await fixture(async f => {
    // Start with an unmet/unchecked mechanical criterion (no check executed during the turn).
    const client = f.makeClient();
    const id = client.createSession().id;
    client.setVerificationMode('strict');
    await client.setVerificationOptions({maxCorrectionRounds: 0});
    await f.send(client, requirement, reply);
    expect(client.verification().verdict?.status).toBe('unknown');

    // Recheck passes on the current workspace state and must persist to the SQLite journal.
    const rechecked = await client.recheckVerification();
    expect(rechecked).toMatchObject({freshness: 'current', recheck: {ran: 1}, verdict: {status: 'pass'}});
    const updatedDigest = rechecked.verdict?.workspaceDigest;
    expect(updatedDigest).toBeTruthy();

    // Restart SQLite completely and resume: recovered verdict stays pass with the new digest and current freshness.
    await f.restart();
    const afterFirstRestart = f.makeClient();
    afterFirstRestart.resumeSession(id);
    const recovered = recoveredVerification(afterFirstRestart.getSession(id)?.recovery);
    expect(recovered).toMatchObject({status: 'pass', workspaceDigest: updatedDigest});
    expect(await afterFirstRestart.checkVerificationFreshness()).toMatchObject({
      freshness: 'current',
      verdict: {status: 'pass', workspaceDigest: updatedDigest},
    });
    expect(afterFirstRestart.listSessions().find(s => s.id === id)?.verification).toMatchObject({
      mode: 'strict',
      status: 'pass',
    });

    // Mutate workspace so the verdict becomes stale/changed, recheck once more, then restart SQLite again.
    writeFileSync(f.source, 'export const x = 3;\n');
    await f.restart();
    const drifted = f.makeClient();
    drifted.resumeSession(id);
    expect((await drifted.checkVerificationFreshness()).freshness).toBe('changed');
    const secondRecheck = await drifted.recheckVerification();
    expect(secondRecheck).toMatchObject({freshness: 'current', recheck: {ran: 1}, verdict: {status: 'pass'}});
    expect(secondRecheck.verdict?.workspaceDigest).not.toBe(updatedDigest);

    await f.restart();
    const afterSecondRestart = f.makeClient();
    afterSecondRestart.resumeSession(id);
    expect(await afterSecondRestart.checkVerificationFreshness()).toMatchObject({
      freshness: 'current',
      verdict: {status: 'pass', workspaceDigest: secondRecheck.verdict?.workspaceDigest},
    });
  });
}, 25_000);

test('binding verification criteria redact secrets pasted in the user prompt', async () => {
  await fixture(async f => {
    const secret = 'sk-proj-secret1234567890abcdef1234567890';
    const client = f.makeClient();
    client.createSession();
    client.setVerificationMode('strict');
    await client.setVerificationOptions({maxCorrectionRounds: 0});
    await f.send(client, `Using key ${secret}, run \`${command}\` and verify.`, check(), reply);
    const criterion = client.verification().verdict?.criteria[0];
    expect(criterion?.binding).toBe(true);
    expect(criterion?.text).not.toContain(secret);
    expect(criterion?.text).toContain('[REDACTED]');
  });
}, 15_000);
