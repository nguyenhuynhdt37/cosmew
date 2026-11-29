/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {FutrynError} from '@cosmew/contracts';
import {render, routed, key} from '../models/testing';
import {settle} from '../../../solid/testing';
import {dialogFixture, provider, account, model, selection} from '../../../core/features/picker/test-fixture';
import {ConnectDialog} from '.';
const down = '\x1b[B',
  enter = '\r',
  esc = '\x1b';
test('connect masks API keys, clears failed credential and keeps raw error secret', async () => {
  const fixture = dialogFixture({
    addAccount: async () => {
      throw new Error('secret-server-response');
    },
  });
  const view = await render(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, enter);
  await key(view, enter);
  await key(view, 'private-api-key');
  expect(view.lastFrame()).not.toContain('private-api-key');
  await key(view, enter);
  expect(view.lastFrame()).not.toContain('secret-server-response');
  expect(view.lastFrame()).not.toContain('private-api-key');
  expect(view.lastFrame()).toContain('INVALID_INPUT');
});
test('OAuth close aborts waiting provider authentication and cancels challenge', async () => {
  let signal: AbortSignal | undefined;
  const cancelled: string[] = [];
  let reject: ((error: unknown) => void) | undefined;
  const oauth = {
    ...provider,
    id: 'chatgpt',
    auth: 'oauth' as const,
  };
  const fixture = dialogFixture({
    listProviders: () => [oauth],
    listIntegrations: () => [
      {
        provider: oauth,
        notice: '',
        methods: [
          {
            id: 'oauth-browser',
            name: 'ChatGPT OAuth',
            description: 'Browser',
          },
        ],
      },
    ],
    beginProviderAuth: async () => ({
      id: 'challenge',
      authorizationURL: 'https://auth.example.test',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      autoComplete: true,
    }),
    completeOAuthSignIn: async (_p, _id, s) => {
      signal = s;
      return new Promise((_r, fail) => {
        reject = fail;
      });
    },
    cancelProviderAuth: id => {
      cancelled.push(id);
    },
  });
  const view = await routed(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, enter);
  await key(view, enter);
  expect(view.lastFrame()).toContain('auth.example.test');
  await key(view, esc);
  expect(signal?.aborted).toBe(true);
  expect(cancelled).toContain('challenge');
  reject?.(new FutrynError('CANCELLED'));
  await settle();
  expect(view.lastFrame()).not.toContain('Connecting');
});
test('connect account management preserves rename, reconnect, logout and remove choices', async () => {
  let alias = '';
  const fixture = dialogFixture({
    renameAccount: (_id, value) => {
      alias = value;
      return {
        ...account,
        alias: value,
      };
    },
  });
  const view = await render(() => <ConnectDialog initialStep="accounts" />, fixture);
  await settle();
  await key(view, enter);
  expect(view.lastFrame()).toContain('Reconnect');
  expect(view.lastFrame()).toContain('Remove account');
  await key(view, 'Rename');
  await key(view, enter);
  await key(view, 'Work');
  await key(view, enter);
  expect(alias).toBe('Work');
});
test('API key connection uses SDK validation and opens models after success', async () => {
  let received = '';
  let validated = false;
  const fixture = dialogFixture({
    addAccount: async (_provider, _alias, _credential, secret) => {
      received = secret ?? '';
      return account;
    },
    validateAccount: async () => {
      validated = true;
      return {
        models: 1,
        validation: 'fixture-api',
      };
    },
    useAccount: () => account,
    selectModel: () => selection,
  });
  const view = await routed(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, enter);
  await key(view, enter);
  await key(view, 'hidden-key');
  await key(view, enter);
  expect(received).toBe('hidden-key');
  expect(validated).toBe(true);
  expect(view.lastFrame()).toContain('Model / Reasoning effort');
  expect(view.frames.join('')).not.toContain('hidden-key');
});
test('OAuth begin failure returns to method selection with safe diagnostics', async () => {
  const fixture = dialogFixture({
    listIntegrations: () => [
      {
        provider,
        notice: '',
        methods: [
          {
            id: 'oauth-browser',
            name: 'OAuth',
            description: '',
          },
        ],
      },
    ],
    beginProviderAuth: async () => {
      throw new FutrynError('TRANSPORT');
    },
  });
  const view = await render(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, enter);
  await key(view, enter);
  expect(view.lastFrame()).toContain('TRANSPORT');
  expect(view.lastFrame()).toContain('method');
});
test('custom provider wizard saves user config with environment-backed headers', async () => {
  const saved: (typeof provider)[] = [];
  const fixture = dialogFixture({
    addProvider: value => {
      saved.push(value);
      return value;
    },
  });
  const view = await render(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, 'Custom provider');
  await key(view, enter);
  // Tab switches from quick setup to the advanced custom provider wizard.
  await key(view, '\t');
  await key(view, 'gateway');
  await key(view, enter);
  await key(view, 'https://gateway.example.test/v1');
  await key(view, enter);
  await key(view, 'responses');
  await key(view, enter);
  await key(view, enter);
  await key(view, 'Manual');
  await key(view, enter);
  await key(view, 'gateway-model');
  await key(view, enter);
  await key(view, 'Authorization=$GATEWAY_TOKEN');
  await key(view, enter);
  expect(saved[0]).toMatchObject({
    id: 'gateway',
    source: 'config',
    protocol: 'responses',
    auth: 'api-key',
    catalog: 'manual',
    models: ['gateway-model'],
    envHttpHeaders: {
      Authorization: 'GATEWAY_TOKEN',
    },
  });
  expect(view.frames.join('')).not.toContain('Authorization=$GATEWAY_TOKEN');
});
test('custom provider quick setup masks keys and chooses a model with limits before connecting', async () => {
  const calls: {
    raw?: string;
    baseURL?: string;
    apiKey?: string;
    modelId?: string;
  }[] = [];
  const richModel = {
    ...model,
    id: 'ag/gemini-3-flash',
    name: 'Gemini 3 Flash',
    contextLimit: 1_048_576,
    outputLimit: 65_536,
  };
  const fixture = dialogFixture({
    quickConnectProvider: async (input, signal) => {
      calls.push(input);
      const selectedId = input.raw?.split('|')[2]?.trim() || (await input.chooseModel?.([richModel, model], signal));
      expect(selectedId).toBe(richModel.id);
      return {
        provider: {
          ...provider,
          id: 'gateway.example.test',
          name: 'gateway.example.test',
        },
        account,
        model: richModel,
        modelsCount: 24,
        protocol: 'chat',
        catalog: 'openai',
        reusedProvider: false,
        summary: 'Connected gateway.example.test · chat · 24 models · ag/gemini-3-flash (1M ctx · 64k out)',
      };
    },
  });
  // 1) One-line paste with explicit model: masks secret and closes directly into chat.
  const oneLine = await routed(() => <ConnectDialog />, fixture);
  await settle();
  await key(oneLine, 'Custom provider');
  await key(oneLine, enter);
  await key(oneLine, 'https://gateway.example.test/v1 | sk-fixture-secret-only | ag/gemini-3-flash');
  expect(oneLine.frames.join('')).not.toContain('sk-fixture-secret-only');
  await key(oneLine, enter);
  expect(calls[0]?.raw).toBe('https://gateway.example.test/v1 | sk-fixture-secret-only | ag/gemini-3-flash');
  expect(oneLine.frames.join('')).not.toContain('sk-fixture-secret-only');
  await oneLine.unmount();

  // 2) URL and key lead directly to the discovered model picker.
  const stepped = await routed(() => <ConnectDialog />, fixture);
  await settle();
  await key(stepped, 'Custom provider');
  await key(stepped, enter);
  await key(stepped, 'https://gateway.example.test/v1');
  await key(stepped, enter);
  await key(stepped, 'sk-fixture-secret-only');
  expect(stepped.frames.join('')).not.toContain('sk-fixture-secret-only');
  await key(stepped, enter);
  expect(calls[1]).toMatchObject({
    baseURL: 'https://gateway.example.test/v1',
    apiKey: 'sk-fixture-secret-only',
  });
  expect(stepped.lastFrame()).toContain('Choose a model');
  expect(stepped.lastFrame()).toContain('1M ctx · 64k out');
  await key(stepped, enter);
  expect(stepped.lastFrame()).not.toContain('Choose a model');
  expect(stepped.frames.join('')).not.toContain('sk-fixture-secret-only');
});
test('closing while OAuth challenge is being created cancels a late challenge', async () => {
  let finish: ((challenge: {id: string; authorizationURL: string; expiresAt: string}) => void) | undefined;
  let signal: AbortSignal | undefined;
  const cancelled: string[] = [];
  const fixture = dialogFixture({
    listIntegrations: () => [
      {
        provider,
        notice: '',
        methods: [
          {
            id: 'oauth-browser',
            name: 'OAuth',
            description: '',
          },
        ],
      },
    ],
    beginProviderAuth: async (_p, _m, s) => {
      signal = s;
      return new Promise(resolve => {
        finish = resolve;
      });
    },
    cancelProviderAuth: id => {
      cancelled.push(id);
    },
  });
  const view = await routed(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, enter);
  await key(view, enter);
  await key(view, esc);
  expect(signal?.aborted).toBe(true);
  finish?.({
    id: 'late',
    authorizationURL: 'https://auth.example.test',
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  await settle();
  expect(cancelled).toEqual(['late']);
  expect(view.lastFrame()).not.toContain('OAuth');
});
test('logout and removal keep separate SDK semantics and require explicit confirmation', async () => {
  const removed: boolean[] = [];
  const fixture = dialogFixture({
    logoutAccount: async (_id, remove) => {
      removed.push(Boolean(remove));
    },
  });
  const view = await render(() => <ConnectDialog initialStep="accounts" />, fixture);
  await settle();
  await key(view, enter);
  await key(view, 'Logout');
  await key(view, enter);
  expect(removed).toEqual([]);
  await key(view, down);
  await key(view, enter);
  expect(removed).toEqual([false]);
  await view.unmount();
  const removal = await render(() => <ConnectDialog initialStep="accounts" />, fixture);
  await settle();
  await key(removal, enter);
  await key(removal, 'Remove');
  await key(removal, enter);
  await key(removal, down);
  await key(removal, enter);
  expect(removed).toEqual([false, true]);
});
