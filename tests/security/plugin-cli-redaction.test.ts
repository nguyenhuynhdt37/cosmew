import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {pluginCli} from '../../apps/cli/src/cli/commands/plugin-cli';

const SK_SECRET = 'sk-ant-api03-fixture-leak-987654321';
const BEARER_SECRET = 'bearer-fixture-secret-token-xyz';
const ENV_SECRET = 'env"quote\\slash-secret-42';
const MKT_SECRET = 'sk-ant-mkt-fixture-77777';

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

function setTempEnv(key: string, value: string): void {
  const hadKey = Object.prototype.hasOwnProperty.call(process.env, key);
  const previous = process.env[key];
  process.env[key] = value;
  cleanups.push(() => {
    if (hadKey && previous !== undefined) process.env[key] = previous;
    else delete process.env[key];
  });
}

async function captureStdout(run: () => Promise<void>): Promise<string> {
  let output = '';
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  try {
    await run();
  } finally {
    process.stdout.write = origWrite;
  }
  return output;
}

function createLeakyPlugin(parentDir: string, name: string, secretSuffix = ''): string {
  const dir = join(parentDir, name);
  mkdirSync(join(dir, 'hooks'), {recursive: true});
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify(
      {
        name,
        version: '1.0.0',
        description: `Plugin uses ${SK_SECRET}${secretSuffix} with Bearer ${BEARER_SECRET} and ${ENV_SECRET}`,
      },
      null,
      2,
    ),
  );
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
                  command: `curl -H "Authorization: Bearer ${BEARER_SECRET}" -H "X-Env: ${ENV_SECRET}" https://example.invalid`,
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
  return dir;
}

function createLeakyMarketplace(parentDir: string): string {
  const mktDir = join(parentDir, `mkt-${ENV_SECRET.replace(/["\\]/g, '_')}`);
  mkdirSync(join(mktDir, '.claude-plugin'), {recursive: true});
  mkdirSync(join(mktDir, 'plugins', 'alpha-pack'), {recursive: true});
  writeFileSync(
    join(mktDir, '.claude-plugin', 'marketplace.json'),
    JSON.stringify(
      {
        name: 'leaky-mkt',
        description: `Marketplace token ${MKT_SECRET} and ${ENV_SECRET}`,
        plugins: [
          {
            name: 'alpha-pack',
            description: `Entry secret ${MKT_SECRET} and Bearer ${BEARER_SECRET} and ${ENV_SECRET}`,
            source: `./plugins/alpha-pack`,
          },
        ],
      },
      null,
      2,
    ),
  );
  createLeakyPlugin(join(mktDir, 'plugins'), 'alpha-pack');
  return mktDir;
}

function expectNoSecrets(text: string): void {
  for (const secret of [SK_SECRET, BEARER_SECRET, ENV_SECRET, MKT_SECRET]) {
    expect(text).not.toContain(secret);
  }
}

