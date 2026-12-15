/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {accountSchema, FutrynError, providerSchema} from '@cosmew/contracts';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {render, routed, key} from '../../testing/feature-harnesses/models-testing';
import {settle, waitForFrame} from '../../testing/wait';
import {dialogFixture, provider, account, model, selection} from '../../testing/dialog-fixture';
import {ModelsDialog} from './main';
import {EffortDialog} from './views/effort-dialog';

const down = '\x1b[B';
const enter = '\r';
const esc = '\x1b';
const tab = '\t';
const shiftTab = '\x1b[Z';

async function clickText(view: Awaited<ReturnType<typeof render>>, needle: string) {
  const lines = view.lastFrame().split('\n');
  const y = lines.findIndex(line => line.includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = Bun.stringWidth(lines[y]!.slice(0, lines[y]!.indexOf(needle))) + 1;
  await view.mockMouse.click(x, y);
  await view.flush();
}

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
  const {stepEffort} = await import('./logic');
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

test('Models Studio StudioTabs (click, Tab/Shift+Tab, + Add Model), StudioOverview, StudioEmptyState, and digit search work cleanly', async () => {
  const claudeProvider = providerSchema.parse({
    id: 'anthropic',
    name: 'Claude',
    baseURL: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    auth: 'api-key',
    catalog: 'anthropic',
    metadataVersion: 1,
  });
  const claudeAccount = accountSchema.parse({
    id: '22222222-2222-4222-8222-222222222222',
    providerId: claudeProvider.id,
    alias: 'Claude Work',
    credential: {kind: 'none'},
    status: 'valid',
    validatedAt: null,
  });
  const gpt5 = {...model, id: 'gpt-5', name: 'GPT-5', reasoningEfforts: ['low', 'high']};
  const claude45 = {...model, id: 'claude-4.5', name: 'Claude 4.5', reasoningEfforts: ['low', 'high']};
  const fixture = dialogFixture({
    listProviders: () => [provider, claudeProvider],
    listAccounts: () => [account, claudeAccount],
    getAccount: id => (id === claudeAccount.id ? claudeAccount : account),
    cachedModels: acc => (acc.id === claudeAccount.id ? [claude45] : [gpt5]),
    listIntegrations: () => [
      {provider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
      {provider: claudeProvider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
    ],
    resolveSelection: () => ({...selection, modelId: gpt5.id}),
  });
  fixture.settings.providers = [provider, claudeProvider];
  fixture.settings.accounts = [account, claudeAccount];
  fixture.settings.recentModels = [];

  const view = await routed(() => <ModelsDialog visibleRows={12} />, fixture, {width: 110, rows: 30});
  await settle();
  const initial = view.lastFrame()!;
  expect(initial).toContain('All Models (2)');
  expect(initial).toContain('Recent (0)');
  expect(initial).toContain('+ Add Model');
  expect(initial).toContain('Tab/Shift+Tab switch · Click any tab');
  expect(initial).toContain('Active: gpt-5');
  expect(initial).toContain('Effort: default');
  expect(initial).toContain('2 accounts');

  // Digits must type into search without being hijacked by StudioTabs
  await key(view, '4.5');
  expect(view.lastFrame()).toContain('4.5▏');
  expect(view.lastFrame()).toContain('claude-4.5');
  await key(view, esc); // clear search

  // Tab switches to empty Recent tab with StudioEmptyState and recovery path
  await key(view, tab);
  expect(view.lastFrame()).toContain('No recently used models yet');
  expect(view.lastFrame()).toContain('Switch to All Models');

  // Shift+Tab switches back to All Models
  await key(view, shiftTab);
  expect(view.lastFrame()).toContain('[All Models (2)]');
  expect(view.lastFrame()).toContain('❯ ✔ gpt-5');

  // Click Recent tab -> click Switch to All Models button returns to All Models
  await clickText(view, 'Recent (0)');
  expect(view.lastFrame()).toContain('[Recent (0)]');
  expect(view.lastFrame()).toContain('No recently used models yet');
  await clickText(view, '❯ Switch to All Models');
  expect(view.lastFrame()).toContain('[All Models (2)]');
  expect(view.lastFrame()).toContain('❯ ✔ gpt-5');

  // Click + Add Model opens manual entry and Esc returns without getting stuck on + Add Model
  await clickText(view, '+ Add Model');
  expect(view.lastFrame()).toContain('Manual model ID');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Select model');
  expect(view.lastFrame()).toContain('[All Models (2)]');
  await view.unmount();

  // With a recent model populated, Recent tab lists only Recent items and keeps ←/→ effort working
  fixture.settings.recentModels = [{accountId: claudeAccount.id, modelId: claude45.id}];
  const withRecent = await routed(() => <ModelsDialog visibleRows={12} />, fixture, {width: 110, rows: 30});
  await settle();
  expect(withRecent.lastFrame()).toContain('Recent (1)');
  await clickText(withRecent, 'Recent (1)');
  expect(withRecent.lastFrame()).toContain('claude-4.5');
  expect(withRecent.lastFrame()).not.toContain('gpt-5\n');
  await key(withRecent, '\u001b[C'); // right arrow adjusts effort on highlighted recent model
  expect(withRecent.lastFrame()).toContain('←/→ effort: low');
  await withRecent.unmount();
});

test('Models Studio renders StudioProblemCard for disconnected and chat-only models and full-width single-line ClickableFooterBar at 120x40', async () => {
  const disconnectedProvider = providerSchema.parse({
    id: 'deepseek',
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com',
    protocol: 'chat',
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
  });
  const chatOnlyModel = {
    ...model,
    id: 'chat-only-model',
    name: 'Chat Only',
    capabilities: {...model.capabilities, tools: 'unsupported' as const},
  };
  const fixture = dialogFixture({
    listProviders: () => [provider],
    listAccounts: () => [account],
    cachedModels: () => [chatOnlyModel],
    resolveSelection: () => ({...selection, modelId: chatOnlyModel.id}),
    listIntegrations: () => [
      {provider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
      {provider: disconnectedProvider, notice: '', methods: [{id: 'api-key', name: 'API key', description: ''}]},
    ],
  });

  const view = await routed(() => <ModelsDialog visibleRows={12} />, fixture, {width: 120, rows: 40});
  await settle();
  const frame = view.lastFrame()!;

  // Chat-only model displays warning StudioProblemCard in Inspector
  expect(frame).toContain('⚠ Tools disabled (Chat only)');
  expect(frame).toContain('does not support tool calling');

  // Full-width single-line ClickableFooterBar does not break "Alt+→ actions" across lines
  const footerLine = frame.split('\n').find(line => line.includes('Enter select') && line.includes('Esc close'));
  expect(footerLine).toBeDefined();
  expect(footerLine).toContain('←/→ effort');
  expect(footerLine).toContain('Ctrl+E effort');
  expect(footerLine).toContain('Ctrl+R refresh');
  expect(footerLine).toContain('Ctrl+A add');
  expect(footerLine).toContain('Alt+→ actions');
  expect(frame).not.toMatch(/Alt\+→\s*\n\s*actions/);

  // Click Alt+→ actions in footer -> switches to Inspector actions; click Alt+←/Esc back returns to list
  await clickText(view, 'Alt+→ actions');
  expect(view.lastFrame()).toContain('↑/↓ action');
  expect(view.lastFrame()).toContain('Alt+←/Esc back');
  await clickText(view, 'Alt+←/Esc back');
  expect(view.lastFrame()).toContain('Alt+→ actions');

  // Highlight disconnected provider model -> Inspector shows StudioProblemCard with clickable quick fix
  await key(view, down); // deepseek-chat
  const discFrame = view.lastFrame()!;
  expect(discFrame).toContain('⚠ Provider not connected');
  expect(discFrame).toContain('Quick fix: press Enter (Sign in)');
  await clickText(view, 'Quick fix: press Enter (Sign in)');
  expect(view.lastFrame()).toContain('Connect · DeepSeek');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Select model');

  // Click Esc close in ClickableFooterBar closes the dialog
  await clickText(view, 'Esc close');
  expect(view.lastFrame()).not.toContain('Select model');
});

test('Models Studio renders compact StudioTabs, StudioOverview, and single-line footer cleanly at 40x15', async () => {
  const fixture = dialogFixture();
  const view = await routed(() => <ModelsDialog />, fixture, {width: 40, rows: 15});
  await settle();
  const frame = view.lastFrame()!;
  expect(frame).toContain('Select model');
  expect(frame).toContain('[All(1)]');
  expect(frame).toContain('Recent(0)');
  expect(frame).toContain('+ Add');
  expect(frame).toContain('Active: sample-model');
  expect(frame).toContain('sample-model');
  const footerLine = frame.split('\n').find(line => line.includes('Enter select') && line.includes('Esc'));
  expect(footerLine).toBeDefined();
  expect(footerLine).toContain('←/→ effort');
  expect(frame).not.toContain('Tab/Shift+Tab switch');
});

test('Models Studio fills full-screen 120x40 viewport with expanded list, footerDivider, Rich Inspector StudioMetaGrid, and clickable ✕ Esc', async () => {
  const richModels = Array.from({length: 24}, (_, index) => ({
    ...model,
    id: `model-${String(index).padStart(2, '0')}`,
    name: `Model ${index}`,
    contextLimit: index === 1 ? 128_000 : 200_000,
    outputLimit: 16_384,
    capabilities: {
      text: 'supported' as const,
      tools: 'supported' as const,
      streaming: 'supported' as const,
      vision: 'supported' as const,
      reasoning: 'supported' as const,
    },
    reasoningEfforts: ['low', 'medium', 'high'],
    pricing:
      index === 1
        ? {inputPerMillion: 0, outputPerMillion: 0, currency: 'USD' as const}
        : {inputPerMillion: 3, outputPerMillion: 15, currency: 'USD' as const},
  }));
  const fixture = dialogFixture({
    cachedModels: () => richModels,
    resolveSelection: () => ({...selection, modelId: 'model-00'}),
  });

  const view = await routed(
    () => (
      <LiveDialog rows={40} fullScreen>
        <ModelsDialog width={120} />
      </LiveDialog>
    ),
    fixture,
    {width: 120, rows: 40},
  );
  await settle();
  const frame = view.lastFrame()!;
  const lines = frame.split('\n');
  expect(lines).toHaveLength(40);
  expect(lines[1]).toContain('Select model');
  expect(lines[1]).toContain('✕ Esc');
  expect(lines[38]).toContain('─'.repeat(116));
  expect(lines[39]).toContain('Enter select');
  expect(lines[39]).toContain('Esc close');
  // Inspector border stretches down to the rows immediately above footerDivider.
  expect(lines[36]).toContain('│');
  expect(lines[37]).toMatch(/[│└]/);

  // Expanded fullScreen visibleRows renders well beyond 16 models at once.
  expect(frame).toContain('model-00');
  expect(frame).toContain('model-18');

  // Rich Inspector renders StudioSection + aligned StudioMetaGrid from real ModelInfo & Provider fields.
  expect(frame).toContain('Model details');
  expect(frame).toMatch(/Status\s+✔ Active model/);
  expect(frame).toMatch(/Provider\s+Sample API \(Personal\)/);
  expect(frame).toMatch(/Capabilities\s+200k ctx · 16k out · tools\/vision\/reasoning/);
  expect(frame).toMatch(/Context\s+200k tokens/);
  expect(frame).toMatch(/Max output\s+16k tokens/);
  expect(frame).toMatch(/Protocol\s+chat/);
  expect(frame).toMatch(/Pricing\s+\$3\/\$15 per 1M/);

  const statusLine = lines.find(line => line.includes('✔ Active model'))!;
  const contextLine = lines.find(line => line.includes('200k tokens'))!;
  const pricingLine = lines.find(line => line.includes('$3/$15 per 1M'))!;
  expect(Bun.stringWidth(statusLine.slice(0, statusLine.indexOf('✔ Active model')))).toBe(
    Bun.stringWidth(contextLine.slice(0, contextLine.indexOf('200k tokens'))),
  );
  expect(Bun.stringWidth(statusLine.slice(0, statusLine.indexOf('✔ Active model')))).toBe(
    Bun.stringWidth(pricingLine.slice(0, pricingLine.indexOf('$3/$15 per 1M'))),
  );

  // Reasoning effort section allows clicking effort options directly in the Inspector.
  expect(frame).toContain('Reasoning effort (←/→ or click)');
  expect(frame).toContain('[default]');
  await clickText(view, ' high ');
  expect(view.lastFrame()).toContain('←/→ effort: high');
  expect(view.lastFrame()).toContain('[high]');

  // Moving to free model displays Free pricing and Connected status.
  await key(view, down);
  const secondFrame = view.lastFrame()!;
  expect(secondFrame).toMatch(/Status\s+Connected/);
  expect(secondFrame).toMatch(/Pricing\s+Free/);

  // Clicking top-right ✕ Esc closes the full-screen dialog.
  await clickText(view, '✕ Esc');
  expect(view.lastFrame()).not.toContain('Select model');
});

test('Models Studio stays safe and hides full-screen ✕ Esc and footerDivider at 40x15', async () => {
  const manyModels = Array.from({length: 10}, (_, index) => ({
    ...model,
    id: `model-${String(index).padStart(2, '0')}`,
    name: `Model ${index}`,
  }));
  const fixture = dialogFixture({
    cachedModels: () => manyModels,
    resolveSelection: () => ({...selection, modelId: 'model-00'}),
  });

  const view = await routed(
    () => (
      <LiveDialog rows={15} fullScreen>
        <ModelsDialog width={40} />
      </LiveDialog>
    ),
    fixture,
    {width: 40, rows: 15},
  );
  await settle();
  const frame = view.lastFrame()!;
  const lines = frame.split('\n');
  expect(lines.length).toBeLessThanOrEqual(15);
  expect(frame).not.toContain('✕ Esc');
  expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
  expect(lines[14]).toContain('Enter select');
  expect(lines[14]).toContain('Esc');
  expect(frame).toContain('[All(10)]');
  expect(frame).toContain('model-00');
});
