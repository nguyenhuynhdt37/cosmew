import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CONTRACT_VERSION,
  FutrynError,
  formatDurationMs,
  parseBatchCommand,
  parseDurationMs,
  parseLoopCommand,
  parseScheduleCommand,
  type SubagentExecutionPort,
} from '@cosmew/contracts';
import {SessionScheduler} from '@cosmew/core';
import {BatchRunner} from '@cosmew/agents';
import {parseSlashCommand} from '@cosmew/sdk';
import {HookExecutor} from '@cosmew/tools';
import {computePluginDirectoryHash, parseMarketplaceDirectory, parsePluginDirectory} from '@cosmew/workspace';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {PluginManager} from '../../apps/cli/src/plugins/manager/main';
import {cloneGitRepositoryHardened} from '../../apps/cli/src/plugins/remote/git-transport';
import {parsePluginInstallSpec} from '../../apps/cli/src/plugins/remote/spec-parser';
import {validateRemoteGitUrl} from '../../apps/cli/src/plugins/remote/url-guard';
import {pluginCli} from '../../apps/cli/src/cli/commands/plugin-cli';
import {memoryVault} from '../fixtures';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()!();
    } catch {
      /* ignore */
    }
  }
});

function createTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function createSamplePluginDir(
  parentDir: string,
  options: {
    name?: string;
    hookMarkerFile?: string;
    mcpServerName?: string;
    includeAssets?: boolean;
  } = {},
): string {
  const name = options.name ?? 'demo-pack';
  const dir = join(parentDir, name);
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify(
      {
        name,
        version: '1.2.3',
        description: 'Demo plugin package with skills, commands, agents, hooks and MCP',
        author: 'Cosmew Tests',
      },
      null,
      2,
    ),
  );
  if (options.includeAssets !== false) {
    mkdirSync(join(dir, 'skills', 'pack-helper'), {recursive: true});
    writeFileSync(
      join(dir, 'skills', 'pack-helper', 'SKILL.md'),
      `---\nname: pack-helper\ndescription: Helper skill from demo-pack\n---\nAlways greet concisely.\n`,
    );
    mkdirSync(join(dir, 'commands'), {recursive: true});
    writeFileSync(
      join(dir, 'commands', 'quick-check.md'),
      `---\ndescription: Run a quick check command\n---\nCheck $ARGUMENTS carefully.\n`,
    );
    mkdirSync(join(dir, 'agents'), {recursive: true});
    writeFileSync(
      join(dir, 'agents', 'pack-auditor.md'),
      `---\nname: pack-auditor\ndescription: Custom auditor from demo-pack\ntools: [read, grep]\n---\nAudit only.\n`,
    );
  }
  if (options.hookMarkerFile) {
    mkdirSync(join(dir, 'hooks'), {recursive: true});
    writeFileSync(
      join(dir, 'hooks', 'hooks.json'),
      JSON.stringify(
        {
          hooks: {
            UserPromptSubmit: [
              {
                hooks: [
                  {
                    type: 'command',
                    command: `printf "ran\\n" >> ${JSON.stringify(options.hookMarkerFile)}`,
                    timeout: 5,
                  },
                ],
              },
            ],
          },
        },
        null,
        2,
      ),
    );
  }
  if (options.mcpServerName) {
    writeFileSync(
      join(dir, '.mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            [options.mcpServerName]: {
              url: 'https://plugin-mcp.example/mcp',
            },
          },
        },
        null,
        2,
      ),
    );
  }
  return dir;
}

