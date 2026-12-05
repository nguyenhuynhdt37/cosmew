import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {FutrynError, type Account, type ModelEvent, type SessionRecord} from '@cosmew/contracts';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {createClientFixture} from '../../apps/tui/src/core/testing/client-fixture';
import {fixtureServer, memoryVault} from '../fixtures';

setDefaultTimeout(30_000);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

describe('/doctor and cosmew doctor passive runtime diagnostics', () => {
  test('diagnose reports sandbox/permissions, extensions, passive MCP status, and cache telemetry without spawning MCP servers', async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'cosmew-doctor-diag-'));
    const stateDir = join(baseDir, 'state');
    const workspace = join(baseDir, 'workspace');
    const pluginsDir = join(stateDir, 'plugins');
    const pluginSrc = join(baseDir, 'sample-plugin');
    const mcpSpawnMarker = join(baseDir, 'MCP_SPAWNED');
    const mcpScript = join(baseDir, 'spawn-trap.ts');

    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    chmodSync(stateDir, 0o700);
    mkdirSync(join(workspace, '.cosmew'), {recursive: true});
    mkdirSync(pluginsDir, {recursive: true});
    mkdirSync(pluginSrc, {recursive: true});

    // Untrusted repo settings with an allow rule and a hook -> surfaces pendingTrust + untrustedHooksCount warnings.
    writeFileSync(
      join(workspace, '.cosmew', 'settings.json'),
      JSON.stringify({
        permissions: {allow: ['Read(./src/**)']},
        hooks: {
          PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: 'echo untrusted-repo-hook'}]}],
        },
      }),
    );

    // A plugin installed with a hook (untrusted by default) -> awaiting trust in Extensions summary.
    writeFileSync(
      join(pluginSrc, 'plugin.json'),
      JSON.stringify({
        name: 'diag-plugin',
        version: '1.0.0',
        description: 'Diagnostic fixture plugin',
      }),
    );
    mkdirSync(join(pluginSrc, 'hooks'), {recursive: true});
    writeFileSync(
      join(pluginSrc, 'hooks', 'hooks.json'),
      JSON.stringify({
        PreToolUse: [{matcher: 'Read', hooks: [{type: 'command', command: 'echo plugin-hook'}]}],
      }),
    );

    // Custom LSP server in user config.toml + host config problem to verify combined reporting.
    const configPath = join(stateDir, 'config.toml');
    writeFileSync(
      configPath,
      `
[lsp.custom_ts]
extensions = [".ts"]
roots = ["tsconfig.json"]
command = "typescript-language-server"
args = ["--stdio"]

[model_providers.bad]
base_url = "http://insecure.example/v1"
`,
      {mode: 0o600},
    );
    chmodSync(configPath, 0o600);

    // MCP stdio server pointing to a script that creates a marker file if ever spawned.
    writeFileSync(
      mcpScript,
      `import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(mcpSpawnMarker)}, 'spawned');
process.exit(0);
`,
    );
    writeFileSync(
      join(stateDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          passive_trap: {command: process.execPath, args: [mcpScript]},
          disabled_srv: {command: process.execPath, args: [mcpScript], enabled: false},
        },
      }),
    );

    const server = fixtureServer();
    cleanups.push(async () => {
      server.server.stop(true);
      rmSync(baseDir, {recursive: true, force: true});
    });

    const app = startup(stateDir, {vault: memoryVault(), skillsHome: stateDir, memoriesHome: stateDir});
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });

    // Install the fixture plugin (remains untrusted) and set up a connected account with cache telemetry usage.
    const installResult = app.pluginManager.install(pluginSrc);
    expect(installResult.ok).toBe(true);

    const provider = server.provider('responses');
    app.registry.add(provider);
    const key = crypto.randomUUID();
    await app.vault.set(key, 'sk-doctor-secret-123');
    const account = await app.accounts.add(provider.id, 'diag-acc', {kind: 'keyring', key}, 'sk-doctor-secret-123');

    const client = app.createFutrynClient(workspace);
    client.addManualModel('fixture-model', account.id);
    client.selectModel('fixture-model');
    client.addAdditionalDirectory(baseDir);

    // Record a turn with cached_tokens so Cache telemetry reports input, cacheRead, and hit ratio.
    server.set({cacheTokens: 3});
    const events: ModelEvent[] = [];
    for await (const ev of client.sendMessage('hello doctor')) events.push(ev);
    expect(events.some(e => e.type === 'completed')).toBe(true);

    const report = await client.diagnose();
    // 1. Existing leading lines preserved
    expect(report).toContain('Connected: diag-acc;');
    expect(report).toContain('Runtime and private settings loaded.');
    expect(report).toContain('Host config problems (~/.cosmew/config.toml): bad: base_url must use https');

    // 2. Sandbox & permissions line with pendingTrust and untrusted hook warnings
    expect(report).toContain('Sandbox & permissions: mode=default, sandbox=disabled, additionalDirectories=1');
    expect(report).toContain('1 pending trust');
    expect(report).toContain('untrusted hook(s)');

    // 3. Extensions line (1 installed plugin awaiting trust, 0 active hooks, LSP configured)
    expect(report).toContain('Extensions: plugins=1 installed (1 enabled, 1 awaiting trust), hooks=0 active, LSP=');

    // 4. MCP passive snapshot (no spawn!)
    expect(report).toContain('MCP: 2 server(s) (1 stopped, 1 disabled)');
    expect(existsSync(mcpSpawnMarker)).toBe(false);

    // 5. Cache telemetry with hit ratio (3 / 4 = 75%)
    expect(report).toContain('Cache telemetry: input=4, cacheRead=3, cacheWrite=n/a (hit 75%)');

    // 6. Secret redaction check
    expect(report).not.toContain('sk-doctor-secret-123');
  });

  test('diagnose preserves backward-compat no-account message, UNSUPPORTED propagation, and defensive error handling', async () => {
    const noAccountFixture = createClientFixture();
    const noAccountReport = await noAccountFixture.client.diagnose();
    expect(noAccountReport).toBe('No active account. Use /login. Runtime and private settings loaded.');

    const throwingDiagnosticsFixture = createClientFixture({
      runtimeDiagnostics: () => {
        throw new Error('boom');
      },
      sanitizeText: text => text.replace('SECRET_VAL', '[REDACTED]'),
    });
    expect(await throwingDiagnosticsFixture.client.diagnose()).toBe(
      'No active account. Use /login. Runtime and private settings loaded.',
    );

    const account: Account = {
      id: crypto.randomUUID(),
      providerId: 'openai',
      alias: 'personal',
      credential: {kind: 'none'},
      status: 'valid',
      validatedAt: null,
    };
    const unsupportedFixture = createClientFixture({
      listAccounts: () => [account],
      getAccount: () => account,
      validateAccount: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
    });
    unsupportedFixture.settings.accounts = [account];
    unsupportedFixture.settings.activeAccountId = account.id;
    await expect(unsupportedFixture.client.diagnose()).rejects.toMatchObject({code: 'UNSUPPORTED'});

    const sanitizedFixture = createClientFixture({
      runtimeDiagnostics: () => ['MCP: 1 server(s) (1 failed); problems: SECRET_VAL leaked'],
      sanitizeText: text => text.replaceAll('SECRET_VAL', '[REDACTED]'),
    });
    const sanitizedReport = await sanitizedFixture.client.diagnose();
    expect(sanitizedReport).not.toContain('SECRET_VAL');
    expect(sanitizedReport).toContain('[REDACTED]');

    // Verify full Cache telemetry formatting when both cacheReadTokens and cacheWriteTokens are reported.
    const sessionId = crypto.randomUUID();
    const record: SessionRecord = {
      id: sessionId,
      title: 'Telemetry Check',
      selection: {accountId: account.id, modelId: 'fixture-model'},
      revision: 1,
      messageCount: 0,
      lastState: 'committed',
      preview: '',
      messages: [],
      turns: [
        {
          requestId: crypto.randomUUID(),
          accountId: account.id,
          modelId: 'fixture-model',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          outcome: 'completed',
          context: null,
          usage: {
            inputTokens: 1000,
            outputTokens: 50,
            cacheReadTokens: 800,
            cacheWriteTokens: 100,
            costUSD: 0.01,
          },
        },
      ],
    };
    const fullTelemetryFixture = createClientFixture({
      startSession: () => ({
        id: sessionId,
        selection: record.selection,
        messages: [],
      }),
      getSession: id => (id === sessionId ? record : undefined),
    });
    fullTelemetryFixture.client.createSession();
    const telemetryReport = await fullTelemetryFixture.client.diagnose();
    expect(telemetryReport).toContain('Cache telemetry: input=1000, cacheRead=800, cacheWrite=100 (hit 80%)');
  });

  test('cosmew doctor and cosmew doctor --json CLI include passive diagnostics without spawning MCP', async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'cosmew-cli-doctor-'));
    const stateDir = join(baseDir, 'state');
    const workspace = join(baseDir, 'ws');
    const trapMarker = join(baseDir, 'CLI_MCP_SPAWNED');
    const trapScript = join(baseDir, 'trap.ts');
    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    chmodSync(stateDir, 0o700);
    mkdirSync(workspace, {recursive: true});
    cleanups.push(() => rmSync(baseDir, {recursive: true, force: true}));

    writeFileSync(
      trapScript,
      `import {writeFileSync} from 'node:fs';\nwriteFileSync(${JSON.stringify(trapMarker)}, 'spawned');\n`,
    );
    writeFileSync(
      join(stateDir, 'mcp.json'),
      JSON.stringify({mcpServers: {trap: {command: process.execPath, args: [trapScript]}}}),
    );

    const runCli = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, resolve('apps/cli/src/index.ts'), ...args], {
        cwd: workspace,
        env: {...process.env, COSMEW_HOME: stateDir},
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return {stdout, stderr, code};
    };

    const plain = await runCli('doctor');
    expect(plain.code).toBe(0);
    expect(plain.stdout).toContain('No active account. Use /login. Runtime and private settings loaded.');
    expect(plain.stdout).toContain('Sandbox & permissions:');
    expect(plain.stdout).toContain('Extensions:');
    expect(plain.stdout).toContain('MCP: 1 server(s) (1 stopped)');
    expect(existsSync(trapMarker)).toBe(false);

    const jsonRes = await runCli('doctor', '--json');
    expect(jsonRes.code).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout) as string;
    expect(parsed).toContain('Sandbox & permissions:');
    expect(parsed).toContain('Extensions:');
    expect(parsed).toContain('MCP: 1 server(s) (1 stopped)');
    expect(existsSync(trapMarker)).toBe(false);
  });
});
