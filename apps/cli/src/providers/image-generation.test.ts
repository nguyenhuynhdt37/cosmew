import {afterEach, describe, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FutrynError, type CredentialRef, type CredentialVault} from '@cosmew/contracts';
import {providerPresets} from '@cosmew/models';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  SLASH_COMMANDS,
  UnsupportedRemoteError,
  parseSlashCommand,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {startup} from '../bootstrap/startup';
import {handleModelsCommand} from '../commands/models';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function createMemoryVault(): CredentialVault {
  const store = new Map<string, string>();
  return {
    async get(ref: CredentialRef) {
      return ref.kind === 'keyring' ? store.get(ref.key) : undefined;
    },
    async set(key: string, secret: string) {
      store.set(key, secret);
    },
    async delete(ref: CredentialRef) {
      if (ref.kind === 'keyring') store.delete(ref.key);
    },
  };
}

async function setupMultiAccountApp() {
  const stateDir = mkdtempSync(join(tmpdir(), 'cosmew-img-state-'));
  const workspace = mkdtempSync(join(tmpdir(), 'cosmew-img-ws-'));
  const app = startup(stateDir, {
    vault: createMemoryVault(),
    offline: true,
    skillsHome: stateDir,
    memoriesHome: stateDir,
  });
  cleanups.push(() => {
    app.db.close();
    rmSync(stateDir, {recursive: true, force: true});
    rmSync(workspace, {recursive: true, force: true});
  });

  const addSignedIn = async (providerId: string, alias: string, secret: string) => {
    const preset = providerPresets.find(p => p.id === providerId)!;
    if (!app.registry.list().some(p => p.id === providerId)) app.registry.add(preset);
    const key = crypto.randomUUID();
    await app.vault.set(key, secret);
    return app.accounts.add(providerId, alias, {kind: 'keyring', key}, secret);
  };

  const google = await addSignedIn('gemini', 'google-main', 'sk-gemini-test-secret');
  const openai = await addSignedIn('openai', 'openai-main', 'sk-openai-test-secret');
  const anthropic = await addSignedIn('anthropic', 'claude-main', 'sk-anthropic-test-secret');
  app.accounts.use(anthropic.id);
  return {app, stateDir, workspace, google, openai, anthropic};
}

async function captureStdout(work: () => Promise<void> | void): Promise<string> {
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stdout.write;
  try {
    await work();
  } finally {
    process.stdout.write = orig;
  }
  return chunks.join('');
}

