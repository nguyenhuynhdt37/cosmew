import {
  CosmewError,
  emptyImageModelStatus,
  type CredentialRef,
  type CredentialVault,
  type SettingsStore,
} from '@cosmew/contracts';
import {providerPresets} from '@cosmew/models';
import {
  CosmewIpcHost,
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteCosmewClient,
  SLASH_COMMANDS,
  UnsupportedRemoteError,
  buildRemoteSnapshot,
  encodeWireValue,
  parseSlashCommand,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {WorkspaceRoot} from '@cosmew/workspace';
import {afterEach, describe, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {toolKind} from '../acp/update-helpers';
import {startup} from '../bootstrap/startup';
import {handleChatSlashCommand, type ChatSlashContext} from '../commands/chat/slash';
import {formatImageModelStatus} from '../commands/image-models';
import {handleModelsCommand} from '../commands/models';
import {grantLabel, toolPermissionRequest} from '../permissions/approvals';
import {createImageGenerationService} from './image-generation';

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
    const client = app.createCosmewClient(workspace);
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
    expect(() => client.selectImageModel({accountId: 'not-a-uuid', modelId: 'gpt-image-1'})).toThrow(CosmewError);
    expect(() => client.selectImageModel({accountId: anthropic.id, modelId: 'claude-sonnet-4'})).toThrow(
      /does not support image generation/i,
    );
    await app.accounts.logout(openai.id, false);
    expect(() => client.selectImageModel({accountId: openai.id, modelId: 'gpt-image-1'})).toThrow(/logged-out/i);
  });

  test('RemoteCosmewClient reads imageModelStatus from snapshot and mutates via selectImageModel RPC', async () => {
    const {app, workspace, google, openai} = await setupMultiAccountApp();
    const backendClient = app.createCosmewClient(workspace);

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

    await expect(handleModelsCommand(app, 'image', 'use', {}, signal, unusedAccount, [])).rejects.toThrow(CosmewError);
    await expect(
      handleModelsCommand(app, 'image', 'use', {}, signal, unusedAccount, ['openai-main', 'gpt-image-1']),
    ).rejects.toThrow(/Usage: cosmew models image use <model> \[--account <id-or-alias>\] \(or <account>:<model>\)\./);
    await expect(handleModelsCommand(app, 'image', 'unknown', {}, signal, unusedAccount, [])).rejects.toThrow(
      CosmewError,
    );
  });

  test('select() validates atomically inside update() and createScopedSettings skips invalid session accounts', async () => {
    const {app, google, openai} = await setupMultiAccountApp();

    // Mark openai invalid; session-scoped status must ignore it and fall through to priority-ranked Google.
    app.settings.update(state => {
      const target = state.accounts.find(a => a.id === openai.id)!;
      target.status = 'invalid';
    });
    const scoped = app.imageGeneration.forSession(() => openai.id);
    const status = scoped.status();
    expect(status.resolved?.source).toBe('priority-ranked');
    expect(status.resolved?.candidate.accountId).toBe(google.id);

    // Simulate a TOCTOU race where read() sees a valid account, but update() sees it invalidated.
    let reads = 0;
    const racyStore: SettingsStore = {
      read: () => {
        reads++;
        return app.settings.read();
      },
      update: change => {
        app.settings.update(next => {
          const target = next.accounts.find(a => a.id === google.id)!;
          target.status = 'invalid';
          change(next);
        });
      },
    };
    const racyService = createImageGenerationService({
      settings: racyStore,
      hostConfig: app.hostConfig,
      getFallbackRouting: () => ({imageFallback: false}),
      transport: account => app.transport(account),
    });

    expect(() => racyService.select({accountId: google.id, modelId: 'imagen-3.0-generate-002'})).toThrow(
      /is invalid and cannot be selected/i,
    );
    expect(reads).toBe(0);
    expect(app.settings.read().imageSelection ?? null).toBeNull();
  });

  test('formatImageModelStatus highlights stale pinned selection when missing from candidates', () => {
    const staleId = '11111111-1111-4111-8111-111111111111';
    const rendered = formatImageModelStatus({
      ...emptyImageModelStatus(),
      pinned: {accountId: staleId, modelId: 'retired-image-model'},
    });
    expect(rendered).toContain(`${staleId} · retired-image-model (stale / unavailable — run clear to reset)`);
  });

  test('RemoteSnapshotCache.init() defaults missing imageModelStatus for backward compatibility', async () => {
    const {app, workspace} = await setupMultiAccountApp();
    const backendClient = app.createCosmewClient(workspace);
    const legacySnapshot = {...buildRemoteSnapshot(backendClient)} as Record<string, unknown>;
    delete legacySnapshot.imageModelStatus;

    let onBackendMessage: ((message: RemoteBackendMessage) => void) | undefined;
    const remote = await RemoteCosmewClient.connect({
      send(message) {
        if (message.type === 'hello') {
          queueMicrotask(() => {
            onBackendMessage?.({
              type: 'hello-ack',
              protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
              revision: 1,
              state: encodeWireValue(legacySnapshot),
            });
          });
        }
      },
      onMessage(listener) {
        onBackendMessage = listener;
        return () => {
          onBackendMessage = undefined;
        };
      },
      onExit: () => () => {},
      close: () => {},
    });

    try {
      expect(remote.imageModelStatus()).toEqual(emptyImageModelStatus());
    } finally {
      remote.detach();
    }
  });

  test('generate_image approval input, grantLabel, ACP toolKind, and bypassPermissions ask protection', async () => {
    const {app, workspace} = await setupMultiAccountApp();
    const ws = new WorkspaceRoot(workspace);

    const normalInput = toolPermissionRequest({
      tool: 'generate_image',
      capability: 'fs.write',
      target: 'assets/hero.png',
      reason: 'workspace-write',
      scopeKey: 'image:abcdef1234567890',
    });
    expect(normalInput.action).toBe('Generate image and write file');
    expect(normalInput.alwaysRule).toBe('Tool(generate_image)');
    expect(normalInput.decisions).toEqual(['once', 'session', 'always']);
    expect(normalInput.extraRule).toEqual({tool: 'Tool', target: 'generate_image'});

    const ruleAskInput = toolPermissionRequest({
      tool: 'generate_image',
      capability: 'fs.write',
      target: 'assets/hero.png',
      reason: 'project-write-rule',
      scopeKey: 'image:abcdef1234567890',
    });
    expect(ruleAskInput.action).toBe('Generate image and write file');
    expect(ruleAskInput.alwaysRule).toBe('Tool(generate_image)');
    expect(ruleAskInput.reason).toContain('image generation API');
    expect(ruleAskInput.reason).not.toContain('Edit(');

    const outsideInput = toolPermissionRequest({
      tool: 'generate_image',
      capability: 'fs.write',
      target: '/tmp/outside.png',
      reason: 'outside-writable-roots',
      scopeKey: 'image:abcdef1234567890',
    });
    expect(outsideInput.alwaysRule).toBe('Edit(//tmp/outside.png)');

    const secretInput = toolPermissionRequest({
      tool: 'generate_image',
      capability: 'fs.write',
      target: '.env',
      reason: 'secret-file-write',
      scopeKey: 'image:abcdef1234567890',
    });
    expect(secretInput.alwaysRule).toBeUndefined();
    expect(secretInput.decisions).toEqual(['once', 'session']);

    expect(grantLabel({capability: 'fs.write', target: 'image:abcdef1234567890'}, ws)).toBe('Image write abcdef123456');
    expect(grantLabel({capability: 'fs.write', target: 'patch:abcdef1234567890'}, ws)).toBe('Exact patch abcdef123456');
    expect(toolKind('generate_image')).toBe('edit');

    // `ask: ["Tool(generate_image)"]` must NEVER be bypassed in `bypassPermissions` mode.
    const bypassDir = mkdtempSync(join(tmpdir(), 'cosmew-img-bypass-'));
    const bypassApp = startup(bypassDir, {
      vault: createMemoryVault(),
      offline: true,
      skillsHome: bypassDir,
      memoriesHome: bypassDir,
      permissions: {mode: 'bypassPermissions'},
    });
    cleanups.push(() => {
      bypassApp.db.close();
      rmSync(bypassDir, {recursive: true, force: true});
    });
    const client = bypassApp.createCosmewClient(workspace);
    client.setSettingsTrustPrompts(false);
    client.setToolsEnabled(true);
    client.addPermissionRule('ask', 'Tool(generate_image)', 'user');
    const pendingAsk = client.requestPermission(ruleAskInput);
    const pending = client.listPendingPermissions();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.action).toBe('Generate image and write file');
    client.resolvePermission(pending[0]!.approvalId, pending[0]!.scopeHash, 'once');
    expect(await pendingAsk).toBe('once');

    client.addPermissionRule('deny', 'Tool(generate_image)', 'user');
    expect(await client.requestPermission(ruleAskInput)).toBe('deny');
    expect(client.listPendingPermissions()).toHaveLength(0);
    void app;
  });

  test('handleChatSlashCommand supports /image-model and /imgmodel (list, status, clear, <ref>) via telemetryClient', async () => {
    const {app, workspace, openai} = await setupMultiAccountApp();
    const client = app.createCosmewClient(workspace);
    client.addManualModel('gpt-5', openai.id);
    client.selectModel('gpt-5', {accountId: openai.id, scope: 'session'});

    let selectImageCalls = 0;
    const origSelect = client.selectImageModel.bind(client);
    client.selectImageModel = selection => {
      selectImageCalls++;
      return origSelect(selection);
    };

    const ctx: ChatSlashContext = {
      app,
      options: {},
      project: undefined,
      signal: new AbortController().signal,
      input: {
        ask: async () => '',
        close: () => {},
      } as unknown as ChatSlashContext['input'],
      telemetryClient: () => client,
      getConversation: () => undefined,
      getConversationAccountId: () => openai.id,
      setConversation: () => {},
      getFastMode: () => false,
      setFastMode: () => {},
      clearConversation: () => {},
      resetConversation: () => {},
    };

    const runSlash = async (raw: string) => {
      let handled = false;
      const out = await captureStdout(async () => {
        handled = await handleChatSlashCommand(ctx, raw, raw, parseSlashCommand(raw));
      });
      return {handled, out};
    };

    const listRes = await runSlash('/image-model list');
    expect(listRes.handled).toBe(true);
    expect(listRes.out).toContain('Active image model: openai-main · openai/');
    expect(listRes.out).toContain('source: active-account');

    const statusRes = await runSlash('/imgmodel status');
    expect(statusRes.handled).toBe(true);
    expect(statusRes.out).toContain('Pinned: auto (4-tier priority)');

    const pinRes = await runSlash('/image-model gpt-image-1');
    expect(pinRes.handled).toBe(true);
    expect(selectImageCalls).toBe(1);
    expect(pinRes.out).toContain('Pinned image model: openai-main · openai/gpt-image-1');
    expect(client.imageModelStatus().pinned).toEqual({accountId: openai.id, modelId: 'gpt-image-1'});

    const clearRes = await runSlash('/imgmodel clear');
    expect(clearRes.handled).toBe(true);
    expect(selectImageCalls).toBe(2);
    expect(clearRes.out).toContain('Cleared pinned image model');
    expect(client.imageModelStatus().pinned).toBeNull();
  });
});
