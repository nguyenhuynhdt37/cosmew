/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {accountSchema, FutrynError, providerSchema} from '@cosmew/contracts';
import {render, routed, key} from '../models/testing';
import {settle, waitForFrame} from '../../../solid/testing';
import {dialogFixture, provider, account, model, selection} from '../../../core/features/picker/test-fixture';
import {ModelsDialog, EffortDialog} from '.';

const down = '\x1b[B';
const enter = '\r';
const esc = '\x1b';

test('models dialog groups Recent, connected providers, and dimmed not-connected providers with search', async () => {
  const secondProvider = providerSchema.parse({
    id: 'anthropic',
    name: 'Claude',
    baseURL: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    auth: 'api-key',
    catalog: 'anthropic',
    metadataVersion: 1,
  });
  const disconnectedProvider = providerSchema.parse({
    id: 'deepseek',
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com',
    protocol: 'chat',
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
  });
  const secondAccount = accountSchema.parse({
    id: '22222222-2222-4222-8222-222222222222',
    providerId: secondProvider.id,
    alias: 'Claude Work',
    credential: {kind: 'none'},
    status: 'valid',
    validatedAt: null,
  });
  const claudeModel = {...model, id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5'};
  const fixture = dialogFixture({
    listProviders: () => [provider, secondProvider],
    listAccounts: () => [account, secondAccount],
    getAccount: id => (id === secondAccount.id ? secondAccount : account),
    cachedModels: acc => (acc.id === secondAccount.id ? [claudeModel] : [model]),
    listIntegrations: () => [
      {provider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
      {provider: secondProvider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
      {provider: disconnectedProvider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
    ],
  });
  fixture.settings.providers = [provider, secondProvider];
  fixture.settings.accounts = [account, secondAccount];
  fixture.settings.recentModels = [{accountId: secondAccount.id, modelId: claudeModel.id}];

  const view = await routed(() => <ModelsDialog visibleRows={16} />, fixture);
  await settle();
  const frame = view.lastFrame()!;
  expect(frame).toContain('Recent');
  expect(frame).toContain('Sample API');
  expect(frame).toContain('Claude');
  expect(frame).toContain('DeepSeek (not connected)');
  expect(frame.indexOf('Recent')).toBeLessThan(frame.indexOf('Sample API'));
  expect(frame.indexOf('Sample API')).toBeLessThan(frame.indexOf('DeepSeek (not connected)'));

  // Search works with letters 'a' and 's' without being hijacked by shortcuts
  await key(view, 'sonnet');
  expect(view.lastFrame()).toContain('claude-sonnet-4-5');
  expect(view.lastFrame()).not.toContain('deepseek-chat');
});

test('selecting a model on another connected account with chat history asks ADR 0009 confirmation', async () => {
  const otherProvider = providerSchema.parse({
    id: 'anthropic',
    name: 'Claude',
    baseURL: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    auth: 'api-key',
    catalog: 'anthropic',
    metadataVersion: 1,
  });
  const otherAccount = accountSchema.parse({
    id: '22222222-2222-4222-8222-222222222222',
    providerId: otherProvider.id,
    alias: 'Claude Work',
    credential: {kind: 'none'},
    status: 'valid',
    validatedAt: null,
  });
  const claudeModel = {...model, id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5'};
  const selectedCalls: {accountId: string; modelId: string}[] = [];
  const fixture = dialogFixture({
    listProviders: () => [provider, otherProvider],
    listAccounts: () => [account, otherAccount],
    getAccount: id => (id === otherAccount.id ? otherAccount : account),
    cachedModels: acc => (acc.id === otherAccount.id ? [claudeModel] : [model]),
    listIntegrations: () => [
      {provider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
      {provider: otherProvider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
    ],
    startSession: () => ({
      id: '33333333-3333-4333-8333-333333333333',
      selection,
      messages: [{role: 'user', content: 'Previous prompt'}],
    }),
    selectModel: (acc, m) => {
      selectedCalls.push({accountId: acc.id, modelId: m.id});
      return {accountId: acc.id, modelId: m.id};
    },
  });
  fixture.settings.providers = [provider, otherProvider];
  fixture.settings.accounts = [account, otherAccount];
  fixture.client.createSession();
  expect(fixture.client.activeSession()?.messages).toHaveLength(1);

  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, 'claude-sonnet');
  await key(view, enter);
  // Confirmation dialog must appear before switching accounts with active messages
  expect(view.lastFrame()).toContain('Start fresh conversation');
  expect(view.lastFrame()).toContain('Continue current conversation');
  expect(selectedCalls).toEqual([]);
  await key(view, '\x1b[H'); // Select "Start fresh conversation"
  await key(view, enter);
  await settle(20);
  expect(fixture.client.activeSession()).toBeNull(); // Fresh context started
  expect(selectedCalls).toEqual([{accountId: otherAccount.id, modelId: claudeModel.id}]);
});

test.each([false, true])(
  'model login selects only after any required confirmation (has history=%s)',
  async hasHistory => {
    const deepseek = providerSchema.parse({
      id: 'deepseek',
      name: 'DeepSeek',
      baseURL: 'https://api.deepseek.com',
      protocol: 'chat',
      auth: 'api-key',
      catalog: 'openai',
      metadataVersion: 1,
    });
    const dsModel = {...model, id: 'deepseek-chat', name: 'DeepSeek Chat'};
    const accountsList = [account];
    const providersList = [provider];
    const selectedCalls: {accountId: string; modelId: string}[] = [];
    const newAccountId = '44444444-4444-4444-8444-444444444444';

    const fixture = dialogFixture({
      listProviders: () => providersList,
      listProviderPresets: () => [provider, deepseek],
      addProvider: p => {
        providersList.push(p);
        return p;
      },
      listAccounts: () => accountsList,
      getAccount: id => accountsList.find(a => a.id === id) ?? account,
      cachedModels: acc => (acc.id === newAccountId ? [dsModel] : [model]),
      listIntegrations: () => [
        {provider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
        {provider: deepseek, notice: '', methods: [{id: 'api-key', name: 'API key', description: 'OS keyring'}]},
      ],
      addAccount: async (providerId, alias, credential) => {
        const created = accountSchema.parse({
          id: newAccountId,
          providerId,
          alias,
          credential,
          status: 'valid',
          validatedAt: null,
        });
        accountsList.push(created);
        fixture.settings.accounts = [...accountsList];
        return created;
      },
      validateAccount: async () => ({models: 1, validation: 'model-discovery'}),
      useAccount: id => accountsList.find(a => a.id === id) ?? account,
      startSession: () => ({
        id: '33333333-3333-4333-8333-333333333333',
        selection,
        messages: [{role: 'user', content: 'Previous prompt'}],
      }),
      selectModel: (acc, m) => {
        selectedCalls.push({accountId: acc.id, modelId: m.id});
        return {accountId: acc.id, modelId: m.id};
      },
    });

    if (hasHistory) fixture.client.createSession();
    const view = await routed(() => <ModelsDialog visibleRows={16} />, fixture);
    await settle();
    await key(view, 'deepseek-chat');
    await key(view, enter);
    // Opens /login directly on DeepSeek auth methods
    expect(view.lastFrame()).toContain('Connect · DeepSeek');
    await key(view, enter); // API key
    await view.mockInput.pasteBracketedText('sk-deepseek-secret-4321');
    await view.flush();
    expect(view.lastFrame()).toContain('4321');
    expect(view.frames.join('')).not.toContain('sk-deepseek-secret-4321');
    await key(view, enter); // Connect -> automatically selects deepseek-chat
    await settle(30);
    if (hasHistory) {
      expect(view.lastFrame()).toContain('Start fresh conversation');
      expect(fixture.client.activeSession()?.selection).toEqual(selection);
      expect(selectedCalls).toEqual([]);
      await key(view, '\x1b[H');
      await key(view, enter);
      expect(fixture.client.activeSession()).toBeNull();
    }
    expect(selectedCalls).toEqual([{accountId: newAccountId, modelId: 'deepseek-chat'}]);
  },
);

test('models select advertised effort through public SDK via Ctrl+E effort sub-picker', async () => {
  const fixture = dialogFixture({
    selectModel: () => selection,
  });
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, '\x05'); // Ctrl+E opens Effort sub-picker for highlighted model
  expect(view.lastFrame()).toContain('Auto · provider default');
  await key(view, down); // low
  await key(view, down); // high
  await key(view, enter);
  expect(fixture.client.status().reasoningEffort).toBe('high');
});

test('model discovery aborts on close', async () => {
  let signal: AbortSignal | undefined;
  let finish: () => void = () => {};
  const fixture = dialogFixture({
    discoverModels: async (_a, s) => {
      signal = s;
      await new Promise<void>(r => {
        finish = r;
      });
      throw new FutrynError('CANCELLED');
    },
  });
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, '\u0012');
  expect(view.lastFrame()).toContain('Discovering');
  await key(view, esc);
  expect(signal?.aborted).toBe(true);
  finish();
  await settle();
  expect(view.lastFrame()).not.toContain('Select model');
});

test('effort picker blocks changes while streaming', async () => {
  const fixture = dialogFixture();
  const view = await render(() => <EffortDialog isStreaming />, fixture);
  await settle();
  await key(view, down);
  await key(view, down);
  await key(view, enter);
  expect(fixture.client.status().reasoningEffort).not.toBe('high');
  expect(view.lastFrame()).toContain('Cancel the active');
});

test('model picker Ctrl+S and effort slider s apply only to this session without saving settings', async () => {
  const fixture = dialogFixture({
    selectModel: () => {
      throw new Error('persistent selection forbidden');
    },
  });
  const before = JSON.stringify(fixture.settings);
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, '\u001b[C'); // default -> low
  await key(view, '\u001b[C'); // low -> high
  await key(view, '\x13');
  expect(fixture.client.status().reasoningEffort).toBe('high');
  expect(JSON.stringify(fixture.settings)).toBe(before);
  expect(view.lastFrame()).not.toContain('Not implemented');
  await view.unmount();
  const effort = await routed(() => <EffortDialog />, fixture);
  await settle();
  await key(effort, '\u001b[D');
  await key(effort, 's');
  expect(fixture.client.status().reasoningEffort).toBe('low');
  expect(JSON.stringify(fixture.settings)).toBe(before);
});

test('effort Auto without levels explains configuration and resets with Enter or s', async () => {
  for (const input of [enter, 's']) {
    const fixture = dialogFixture({
      cachedModels: () => [{...model, reasoningEfforts: undefined}],
    });
    const keyName = account.id + ':' + model.id;
    fixture.settings.reasoningPreferences = {[keyName]: 'high'};
    const before = JSON.stringify(fixture.settings);
    const view = await routed(() => <EffortDialog />, fixture);
    await settle();
    const frame = view.lastFrame()!;
    expect(frame).toContain('No effort levels known for');
    expect(frame).toContain('sample-model');
    expect(frame).toContain('~/.cosmew/config.toml');
    expect(frame).not.toContain('←/→ to adjust');
    await key(view, input);
    expect(view.lastFrame()).not.toContain('Reasoning effort');
    expect(view.lastFrame()).not.toContain('Action failed');
    if (input === 's') expect(JSON.stringify(fixture.settings)).toBe(before);
    else expect(fixture.settings.reasoningPreferences?.[keyName]).toBeUndefined();
    await view.unmount();
  }
});

test.each([
  {
    protocol: 'anthropic' as const,
    reasoningOptions: {efforts: ['low', 'xhigh'] as ('low' | 'xhigh')[]},
  },
  {
    protocol: 'gemini' as const,
    reasoningOptions: {budgetMin: 128},
  },
])('effort and model panels show SDK levels for $protocol', async ({protocol, reasoningOptions}) => {
  const reasoningEfforts = ['low', 'xhigh'];
  const fixture = dialogFixture({
    listProviders: () => [{...provider, protocol}],
    cachedModels: () => [{...model, reasoningEfforts, reasoningOptions}],
  });
  fixture.settings.providers = [{...provider, protocol}];
  const budgetHint = 'Budget-based thinking: level sets the token budget';
  const assertLevels = (frame: string) => {
    expect(frame).toContain('low');
    expect(frame).toContain('xhigh');
    expect(frame).not.toMatch(/no wire mapping|No effort levels known|medium/);
    if ('budgetMin' in reasoningOptions) expect(frame).toContain(budgetHint);
    else expect(frame).not.toContain(budgetHint);
  };
  const view = await routed(() => <EffortDialog />, fixture);
  assertLevels(await waitForFrame(view, frame => frame.includes('Auto · provider default')));
  await view.unmount();
  const models = await routed(() => <ModelsDialog />, fixture);
  assertLevels(await waitForFrame(models, frame => frame.includes(model.id)));
  await key(models, '\x05'); // Ctrl+E opens Effort sub-picker
  assertLevels(await waitForFrame(models, frame => frame.includes('Auto · provider default')));
  await models.unmount();
});

test('model panel explains unknown levels and its Auto option closes without error', async () => {
  const fixture = dialogFixture({
    cachedModels: () => [{...model, reasoningEfforts: undefined}],
    selectModel: () => selection,
  });
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  expect(view.lastFrame()).toContain('No effort levels known');
  await key(view, '\x05'); // Ctrl+E
  expect(view.lastFrame()).toContain('~/.cosmew/config.toml');
  await key(view, enter);
  expect(view.lastFrame()).not.toContain('Effort ·');
  expect(view.lastFrame()).not.toContain('Action failed');
});

test('grok-4.7 discovered levels appear in effort and model panels and save xhigh', async () => {
  const grok = {
    ...model,
    id: 'grok-4.7',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  };
  const fixture = dialogFixture({
    cachedModels: () => [grok],
    resolveSelection: () => ({...selection, modelId: grok.id}),
  });
  const view = await routed(() => <EffortDialog />, fixture);
  await settle();
  for (const level of ['Auto', 'low', 'medium', 'high', 'xhigh']) expect(view.lastFrame()).toContain(level);
  for (let i = 0; i < 4; i++) await key(view, '\u001b[C');
  await key(view, enter);
  expect(fixture.client.status().reasoningEffort).toBe('xhigh');
  await view.unmount();
  const panel = await routed(() => <ModelsDialog />, fixture);
  await settle();
  expect(panel.lastFrame()).toContain('low · medium · high · xhigh');
});

test('model panel hides non-coding metadata and Alt+A reveals it without filtering the list', async () => {
  const image = {
    ...model,
    id: 'excluded-image',
    capabilities: {...model.capabilities, text: 'unsupported' as const},
  };
  const fixture = dialogFixture({
    cachedModels: () => [model, image],
  });
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  expect(view.lastFrame()).toContain('1 non-coding models · Alt+A show all');
  expect(view.lastFrame()).not.toContain('excluded-image');
  await key(view, '\x1ba');
  expect(view.lastFrame()).toContain('excluded-image');
  await key(view, '\x1ba');
  expect(view.lastFrame()).not.toContain('excluded-image');
});

test('SDK discovery defaults to coding models and all restores the complete catalog', async () => {
  const image = {
    ...model,
    id: 'image',
    capabilities: {...model.capabilities, tools: 'unsupported' as const},
  };
  const manual = {...image, id: 'manual', source: 'manual' as const};
  const selected = {...image, id: model.id};
  const fixture = dialogFixture({
    discoverModels: async () => ({models: [selected, image, manual], stale: false}),
  });
  expect((await fixture.client.discoverModels()).models.map(m => m.id)).toEqual([model.id, 'manual']);
  expect((await fixture.client.discoverModels({all: true})).models).toHaveLength(3);
});

test('model effort subpanel Ctrl+S applies the highlighted effort only for this session', async () => {
  const fixture = dialogFixture({
    selectModel: () => selection,
  });
  const before = structuredClone(fixture.settings);
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, '\x05'); // Ctrl+E opens Effort sub-picker
  await key(view, down);
  await key(view, '\x13');
  expect(fixture.client.status().reasoningEffort).toBe('low');
  expect(fixture.settings).toEqual(before);
});

for (const Panel of [EffortDialog, ModelsDialog]) {
  for (const fails of [false, true]) {
    test(`${Panel.name} refreshes missing effort levels silently (failure=${fails})`, async () => {
      let finish!: () => void;
      let current: typeof model = {...model, reasoningEfforts: undefined};
      let calls = 0;
      const fixture = dialogFixture({
        cachedModels: () => [current],
        refreshModelMetadata: () => {
          calls++;
          return new Promise<void>((resolve, reject) => {
            finish = () => {
              if (fails) reject(new Error('private transport error'));
              else {
                current = {...model};
                resolve();
              }
            };
          });
        },
      });
      const view = await routed(() => <Panel />, fixture);
      await waitForFrame(view, frame => frame.includes('Loading effort levels…'));
      finish();
      await settle();
      await view.flush();
      expect(view.lastFrame()).not.toContain('Loading effort levels…');
      expect(view.lastFrame()).not.toContain('private transport error');
      expect(view.lastFrame()).toContain(fails ? 'No effort levels known' : 'high');
      expect(calls).toBe(1);
      await view.unmount();
    });
  }
}

test('stepEffort cycles through default and all advertised levels in both directions without leaking active effort to other models', async () => {
  const {stepEffort} = await import('../../../core/features/models/logic');
  const levels = ['low', 'medium', 'high'];
  expect(stepEffort(levels, 'default', 1)).toBe('low');
  expect(stepEffort(levels, 'low', 1)).toBe('medium');
  expect(stepEffort(levels, 'medium', 1)).toBe('high');
  expect(stepEffort(levels, 'high', 1)).toBe('default');
  expect(stepEffort(levels, 'default', -1)).toBe('high');
  expect(stepEffort(levels, 'high', -1)).toBe('medium');
  expect(stepEffort(levels, 'medium', -1)).toBe('low');
  expect(stepEffort(levels, 'low', -1)).toBe('default');

  const secondModel = {...model, id: 'second-model', name: 'Second Model', reasoningEfforts: ['low', 'medium', 'high']};
  const fixture = dialogFixture({
    cachedModels: () => [model, secondModel],
    resolveSelection: () => selection,
  });
  await fixture.client.setReasoningEffort('high');
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  expect(view.lastFrame()).toContain('←/→ effort: high');

  // Moving highlight to another model must NOT leak the active model's 'high' effort
  await key(view, down);
  expect(view.lastFrame()).toContain('❯   second-model');
  expect(view.lastFrame()).toContain('←/→ effort: default');

  // Right arrow steps default -> low -> medium -> high -> default cleanly
  await key(view, '\u001b[C');
  expect(view.lastFrame()).toContain('←/→ effort: low');
  await key(view, '\u001b[C');
  expect(view.lastFrame()).toContain('←/→ effort: medium');
  await key(view, '\u001b[C');
  expect(view.lastFrame()).toContain('←/→ effort: high');
  await key(view, '\u001b[C');
  expect(view.lastFrame()).toContain('←/→ effort: default');
  await key(view, '\u001b[D');
  expect(view.lastFrame()).toContain('←/→ effort: high');
});

test('+ Connect custom or other provider pushes ConnectDialog and Esc returns to the same search filter in /model', async () => {
  const fixture = dialogFixture();
  const view = await routed(() => <ModelsDialog visibleRows={12} />, fixture);
  await settle();
  await key(view, 'custom');
  expect(view.lastFrame()).toContain('❯   + Connect custom or other provider…');
  await key(view, enter);
  expect(view.lastFrame()).toContain('Connect a provider');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Select model');
  expect(view.lastFrame()).toContain('custom▏');
  expect(view.lastFrame()).toContain('❯   + Connect custom or other provider…');
});
