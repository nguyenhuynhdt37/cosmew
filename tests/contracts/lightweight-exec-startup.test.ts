import {expect, spyOn, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {providerSchema, type RuntimeAvailability} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, NativeCommandRuntime, ToolDispatcher} from '@cosmew/tools';
import {SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

type NativeProbe = {
  runSelfTest(probe: string): boolean;
  runSelfTestAsync(probe: string, signal?: AbortSignal): Promise<boolean>;
};

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-lightweight-exec-')));
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  mkdirSync(workspace);
  mkdirSync(home);
  return {root, workspace, home, state: join(root, 'state')};
}

test.skipIf(process.platform !== 'darwin')(
  'first status does not run a synchronous self-test and publishes warmup',
  async () => {
    const f = fixture();
    const runtime = new NativeCommandRuntime({workspaceRoot: f.workspace, home: f.home});
    const native = runtime as unknown as NativeProbe;
    const sync = spyOn(native, 'runSelfTest').mockReturnValue(false);
    const warm = Promise.withResolvers<boolean>();
    const async = spyOn(native, 'runSelfTestAsync').mockReturnValue(warm.promise);
    const scan = spyOn(SkillCatalog.prototype, 'reload');
    const app = startup(f.state, {commands: () => runtime, skillsHome: f.home, vault: memoryVault(), offline: true});
    try {
      const client = app.createFutrynClient(f.workspace);
      client.setToolsEnabled(true);
      const settled = Promise.withResolvers<RuntimeAvailability>();
      const unsubscribe = client.onReactiveEvent(event => {
        if (event.detail !== 'state-changed') return;
        const status = client.status().terminalRuntime;
        if (status.available) settled.resolve({ok: true});
      });
      try {
        expect(client.status().terminalRuntime).toMatchObject({available: false, reason: 'Checking command runtime…'});
        expect(sync).not.toHaveBeenCalled();
        expect(scan).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(async).toHaveBeenCalledTimes(1);
        expect(client.status().terminalRuntime.available).toBe(false);
        warm.resolve(true);
        expect(await settled.promise).toEqual({ok: true});
        expect(client.status().terminalRuntime).toMatchObject({available: true, sandbox: 'disabled'});
        expect(sync).not.toHaveBeenCalled();
        expect(scan).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
      }
    } finally {
      warm.resolve(false);
      await app.shutdownCommands();
      await runtime.shutdown();
      app.db.close();
      scan.mockRestore();
      async.mockRestore();
      sync.mockRestore();
      rmSync(f.root, {recursive: true, force: true});
    }
  },
);

test.skipIf(process.platform !== 'darwin')('a required sandbox self-tests before launch and fails closed', async () => {
  const f = fixture();
  const runtime = new NativeCommandRuntime({workspaceRoot: f.workspace, home: f.home});
  const selfTest = spyOn(runtime as unknown as NativeProbe, 'runSelfTest')
    .mockReturnValueOnce(false)
    .mockReturnValue(true);
  const run = spyOn(runtime, 'run').mockImplementation(async request => {
    expect(selfTest).toHaveBeenCalledTimes(2);
    expect(request.sandbox).toMatchObject({mode: 'workspace-write', network: false});
    return {kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 1};
  });
  const approve = spyOn({approve: async () => 'once' as const}, 'approve');
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(f.workspace),
    commands: runtime,
    sandbox: () => ({
      ...DEFAULT_SANDBOX_CONFIG,
      enabled: true,
      readOnly: false,
      allowUnsandboxed: true,
      autoAllowBash: false,
      network: false,
    }),
    grants: new SessionGrants(),
    redact: value => value,
    approve,
  });
  try {
    expect(dispatcher.descriptors().map(d => d.name)).toContain('exec_command');
    expect(selfTest).not.toHaveBeenCalled();
    const input = {cmd: 'printf probe-order'};
    expect(await dispatcher.invoke({id: 'failed-probe', name: 'exec_command', input})).toMatchObject({
      status: 'error',
      code: 'SANDBOX_UNAVAILABLE',
    });
    expect(selfTest).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
    expect(await dispatcher.invoke({id: 'retried-probe', name: 'exec_command', input})).toMatchObject({status: 'ok'});
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.shutdown();
    rmSync(f.root, {recursive: true, force: true});
  }
});

test('status skips the skills walk and the first invocation sees the full catalog', async () => {
  const f = fixture();
  for (const [root, path, text] of [
    [
      f.workspace,
      '.agents/skills/project-skill/SKILL.md',
      '---\nname: project-skill\ndescription: example\n---\nproject-skill-body $ARGUMENTS',
    ],
    [f.home, '.claude/skills/user-skill/SKILL.md', '---\nname: user-skill\ndescription: example\n---\nuser-skill-body'],
    [f.workspace, '.claude/commands/example.md', '---\ndescription: example\n---\ncustom-command-body'],
  ] as const) {
    const target = join(root, path);
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, text);
  }
  const requests: string[] = [];
  const respond = (async (_input, init) => {
    requests.push(String(init?.body));
    const packets = [
      {delta: {role: 'assistant', content: 'OK'}, finish_reason: null},
      {delta: {}, finish_reason: 'stop'},
    ].map(
      choice =>
        'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture-model',
          choices: [{index: 0, ...choice}],
        }) +
        '\n\n',
    );
    return new Response(packets.join('') + 'data: [DONE]\n\n', {headers: {'content-type': 'text/event-stream'}});
  }) as typeof fetch;
  const scan = spyOn(SkillCatalog.prototype, 'reload');
  const app = startup(f.state, {skillsHome: f.home, fetch: respond, offline: true, vault: memoryVault()});
  try {
    app.registry.add(
      providerSchema.parse({
        id: 'fixture',
        name: 'Fixture',
        protocol: 'chat',
        baseURL: 'https://fixture.invalid/v1',
        auth: 'none',
        catalog: 'manual',
        models: ['fixture-model'],
        metadataVersion: 1,
      }),
    );
    await app.accounts.add('fixture', 'fixture', {kind: 'none'});
    const client = app.createFutrynClient(f.workspace);
    await client.discoverModels();
    client.selectModel('fixture-model');
    client.setToolsEnabled(true);
    expect(client.status().toolsEnabled).toBe(true);
    await Promise.resolve();
    expect(scan).not.toHaveBeenCalled();
    const events = await Array.fromAsync(client.sendMessage('/project-skill argument'));
    expect(events.some(event => event.type === 'completed')).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('project-skill-body argument');
    expect(requests[0]).toContain('user-skill');
    expect(client.skills().skills.map(skill => skill.name)).toEqual(
      expect.arrayContaining(['project-skill', 'user-skill', 'skill-creator', 'example']),
    );
    expect(scan).toHaveBeenCalledTimes(1);
  } finally {
    await app.shutdownCommands();
    app.db.close();
    scan.mockRestore();
    rmSync(f.root, {recursive: true, force: true});
  }
});