describe('Phase 4A: SDK, Remote IPC, and CLI image generation wiring', () => {
  test('/image-model and /imgmodel are registered in SLASH_COMMANDS and parse cleanly', () => {
    const def = SLASH_COMMANDS.find(item => item.command === '/image-model');
    expect(def).toBeDefined();
    expect(def?.aliases).toEqual(['/imgmodel']);
    expect(def?.category).toBe('Providers & Models');
    expect(def?.description).toBe('Select or inspect the prioritized image generation model across signed-in accounts');
    expect(parseSlashCommand('/image-model').definition?.command).toBe('/image-model');
    expect(parseSlashCommand('/imgmodel clear')).toMatchObject({
      definition: {command: '/image-model'},
      args: 'clear',
    });
  });

  test('imageGeneration resolves 4-tier priority, live [model_routing], session account, and validates pins', async () => {
    const {app, stateDir, workspace, google, openai, anthropic} = await setupMultiAccountApp();

    // Anthropic is active globally, so automatic ranking falls through to Tier 1 (Google Gemini).
    expect(app.settings.read().activeAccountId).toBe(anthropic.id);
    const autoStatus = app.imageGeneration.status();
    expect(autoStatus.pinned).toBeNull();
    expect(autoStatus.fallbackEnabled).toBe(false);
    expect(autoStatus.resolved?.source).toBe('priority-ranked');
    expect(autoStatus.resolved?.candidate.accountId).toBe(google.id);
    expect(autoStatus.resolved?.candidate.providerId).toBe('gemini');

    // Workspace client with OpenAI active session prefers OpenAI under Tier 2 (active-account).
    const client = app.createFutrynClient(workspace);
    client.addManualModel('gpt-5', openai.id);
    client.selectModel('gpt-5', {accountId: openai.id, scope: 'session'});
    client.setToolsEnabled(true);
    const sessionStatus = client.imageModelStatus();
    expect(sessionStatus.resolved?.source).toBe('active-account');
    expect(sessionStatus.resolved?.candidate.accountId).toBe(openai.id);
    expect(client.availableTools()).toContain('generate_image');

    // Live [model_routing] in config.toml takes priority over active-account without restart.
    const configPath = join(stateDir, 'config.toml');
    writeFileSync(
      configPath,
      '[model_routing]\nimage_model = "gemini:imagen-3.0-generate-002"\nimage_fallback = true\n',
    );
    chmodSync(configPath, 0o600);
    const configStatus = client.imageModelStatus();
    expect(configStatus.configuredModel).toBe('gemini:imagen-3.0-generate-002');
    expect(configStatus.fallbackEnabled).toBe(true);
    expect(configStatus.resolved?.source).toBe('config');
    expect(configStatus.resolved?.candidate.modelId).toBe('imagen-3.0-generate-002');

    // Pinning overrides config default; clearing restores config default.
    const pinnedStatus = client.selectImageModel({accountId: openai.id, modelId: 'gpt-image-1'});
    expect(pinnedStatus.pinned).toEqual({accountId: openai.id, modelId: 'gpt-image-1'});
    expect(pinnedStatus.resolved?.source).toBe('pinned');
    expect(pinnedStatus.resolved?.candidate.modelId).toBe('gpt-image-1');

    const cleared = client.selectImageModel(null);
    expect(cleared.pinned).toBeNull();
    expect(cleared.resolved?.source).toBe('config');

    // Defensive validation rejects invalid input, unsupported providers, and logged-out accounts.
    expect(() => client.selectImageModel({accountId: 'not-a-uuid', modelId: 'gpt-image-1'})).toThrow(FutrynError);
    expect(() => client.selectImageModel({accountId: anthropic.id, modelId: 'claude-sonnet-4'})).toThrow(
      /does not support image generation/i,
    );
    await app.accounts.logout(openai.id, false);
    expect(() => client.selectImageModel({accountId: openai.id, modelId: 'gpt-image-1'})).toThrow(/logged-out/i);
  });

  test('RemoteCosmewClient reads imageModelStatus from snapshot and mutates via selectImageModel RPC', async () => {
    const {app, workspace, google, openai} = await setupMultiAccountApp();
    const backendClient = app.createFutrynClient(workspace);

    const requests = new Set<(message: RemoteClientMessage) => void>();
    const replies = new Set<(message: RemoteBackendMessage) => void>();
    const host = new CosmewIpcHost(backendClient, {
      send: message => replies.forEach(listener => listener(message)),
      onMessage(listener) {
        requests.add(listener);
        return () => requests.delete(listener);
      },
    });
    const remote = await RemoteCosmewClient.connect({
      send: message => requests.forEach(listener => listener(message)),
      onMessage(listener) {
        replies.add(listener);
        return () => replies.delete(listener);
      },
      onExit: () => () => {},
      close: () => replies.clear(),
    });

    try {
      expect(remote.imageModelStatus().resolved?.candidate.accountId).toBe(google.id);
      expect(() => remote.selectImageModel({accountId: openai.id, modelId: 'gpt-image-1'})).toThrow(
        UnsupportedRemoteError,
      );

      const updated = await remote.call('selectImageModel', {accountId: openai.id, modelId: 'gpt-image-1'});
      expect(updated.pinned).toEqual({accountId: openai.id, modelId: 'gpt-image-1'});
      // Snapshot must already reflect the new pin immediately when the mutating RPC resolves.
      expect(remote.imageModelStatus().pinned).toEqual({accountId: openai.id, modelId: 'gpt-image-1'});
      expect(remote.imageModelStatus().resolved?.source).toBe('pinned');

      const reset = await remote.call('selectImageModel', null);
      expect(reset.pinned).toBeNull();
      expect(remote.imageModelStatus().pinned).toBeNull();
    } finally {
      remote.detach();
      await host.dispose();
    }
  });

  test('CLI `models image` supports list, use (<model> and <scope>:<model>), clear, and --json', async () => {
    const {app, google, openai} = await setupMultiAccountApp();
    const signal = new AbortController().signal;
    const unusedAccount = () => {
      throw new Error('account() should not be required for models image');
    };

    const listJson = await captureStdout(() =>
      handleModelsCommand(app, 'image', undefined, {json: true}, signal, unusedAccount, []),
    );
    const parsedList = JSON.parse(listJson);
    expect(parsedList.resolved.candidate.accountId).toBe(google.id);
    expect(parsedList.candidates.length).toBeGreaterThanOrEqual(4);

    const useText = await captureStdout(() =>
      handleModelsCommand(app, 'image', 'use', {}, signal, unusedAccount, ['openai-main:gpt-image-1']),
    );
    expect(useText).toContain('Pinned image model: openai-main · openai/gpt-image-1');
    expect(useText).toContain('source: pinned');
    expect(app.settings.read().imageSelection).toEqual({accountId: openai.id, modelId: 'gpt-image-1'});

    const useFlagJson = await captureStdout(() =>
      handleModelsCommand(app, 'image', 'use', {account: 'google-main', json: true}, signal, unusedAccount, [
        'imagen-3.0-generate-002',
      ]),
    );
    const parsedUse = JSON.parse(useFlagJson);
    expect(parsedUse.pinned).toEqual({accountId: google.id, modelId: 'imagen-3.0-generate-002'});
    expect(parsedUse.resolved.source).toBe('pinned');

    const clearText = await captureStdout(() =>
      handleModelsCommand(app, 'image', 'clear', {}, signal, unusedAccount, []),
    );
    expect(clearText).toContain('Cleared pinned image model');
    expect(app.settings.read().imageSelection).toBeNull();

    await expect(handleModelsCommand(app, 'image', 'use', {}, signal, unusedAccount, [])).rejects.toThrow(FutrynError);
    await expect(handleModelsCommand(app, 'image', 'unknown', {}, signal, unusedAccount, [])).rejects.toThrow(
      FutrynError,
    );
  });
});