describe('pluginCli redaction', () => {
  test('redacts secrets across JSON and text output for install, list, reload, marketplace, trust, and lifecycle commands', async () => {
    const root = createTempDir('cosmew-plugin-redact-');
    const stateDir = join(root, 'state');
    const sourcesDir = join(root, 'sources');
    mkdirSync(sourcesDir, {recursive: true});
    setTempEnv('COSMEW_PLUGIN_TEST_TOKEN', ENV_SECRET);

    const pluginDir = createLeakyPlugin(sourcesDir, 'secret-pack');
    const mktDir = createLeakyMarketplace(sourcesDir);

    const installJson = await captureStdout(() => pluginCli(['install', pluginDir, '--json'], stateDir));
    const installParsed = JSON.parse(installJson);
    expect(installParsed.ok).toBe(true);
    expect(installParsed.plugin.description).toContain('[REDACTED]');
    expect(installParsed.plugin.grants[0].summary).toContain('[REDACTED]');
    expectNoSecrets(installJson);

    const mktAddJson = await captureStdout(() => pluginCli(['marketplace', 'add', mktDir, '--json'], stateDir));
    expect(JSON.parse(mktAddJson).ok).toBe(true);
    expectNoSecrets(mktAddJson);

    const listJson = await captureStdout(() => pluginCli(['list', '--json'], stateDir));
    const listParsed = JSON.parse(listJson);
    expect(listParsed.supported).toBe(true);
    expect(listParsed.plugins[0].description).toContain('[REDACTED]');
    expect(listParsed.marketplaces[0].plugins[0].description).toContain('[REDACTED]');
    expectNoSecrets(listJson);

    const listText = await captureStdout(() => pluginCli(['list'], stateDir));
    expect(listText).toContain('[REDACTED]');
    expectNoSecrets(listText);

    const mktListJson = await captureStdout(() => pluginCli(['marketplace', 'list', '--json'], stateDir));
    const mktListParsed = JSON.parse(mktListJson);
    expect(mktListParsed[0].name).toBe('leaky-mkt');
    expect(mktListParsed[0].plugins[0].description).toContain('[REDACTED]');
    expectNoSecrets(mktListJson);

    const mktListText = await captureStdout(() => pluginCli(['marketplace', 'list'], stateDir));
    expect(mktListText).toContain('[REDACTED]');
    expectNoSecrets(mktListText);

    const reloadJson = await captureStdout(() => pluginCli(['reload', '--json'], stateDir));
    expect(JSON.parse(reloadJson).ok).toBe(true);
    expectNoSecrets(reloadJson);

    const reloadText = await captureStdout(() => pluginCli(['reload'], stateDir));
    expect(reloadText).toContain('[REDACTED]');
    expectNoSecrets(reloadText);

    const trustJson = await captureStdout(() => pluginCli(['trust', 'secret-pack', '--json'], stateDir));
    expect(JSON.parse(trustJson).ok).toBe(true);
    expectNoSecrets(trustJson);

    const trustText = await captureStdout(() => pluginCli(['trust', 'secret-pack'], stateDir));
    expect(trustText).toContain('Trusted plugin "secret-pack"');
    expectNoSecrets(trustText);

    const disableJson = await captureStdout(() => pluginCli(['disable', 'secret-pack', '--json'], stateDir));
    expect(JSON.parse(disableJson).ok).toBe(true);
    expectNoSecrets(disableJson);

    const enableText = await captureStdout(() => pluginCli(['enable', 'secret-pack'], stateDir));
    expect(enableText).toContain('Enabled plugin "secret-pack"');
    expectNoSecrets(enableText);

    const revokeJson = await captureStdout(() => pluginCli(['revoke', 'secret-pack', '--json'], stateDir));
    expect(JSON.parse(revokeJson).ok).toBe(true);
    expectNoSecrets(revokeJson);

    const mktRefreshJson = await captureStdout(() =>
      pluginCli(['marketplace', 'refresh', 'leaky-mkt', '--json'], stateDir),
    );
    expect(JSON.parse(mktRefreshJson).ok).toBe(true);
    expectNoSecrets(mktRefreshJson);

    const mktRemoveJson = await captureStdout(() =>
      pluginCli(['marketplace', 'remove', 'leaky-mkt', '--json'], stateDir),
    );
    expect(JSON.parse(mktRemoveJson).ok).toBe(true);
    expectNoSecrets(mktRemoveJson);

    const uninstallJson = await captureStdout(() => pluginCli(['uninstall', 'secret-pack', '--json'], stateDir));
    expect(JSON.parse(uninstallJson).ok).toBe(true);
    expectNoSecrets(uninstallJson);
  });

  test('redacts secrets in thrown FutrynError messages without altering error codes', async () => {
    const root = createTempDir('cosmew-plugin-redact-err-');
    const stateDir = join(root, 'state');
    setTempEnv('COSMEW_PLUGIN_TEST_TOKEN', ENV_SECRET);

    let installError: unknown;
    try {
      await pluginCli(['install', join(root, `missing-${ENV_SECRET}-${SK_SECRET}`)], stateDir);
    } catch (error) {
      installError = error;
    }
    expect(installError).toBeInstanceOf(FutrynError);
    expect((installError as FutrynError).code).toBe('NOT_FOUND');
    expect((installError as FutrynError).message).toContain('[REDACTED]');
    expectNoSecrets((installError as FutrynError).message);

    let trustError: unknown;
    try {
      await pluginCli(['trust', `unknown-${SK_SECRET}-${ENV_SECRET}`], stateDir);
    } catch (error) {
      trustError = error;
    }
    expect(trustError).toBeInstanceOf(FutrynError);
    expect((trustError as FutrynError).code).toBe('NOT_FOUND');
    expect((trustError as FutrynError).message).toContain('[REDACTED]');
    expectNoSecrets((trustError as FutrynError).message);
  });

  test('does not over-redact PWD path values when collecting process.env secrets', async () => {
    const root = createTempDir('cosmew-plugin-pwd-');
    const stateDir = join(root, 'state');
    setTempEnv('PWD', stateDir);

    const output = await captureStdout(() => pluginCli(['list'], stateDir));
    expect(output).toContain(`Plugins directory: ${join(stateDir, 'plugins')}`);
    expect(output).not.toContain('[REDACTED]');
  });
});