describe('Phase 2 (Contract 1.70) — 2A: User-scoped Plugin Host & SHA-256 Trust', () => {
  test('installs plugin safely, gates hooks/MCP behind exact SHA-256 trust, and auto-revokes on tamper', async () => {
    expect(CONTRACT_VERSION).toBe('1.115');
    const sourceParent = createTempDir('cosmew-plugin-src-');
    const stateDir = createTempDir('cosmew-plugin-state-');
    const workspace = createTempDir('cosmew-plugin-ws-');
    const markerFile = join(stateDir, 'hook-marker.txt');

    const srcDir = createSamplePluginDir(sourceParent, {
      name: 'demo-pack',
      hookMarkerFile: markerFile,
      mcpServerName: 'plugin_docs',
    });

    const sseFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.method === 'GET') return Response.json({data: [{id: 'test-model', supports_tools: true}]});
      if (req.url.includes('plugin-mcp.example')) {
        return new Response('offline', {status: 503});
      }
      const sse = [
        `data: ${JSON.stringify({id: 'c1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'OK'}, finish_reason: null}]})}`,
        `data: ${JSON.stringify({id: 'c1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 10, completion_tokens: 2, total_tokens: 12}})}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}});
    }) as typeof fetch;

    const app = startup(stateDir, {
      vault: memoryVault(),
      offline: true,
      fetch: sseFetch,
      skillsHome: stateDir,
      memoriesHome: stateDir,
    });
    cleanups.push(() => {
      void app.shutdownCommands();
      app.db.close();
    });
    app.registry.add({
      id: 'local-gw',
      name: 'Local GW',
      baseURL: 'https://local-gw.example/v1',
      protocol: 'chat',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    });
    const account = await app.accounts.add('local-gw', 'local', {kind: 'none'});
    const client = app.createFutrynClient(workspace);
    client.useAccount(account.id);
    await client.discoverModels();
    client.selectModel('test-model');
    client.setToolsEnabled(true);

    expect(client.capabilities().pluginHost).toBe('implemented');

    // 1. Install plugin: text assets (skills, commands, agents) become visible; hooks/MCP stay blocked until trusted.
    const installRes = await client.managePlugin({type: 'install', sourcePath: srcDir});
    expect(installRes.ok).toBe(true);
    expect(installRes.plugin?.trustState).toBe('untrusted');
    expect(installRes.plugin?.counts).toEqual({skills: 1, commands: 1, agents: 1, hooks: 1, mcpServers: 1});
    expect(installRes.plugin?.grants.length).toBe(2);

    const skillNames = client.skills().skills.map(s => s.name);
    expect(skillNames).toContain('pack-helper');
    expect(skillNames).toContain('quick-check');
    expect(client.agentTypes().types.some(t => t.name === 'pack-auditor')).toBe(true);

    // Untrusted hooks are counted as pending and NEVER executed.
    expect(client.hooks().hooks.some(h => h.scope === 'plugin')).toBe(false);
    expect(client.hooks().untrustedPendingCount).toBe(1);
    for await (const _ of client.sendMessage('hello untrusted')) {
      /* drain */
    }
    expect(existsSync(markerFile)).toBe(false);

    // 2. TOCTOU protection: trusting with a mismatched SHA-256 must fail with POLICY.
    await expect(client.managePlugin({type: 'trust', id: 'demo-pack', hash: '0'.repeat(64)})).rejects.toMatchObject({
      code: 'POLICY',
    });
    expect(existsSync(markerFile)).toBe(false);

    // 3. Trust with the exact SHA-256 hash: plugin hook activates and executes on normal turn.
    const expectedHash = installRes.plugin!.contentHash;
    const trustRes = await client.managePlugin({type: 'trust', id: 'demo-pack', hash: expectedHash});
    expect(trustRes.plugin?.trustState).toBe('trusted');
    expect(client.hooks().hooks.some(h => h.scope === 'plugin' && h.pluginId === 'demo-pack')).toBe(true);
    expect(client.hooks().untrustedPendingCount).toBe(0);

    for await (const _ of client.sendMessage('hello trusted')) {
      /* drain */
    }
    expect(existsSync(markerFile)).toBe(true);
    expect(readFileSync(markerFile, 'utf8').trim()).toBe('ran');

    // 4. Plan mode invariant: even a trusted plugin hook does NOT run in read-only plan mode.
    client.setMode('plan');
    for await (const _ of client.sendMessage('hello plan')) {
      /* drain */
    }
    expect(readFileSync(markerFile, 'utf8').trim().split('\n').length).toBe(1);
    client.setMode('chat');

    // 5. Tampering with 1 byte inside the installed plugin invalidates trust immediately on reload.
    const installedHooksPath = join(stateDir, 'plugins', 'demo-pack', 'hooks', 'hooks.json');
    writeFileSync(installedHooksPath, readFileSync(installedHooksPath, 'utf8') + '\n');
    const reloaded = await client.reloadPlugins();
    const afterTamper = reloaded.plugins.find(p => p.id === 'demo-pack')!;
    expect(afterTamper.trustState).toBe('trust-changed');
    expect(afterTamper.contentHash).not.toBe(expectedHash);
    expect(client.hooks().hooks.some(h => h.scope === 'plugin')).toBe(false);

    for await (const _ of client.sendMessage('hello tampered')) {
      /* drain */
    }
    expect(readFileSync(markerFile, 'utf8').trim().split('\n').length).toBe(1);

    // 6. Disable / enable / uninstall lifecycle cleanly updates catalogs.
    await client.managePlugin({type: 'disable', id: 'demo-pack'});
    expect(client.skills().skills.some(s => s.name === 'pack-helper')).toBe(false);
    expect(client.agentTypes().types.some(t => t.name === 'pack-auditor')).toBe(false);

    await client.managePlugin({type: 'enable', id: 'demo-pack'});
    expect(client.skills().skills.some(s => s.name === 'pack-helper')).toBe(true);

    await client.managePlugin({type: 'uninstall', id: 'demo-pack'});
    expect(client.plugins().plugins.length).toBe(0);
    expect(existsSync(join(stateDir, 'plugins', 'demo-pack'))).toBe(false);

    // 7. Scheduled job wired through startup() executes live turn and stops cleanly on session switch.
    const startedJob = client.startScheduledJob({
      kind: 'loop',
      prompt: 'ping loop',
      intervalMs: 60_000,
      runImmediately: true,
      maxIterations: 2,
      untilSubstring: 'OK',
    });
    expect(startedJob.id).toMatch(/^loop-/);
    // Wait briefly for the immediate first iteration to complete against the mock SSE fetch.
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const latest = client.scheduledJobs().find(j => j.id === startedJob.id);
      if (latest?.status === 'completed') break;
      await new Promise(r => setTimeout(r, 20));
    }
    expect(client.scheduledJobs().find(j => j.id === startedJob.id)?.status).toBe('completed');

    // Switching sessions automatically stops active scheduled jobs from the prior session.
    const pendingJob = client.startScheduledJob({
      kind: 'schedule',
      prompt: 'later',
      intervalMs: 60_000,
      runImmediately: false,
      maxIterations: 5,
    });
    const prevSessionId = pendingJob.sessionId;
    client.createSession();
    expect(client.scheduledJobs(prevSessionId).find(j => j.id === pendingJob.id)?.status).toBe('stopped');
  });

  test('rejects symlinks and invalid manifests, isolates broken plugins, and supports cosmew plugin CLI', async () => {
    const sourceParent = createTempDir('cosmew-plugin-sec-');
    const stateDir = createTempDir('cosmew-plugin-sec-state-');

    // Symlink escape inside plugin source must be rejected.
    const evilDir = createSamplePluginDir(sourceParent, {name: 'evil-sym', includeAssets: false});
    const outsideFile = join(sourceParent, 'outside.txt');
    writeFileSync(outsideFile, 'secret');
    symlinkSync(outsideFile, join(evilDir, 'leak.txt'));

    expect(() => parsePluginDirectory(evilDir)).toThrow(/Symlinks are forbidden/i);
    const manager = new PluginManager({directory: stateDir});
    expect(() => manager.install(evilDir)).toThrow(FutrynError);

    // Valid plugin + broken plugin placed directly in plugins dir: broken one is isolated without breaking valid one.
    const goodDir = createSamplePluginDir(sourceParent, {name: 'good-pack'});
    manager.install(goodDir);
    const brokenDir = join(stateDir, 'plugins', 'broken-pack');
    mkdirSync(brokenDir, {recursive: true});
    writeFileSync(join(brokenDir, 'plugin.json'), '{not-valid-json');

    const snap = manager.reload();
    expect(snap.plugins.find(p => p.id === 'good-pack')?.enabled).toBe(true);
    const broken = snap.plugins.find(p => p.id === 'broken-pack');
    expect(broken?.enabled).toBe(false);
    expect(broken?.diagnostics[0]).toContain('not valid JSON');

    // Verify deterministic SHA-256 hashing.
    const h1 = computePluginDirectoryHash(join(stateDir, 'plugins', 'good-pack'));
    const h2 = computePluginDirectoryHash(join(stateDir, 'plugins', 'good-pack'));
    expect(h1.hash).toBe(h2.hash);
    expect(h1.hash).toMatch(/^[a-f0-9]{64}$/);

    // Verify CLI subcommand `cosmew plugin list --json`.
    let output = '';
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      output += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    try {
      await pluginCli(['list', '--json'], stateDir);
    } finally {
      process.stdout.write = origWrite;
    }
    const parsedOut = JSON.parse(output);
    expect(parsedOut.supported).toBe(true);
    expect(parsedOut.plugins.some((p: {id: string}) => p.id === 'good-pack')).toBe(true);
  });
});

describe('Phase 2 (Contract 1.70) — 2B: Autonomous Loop, Schedule & Parallel Batch', () => {
  test('parses durations and /loop, /schedule, /batch commands with strict bounds', () => {
    expect(parseDurationMs('30s')).toBe(30_000);
    expect(parseDurationMs('5m')).toBe(300_000);
    expect(parseDurationMs('1h30m')).toBe(5_400_000);
    expect(parseDurationMs('1s')).toBeUndefined(); // below 5s min
    expect(parseDurationMs('48h')).toBeUndefined(); // above 24h max
    expect(formatDurationMs(5_400_000)).toBe('1h30m');

    const loop = parseLoopCommand('30s --max 5 --max-cost 0.5 --until "ALL GREEN" check CI');
    expect(loop.action).toBe('start');
    if (loop.action === 'start') {
      expect(loop.spec).toMatchObject({
        kind: 'loop',
        intervalMs: 30_000,
        runImmediately: true,
        maxIterations: 5,
        maxEstimatedCostUSD: 0.5,
        untilSubstring: 'ALL GREEN',
        prompt: 'check CI',
      });
    }
    expect(parseLoopCommand('--max 101 hello').action).toBe('error');

    const schedIn = parseScheduleCommand('in 10m verify deploy');
    expect(schedIn.action).toBe('start');
    if (schedIn.action === 'start') {
      expect(schedIn.spec).toMatchObject({
        kind: 'schedule',
        intervalMs: 600_000,
        runImmediately: false,
        maxIterations: 1,
        oneShot: true,
        prompt: 'verify deploy',
      });
    }

    const batchTargets = parseBatchCommand(
      '--isolation worktree --agent worker --concurrency 2 --targets "a, b" test {{target}}',
    );
    expect(batchTargets.ok).toBe(true);
    if (batchTargets.ok) {
      expect(batchTargets.request.isolation).toBe('worktree');
      expect(batchTargets.request.concurrency).toBe(2);
      expect(batchTargets.request.items.map(i => i.prompt)).toEqual(['test a', 'test b']);
    }

    const batchSemi = parseBatchCommand('task one ;; task two ;; task three');
    expect(batchSemi.ok).toBe(true);
    if (batchSemi.ok) expect(batchSemi.request.items.length).toBe(3);

    const tooMany = parseBatchCommand(Array.from({length: 13}, (_, i) => `t${i}`).join(' ;; '));
    expect(tooMany.ok).toBe(false);
  });

  test('SessionScheduler enforces maxIterations, --until, --max-cost, no re-entrancy, and 3-error stop', async () => {
    let now = 1_000_000;
    const timers = new Map<number, {at: number; fn: () => void}>();
    let timerId = 1;
    const flushNext = async () => {
      const entries = [...timers.entries()].sort((a, b) => a[1].at - b[1].at);
      if (!entries.length) return false;
      const [id, entry] = entries[0]!;
      timers.delete(id);
      now = Math.max(now, entry.at);
      entry.fn();
      await Promise.resolve();
      await Promise.resolve();
      return true;
    };

    let busy = false;
    const ran: number[] = [];
    const responses = ['still building', 'ALL GREEN'];
    const scheduler = new SessionScheduler({
      isBusy: () => busy,
      execute: async (_job, iteration) => {
        ran.push(iteration);
        return {text: responses[iteration - 1] ?? 'done', costUSD: 0.05};
      },
      now: () => now,
      setTimer: (fn, ms) => {
        const id = timerId++;
        timers.set(id, {at: now + ms, fn});
        return id;
      },
      clearTimer: handle => {
        timers.delete(handle as number);
      },
      minIntervalMs: 100,
      busyRecheckMs: 50,
    });

    // 1. Busy deferral + --until early stop
    busy = true;
    const job = scheduler.start('s1', {
      kind: 'loop',
      prompt: 'check ci',
      intervalMs: 1_000,
      runImmediately: true,
      maxIterations: 10,
      untilSubstring: 'ALL GREEN',
    });
    await flushNext(); // tick while busy -> deferred
    expect(ran).toEqual([]);
    busy = false;
    scheduler.notifyIdle('s1');
    await Promise.resolve();
    await Promise.resolve();
    expect(ran).toEqual([1]);
    await flushNext(); // second iteration hits ALL GREEN -> completes
    expect(ran).toEqual([1, 2]);
    expect(scheduler.list('s1').find(j => j.id === job.id)?.status).toBe('completed');
    expect(timers.size).toBe(0);

    // 2. Cost cap enforcement
    let costRuns = 0;
    const costScheduler = new SessionScheduler({
      isBusy: () => false,
      execute: async () => {
        costRuns++;
        return {text: 'ok', costUSD: 0.6};
      },
      now: () => now,
      setTimer: (fn, ms) => {
        const id = timerId++;
        timers.set(id, {at: now + ms, fn});
        return id;
      },
      clearTimer: handle => timers.delete(handle as number),
      minIntervalMs: 100,
    });
    const budgetJob = costScheduler.start('s2', {
      kind: 'loop',
      prompt: 'spend',
      intervalMs: 1_000,
      runImmediately: true,
      maxIterations: 10,
      maxEstimatedCostUSD: 0.5,
    });
    await flushNext();
    expect(costRuns).toBe(1);
    expect(costScheduler.list('s2').find(j => j.id === budgetJob.id)?.status).toBe('budget_exceeded');

    // 3. Consecutive 3-error auto-stop
    const errScheduler = new SessionScheduler({
      isBusy: () => false,
      execute: async () => {
        throw new Error('upstream timeout');
      },
      now: () => now,
      setTimer: (fn, ms) => {
        const id = timerId++;
        timers.set(id, {at: now + ms, fn});
        return id;
      },
      clearTimer: handle => timers.delete(handle as number),
      minIntervalMs: 100,
    });
    const errJob = errScheduler.start('s3', {
      kind: 'loop',
      prompt: 'flaky',
      intervalMs: 1_000,
      runImmediately: true,
      maxIterations: 10,
    });
    await flushNext();
    await flushNext();
    await flushNext();
    expect(errScheduler.list('s3').find(j => j.id === errJob.id)?.status).toBe('failed');
    expect(timers.size).toBe(0);
  });

  test('BatchRunner respects concurrency cap, combines usage, enforces plan-mode policy, and cancels cleanly', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const seenTypes: string[] = [];

    const fakeSubagents: SubagentExecutionPort = {
      available: () => true,
      async run(callId, input, signal, onEvent) {
        const parsed = input as {agent_type: string; prompt: string};
        seenTypes.push(parsed.agent_type);
        inFlight++;
        peakInFlight = Math.max(peakInFlight, inFlight);
        onEvent?.({
          type: 'subagent.started',
          callId,
          agentId: `agent-${callId}`,
          agentType: parsed.agent_type,
          description: parsed.prompt,
          modelId: 'm1',
        });
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 15);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              reject(new FutrynError('CANCELLED'));
            },
            {once: true},
          );
        });
        inFlight--;
        onEvent?.({
          type: 'subagent.finished',
          callId,
          agentId: `agent-${callId}`,
          agentType: parsed.agent_type,
          description: parsed.prompt,
          status: 'completed',
          toolCount: 2,
          usage: {inputTokens: 100, outputTokens: 20, costUSD: null},
          durationMs: 15,
          summary: `done:${parsed.prompt}`,
        });
        return {status: 'ok', content: `done:${parsed.prompt}`};
      },
    };

    const runner = new BatchRunner({
      subagents: fakeSubagents,
      maxThreads: () => 2,
      isAnalysisOnly: () => false,
      redact: t => t,
    });

    const result = await runner.run({
      concurrency: 4, // clamped to maxThreads() = 2
      items: [
        {label: 't1', prompt: 'p1'},
        {label: 't2', prompt: 'p2'},
        {label: 't3', prompt: 'p3'},
        {label: 't4', prompt: 'p4'},
      ],
    });
    expect(result.status).toBe('completed');
    expect(result.completedCount).toBe(4);
    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(result.usage?.inputTokens).toBe(400);
    expect(result.usage?.outputTokens).toBe(80);

    // Plan mode blocks worktree isolation and forces read-only explore agent type.
    const planRunner = new BatchRunner({
      subagents: fakeSubagents,
      maxThreads: () => 2,
      isAnalysisOnly: () => true,
      redact: t => t,
    });
    await expect(planRunner.run({isolation: 'worktree', items: [{label: 'w1', prompt: 'edit'}]})).rejects.toMatchObject(
      {code: 'POLICY'},
    );

    seenTypes.length = 0;
    const planRes = await planRunner.run({agentType: 'worker', items: [{label: 'r1', prompt: 'inspect'}]});
    expect(planRes.status).toBe('completed');
    expect(seenTypes).toEqual(['explore']);

    // Cancellation marks remaining items cancelled.
    const ac = new AbortController();
    ac.abort();
    const cancelled = await runner.run(
      {
        items: [
          {label: 'c1', prompt: 'never'},
          {label: 'c2', prompt: 'never2'},
        ],
      },
      {signal: ac.signal},
    );
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelledCount).toBe(2);
  });
});

describe('Phase 2 (Contract 1.70) — 2C: Slash command registry & cloud setup routes', () => {
  test('/plugin, /reload-plugins, /loop, /schedule, /batch, /setup-bedrock and /setup-vertex are active commands', () => {
    for (const raw of [
      '/plugin',
      '/plugins list',
      '/plugin marketplace list',
      '/plugin marketplace add owner/repo',
      '/plugin update',
      '/reload-plugins',
      '/loop 30s check',
      '/schedule every 5m check',
      '/batch task 1 ;; task 2',
      '/setup-bedrock',
      '/setup-vertex',
    ]) {
      const parsed = parseSlashCommand(raw);
      expect(parsed.error).toBeUndefined();
      expect(parsed.definition).toBeDefined();
      expect(parsed.definition?.handler).not.toBe('unavailable');
      expect(parsed.definition?.unavailable).toBeUndefined();
    }
  });
});

function gitOrThrow(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, {cwd, encoding: 'utf8'});
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return (res.stdout ?? '').trim();
}

describe('Phase 2D (Contract 1.108) — Multi-Harness Plugins (Codex/Claude/dsh) & Remote Git Marketplaces', () => {
  test('parses Codex plugin.toml, expands CODEX_PLUGIN_ROOT/DATA, and injects CODEX_PROJECT_DIR during hook execution', async () => {
    const srcParent = createTempDir('cosmew-codex-src-');
    const stateDir = createTempDir('cosmew-codex-state-');
    const workspace = createTempDir('cosmew-codex-ws-');
    const pluginDir = join(srcParent, 'codex-toml-pack');
    const markerOut = join(stateDir, 'codex-hook-env.txt');

    mkdirSync(join(pluginDir, '.codex-plugin'), {recursive: true});
    mkdirSync(join(pluginDir, 'scripts'), {recursive: true});
    mkdirSync(join(pluginDir, 'skills', 'toml-skill'), {recursive: true});
    writeFileSync(
      join(pluginDir, 'skills', 'toml-skill', 'SKILL.md'),
      '---\nname: toml-skill\ndescription: codex skill\n---\nHello\n',
    );
    writeFileSync(
      join(pluginDir, '.codex-plugin', 'plugin.toml'),
      `[plugin]\nname = "codex-toml-pack"\nversion = "0.4.2"\ndescription = "Codex TOML plugin"\n[plugin.author]\nname = "OpenAI Codex"\nskills = true\nhooks = true\n[plugin.mcp_servers.docs]\nurl = "https://docs.example/mcp"\n`,
    );
    writeFileSync(
      join(pluginDir, 'scripts', 'check.sh'),
      `#!/bin/sh\necho "$1|$CODEX_PROJECT_DIR|$CODEX_PLUGIN_ROOT|$CODEX_PLUGIN_DATA" > ${JSON.stringify(markerOut)}\n`,
      {mode: 0o755},
    );
    writeFileSync(
      join(pluginDir, '.codex-plugin', 'hooks.json'),
      JSON.stringify({
        PreToolExecution: [
          {
            matcher: '^(Bash|Read)$',
            command: '/bin/sh "${CODEX_PLUGIN_ROOT}/scripts/check.sh" "${CODEX_PLUGIN_DATA}"',
            timeout: 5,
          },
        ],
      }),
    );

    const manager = new PluginManager({directory: stateDir});
    const res = await manager.manageAsync({type: 'install', sourcePath: pluginDir});
    expect(res.ok).toBe(true);
    expect(res.plugin?.format).toBe('codex-toml');
    expect(res.plugin?.author).toBe('OpenAI Codex');
    expect(res.plugin?.counts).toMatchObject({skills: 1, hooks: 1, mcpServers: 1});
    expect(res.plugin?.trustState).toBe('untrusted');

    await manager.manageAsync({type: 'trust', id: 'codex-toml-pack', hash: res.plugin!.contentHash});

    const hookExec = new HookExecutor({
      workspace,
      stateDirectory: stateDir,
      getSettings: () => ({
        rules: {allow: [], ask: [], deny: []},
        additionalDirectories: [],
        sandbox: {
          enabled: false,
          autoAllowBashIfSandboxed: false,
          excludedCommands: [],
          allowUnsandboxedCommands: true,
          allowedDomains: [],
        },
        hooks: [],
        untrustedHooksCount: 0,
        files: [],
        pendingTrust: [],
        diagnostics: [],
      }),
      getPermissionMode: () => 'default',
      redact: t => t,
      extraHooks: () => manager.activeHooks(),
    });
    const runRes = await hookExec.run({event: 'PreToolUse', toolName: 'read', toolInput: {path: 'README.md'}});
    expect(runRes.action).toBe('continue');
    const captured = readFileSync(markerOut, 'utf8').trim().split('|');
    const expectedDataDir = join(stateDir, 'plugin-data', 'codex-toml-pack');
    expect(captured[0]).toBe(expectedDataDir);
    expect(captured[1]).toBe(workspace);
    expect(captured[2]).toBe(join(stateDir, 'plugins', 'codex-toml-pack'));
    expect(captured[3]).toBe(expectedDataDir);
  });

  test('loads Claude & Codex marketplaces from Git repos, supports ad-hoc @repo installs, and revokes trust on update content changes', async () => {
    const tmpRoot = createTempDir('cosmew-git-mkt-');
    const workRepo = join(tmpRoot, 'work-mkt');
    const bareRepo = join(tmpRoot, 'origin-mkt.git');
    const stateDir = createTempDir('cosmew-git-mkt-state-');
    const markerV1 = join(stateDir, 'v1.txt');
    const markerV2 = join(stateDir, 'v2.txt');

    // Create a Git repository implementing BOTH `.claude-plugin/marketplace.json` AND a nested Codex TOML plugin.
    mkdirSync(workRepo, {recursive: true});
    gitOrThrow(workRepo, ['init', '-b', 'main']);
    gitOrThrow(workRepo, ['config', 'user.name', 'Test Bot']);
    gitOrThrow(workRepo, ['config', 'user.email', 'test@example.com']);

    mkdirSync(join(workRepo, '.claude-plugin'), {recursive: true});
    mkdirSync(join(workRepo, 'plugins', 'alpha', '.claude-plugin'), {recursive: true});
    mkdirSync(join(workRepo, 'plugins', 'alpha', 'hooks'), {recursive: true});
    writeFileSync(
      join(workRepo, 'plugins', 'alpha', '.claude-plugin', 'plugin.json'),
      JSON.stringify({name: 'alpha', version: '1.0.0', description: 'Claude plugin in marketplace'}),
    );
    writeFileSync(
      join(workRepo, 'plugins', 'alpha', 'hooks', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {matcher: '^Bash$', hooks: [{type: 'command', command: `echo v1 > ${JSON.stringify(markerV1)}`}]},
          ],
        },
      }),
    );

    mkdirSync(join(workRepo, '.agents', 'plugins'), {recursive: true});
    mkdirSync(join(workRepo, 'plugins', 'beta'), {recursive: true});
    writeFileSync(
      join(workRepo, 'plugins', 'beta', 'plugin.toml'),
      'name = "beta"\nversion = "2.0.0"\ndescription = "Codex TOML plugin"\n',
    );
    writeFileSync(
      join(workRepo, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'official-demo',
        metadata: {description: 'Claude-style marketplace', pluginRoot: './plugins'},
        plugins: [
          {name: 'alpha', version: '1.0.0', description: 'Alpha helper', source: 'alpha'},
          {
            name: 'beta',
            version: '2.0.0',
            description: 'Beta helper',
            source: {source: 'git-subdir', path: 'plugins/beta'},
          },
        ],
      }),
    );
    writeFileSync(
      join(workRepo, '.agents', 'plugins', 'marketplace.json'),
      JSON.stringify({
        name: 'codex-demo',
        description: 'Codex-style marketplace',
        plugins: [
          {name: 'beta', description: 'Beta via Codex local', source: {source: 'local', path: './plugins/beta'}},
        ],
      }),
    );

    gitOrThrow(workRepo, ['add', '.']);
    gitOrThrow(workRepo, ['commit', '-m', 'v1']);
    gitOrThrow(tmpRoot, ['clone', '--bare', workRepo, bareRepo]);

    // Codex standalone marketplace repo check (`.agents/plugins/marketplace.json` takes precedence when `.claude-plugin` is absent).
    const codexWork = join(tmpRoot, 'codex-only');
    const codexBare = join(tmpRoot, 'codex-only.git');
    mkdirSync(join(codexWork, '.agents', 'plugins'), {recursive: true});
    mkdirSync(join(codexWork, 'plugins', 'beta'), {recursive: true});
    cpSync(join(workRepo, 'plugins', 'beta'), join(codexWork, 'plugins', 'beta'), {recursive: true});
    writeFileSync(
      join(codexWork, '.agents', 'plugins', 'marketplace.json'),
      readFileSync(join(workRepo, '.agents', 'plugins', 'marketplace.json'), 'utf8'),
    );
    gitOrThrow(codexWork, ['init', '-b', 'main']);
    gitOrThrow(codexWork, ['config', 'user.name', 'Test Bot']);
    gitOrThrow(codexWork, ['config', 'user.email', 'test@example.com']);
    gitOrThrow(codexWork, ['add', '.']);
    gitOrThrow(codexWork, ['commit', '-m', 'codex v1']);
    gitOrThrow(tmpRoot, ['clone', '--bare', codexWork, codexBare]);

    const manager = new PluginManager({directory: stateDir, allowLocalGitPaths: true});

    // 1. Register Claude marketplace & install `alpha@official-demo`.
    const addMkt = await manager.manageAsync({type: 'marketplace_add', source: bareRepo});
    expect(addMkt.ok).toBe(true);
    expect(addMkt.snapshot.marketplaces?.length).toBe(1);
    expect(addMkt.snapshot.marketplaces?.[0]?.name).toBe('official-demo');
    expect(addMkt.snapshot.marketplaces?.[0]?.format).toBe('claude');
    expect(addMkt.snapshot.marketplaces?.[0]?.plugins.map(p => p.name)).toEqual(['alpha', 'beta']);

    const installAlpha = await manager.manageAsync({type: 'install', sourcePath: 'alpha@official-demo'});
    expect(installAlpha.ok).toBe(true);
    expect(installAlpha.plugin?.trustState).toBe('untrusted');
    expect(installAlpha.plugin?.source?.kind).toBe('marketplace');
    // `.git` must be stripped during hardened Git clone + copy.
    expect(existsSync(join(stateDir, 'plugins', 'alpha', '.git'))).toBe(false);

    // Approve SHA-256 of v1 so hooks activate.
    const trustedAlpha = await manager.manageAsync({
      type: 'trust',
      id: 'alpha',
      hash: installAlpha.plugin!.contentHash,
    });
    expect(trustedAlpha.plugin?.trustState).toBe('trusted');
    expect(manager.activeHooks()).toHaveLength(1);

    // 2. Ad-hoc install from Codex `.agents/plugins/marketplace.json` via `beta@<codexBare>` (no prior `marketplace add`).
    const installBeta = await manager.manageAsync({type: 'install', sourcePath: `beta@${codexBare}`});
    expect(installBeta.ok).toBe(true);
    expect(installBeta.plugin?.format).toBe('codex-toml');
    expect(installBeta.plugin?.trustState).toBe('no-exec');

    // 3. Push a v2 commit modifying alpha's hook command and run `update`: must pull v2 AND drop to `trust-changed`!
    writeFileSync(
      join(workRepo, 'plugins', 'alpha', '.claude-plugin', 'plugin.json'),
      JSON.stringify({name: 'alpha', version: '1.1.0', description: 'Updated hook plugin'}),
    );
    writeFileSync(
      join(workRepo, 'plugins', 'alpha', 'hooks', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {matcher: '^Bash$', hooks: [{type: 'command', command: `echo v2 > ${JSON.stringify(markerV2)}`}]},
          ],
        },
      }),
    );
    gitOrThrow(workRepo, ['add', '.']);
    gitOrThrow(workRepo, ['commit', '-m', 'v2 hook change']);
    gitOrThrow(workRepo, ['push', bareRepo, 'main']);

    const updateRes = await manager.manageAsync({type: 'update', id: 'alpha'});
    expect(updateRes.ok).toBe(true);
    expect(updateRes.plugin?.version).toBe('1.1.0');
    expect(updateRes.plugin?.trustState).toBe('trust-changed');
    expect(updateRes.plugin?.contentHash).not.toBe(installAlpha.plugin!.contentHash);
    // Security invariant: updated hooks MUST remain paused until user approves the new SHA-256!
    expect(manager.activeHooks()).toHaveLength(0);
    expect(manager.untrustedHooksCount()).toBe(1);

    // Verify `cosmew plugin marketplace list --json` CLI output reflects registered marketplace.
    let cliOut = '';
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      cliOut += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    try {
      await pluginCli(['marketplace', 'list', '--json'], stateDir);
    } finally {
      process.stdout.write = origWrite;
    }
    const mktJson = JSON.parse(cliOut);
    expect(mktJson[0]?.name).toBe('official-demo');
  });

  test('enforces SSRF, protocol, credential, and Git ref flag-injection security checks', async () => {
    expect(parsePluginInstallSpec('anthropics/claude-plugins/plugins/foo#v1.2.0')).toEqual({
      kind: 'git',
      url: 'https://github.com/anthropics/claude-plugins.git',
      subpath: 'plugins/foo',
      ref: 'v1.2.0',
    });
    expect(parsePluginInstallSpec('github:openai/codex-plugins/sub#main')).toEqual({
      kind: 'git',
      url: 'https://github.com/openai/codex-plugins.git',
      subpath: 'sub',
      ref: 'main',
    });
    expect(parsePluginInstallSpec('commit-commands@claude-plugins-official')).toEqual({
      kind: 'at-selector',
      pluginName: 'commit-commands',
      target: 'claude-plugins-official',
    });

    for (const blocked of [
      'http://github.com/org/repo.git',
      'ssh://git@github.com/org/repo.git',
      'git@github.com:org/repo.git',
      'file:///tmp/some-repo',
      'https://token@github.com/org/repo.git',
      'https://127.0.0.1/org/repo.git',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/org/repo.git',
      'https://10.0.0.5/org/repo.git',
    ]) {
      expect(() => validateRemoteGitUrl(blocked)).toThrow();
    }

    await expect(
      cloneGitRepositoryHardened('https://github.com/org/repo.git', {ref: '--upload-pack=evil'}),
    ).rejects.toMatchObject({code: 'INVALID_INPUT'});
  });

  test('retains > 256 plugins per marketplace (up to 2048) and checks out pinned 40-hex commit sha cleanly', async () => {
    const tmpRoot = createTempDir('cosmew-mkt-scale-');
    const pluginWork = join(tmpRoot, 'pinned-work');
    const pluginBare = join(tmpRoot, 'pinned-origin.git');
    const stateDir = createTempDir('cosmew-mkt-scale-state-');

    // Create commit 1 (v1.0.0) inside `plugins/pinned-pack`, then commit 2 (v2.0.0) on `main`,
    // plus commit 3 containing `.claude-plugin/marketplace.json` with 320 plugins where entry #320 pins shaV1!
    mkdirSync(join(pluginWork, 'plugins', 'pinned-pack', '.claude-plugin'), {recursive: true});
    gitOrThrow(pluginWork, ['init', '-b', 'main']);
    gitOrThrow(pluginWork, ['config', 'user.name', 'Test Bot']);
    gitOrThrow(pluginWork, ['config', 'user.email', 'test@example.com']);
    writeFileSync(
      join(pluginWork, 'plugins', 'pinned-pack', '.claude-plugin', 'plugin.json'),
      JSON.stringify({name: 'pinned-pack', version: '1.0.0', description: 'Pinned v1'}),
    );
    gitOrThrow(pluginWork, ['add', '.']);
    gitOrThrow(pluginWork, ['commit', '-m', 'v1']);
    const shaV1 = gitOrThrow(pluginWork, ['rev-parse', 'HEAD']);

    writeFileSync(
      join(pluginWork, 'plugins', 'pinned-pack', '.claude-plugin', 'plugin.json'),
      JSON.stringify({name: 'pinned-pack', version: '2.0.0', description: 'Newer v2 on main'}),
    );
    gitOrThrow(pluginWork, ['add', '.']);
    gitOrThrow(pluginWork, ['commit', '-m', 'v2']);

    mkdirSync(join(pluginWork, '.claude-plugin'), {recursive: true});
    const fillerEntries = Array.from({length: 318}, (_, idx) => ({
      name: `filler-${String(idx + 1).padStart(3, '0')}`,
      description: 'Filler catalog plugin',
      source: `./plugins/filler-${idx + 1}`,
    }));
    writeFileSync(
      join(pluginWork, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'claude-plugins-official',
        description: 'Large marketplace catalog parity test',
        plugins: [
          ...fillerEntries,
          {
            name: 'remote-url-entry',
            description: 'Remote HTTPS url entry with pinned sha',
            source: {source: 'url', url: 'https://github.com/example/pinned-pack.git', sha: shaV1},
          },
          {
            name: 'pinned-pack',
            description: 'Plugin at index 319 pinned by sha',
            source: {source: 'git-subdir', path: 'plugins/pinned-pack', sha: shaV1},
          },
        ],
      }),
    );
    gitOrThrow(pluginWork, ['add', '.']);
    gitOrThrow(pluginWork, ['commit', '-m', 'catalog with 320 plugins']);
    gitOrThrow(tmpRoot, ['clone', '--bare', pluginWork, pluginBare]);
    gitOrThrow(pluginBare, ['config', 'uploadpack.allowReachableSHA1InWant', 'true']);

    const parsedCatalog = parseMarketplaceDirectory(pluginWork);
    expect(parsedCatalog.plugins).toHaveLength(320);
    expect(parsedCatalog.plugins[318]).toMatchObject({
      name: 'remote-url-entry',
      source: {kind: 'git-url', url: 'https://github.com/example/pinned-pack.git', sha: shaV1},
    });
    expect(parsedCatalog.plugins[319]).toMatchObject({
      name: 'pinned-pack',
      source: {kind: 'git-subdir', subpath: 'plugins/pinned-pack', sha: shaV1},
    });

    const manager = new PluginManager({directory: stateDir, allowLocalGitPaths: true});
    const mktRes = await manager.manageAsync({type: 'marketplace_add', source: pluginBare});
    expect(mktRes.ok).toBe(true);
    expect(mktRes.snapshot.marketplaces?.[0]?.plugins).toHaveLength(320);

    const installedPinned = await manager.manageAsync({
      type: 'install',
      sourcePath: 'pinned-pack@claude-plugins-official',
    });
    expect(installedPinned.ok).toBe(true);
    expect(installedPinned.plugin?.version).toBe('1.0.0');
    expect(installedPinned.plugin?.source).toMatchObject({
      kind: 'marketplace',
      marketplace: 'claude-plugins-official',
      commitSha: shaV1,
    });
  });
});
