/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {FutrynError, providerSchema, type Integration, type Provider} from '@cosmew/contracts';
import {render, routed, key} from '../models/testing';
import {openSolid, settle} from '../../../solid/testing';
import {dialogFixture, provider, account, model, selection} from '../../../core/features/picker/test-fixture';
import {ConnectDialog} from '.';

const down = '\x1b[B';
const enter = '\r';
const esc = '\x1b';

for (const [width, rows] of [
  [40, 15],
  [80, 24],
  [120, 40],
]) {
  test(`models.dev provider search and credential destination render at ${width}x${rows}`, async () => {
    const fireworks = {
      ...provider,
      id: 'fireworks-ai',
      name: 'Fireworks AI',
      baseURL: 'https://api.fireworks.ai/inference/v1',
    };
    const catalog = (p: Provider): Integration => ({
      provider: p,
      notice: '',
      methods: [
        {id: 'api-key', name: 'API key', description: 'Stored securely in the OS keyring.'},
        {id: 'env', name: 'Environment variable', description: 'Use an existing environment variable.'},
      ],
      modelsDev: {modelCount: 42, env: ['FIREWORKS_API_KEY']},
    });
    const filler = Array.from({length: 285}, (_, index) =>
      catalog({
        ...fireworks,
        id: `provider-${index}`,
        name: `Provider ${index}`,
        baseURL: 'https://fixture.example/v1',
      }),
    );
    const fixture = dialogFixture({
      listIntegrations: () => [
        ...filler,
        catalog(fireworks),
        {provider: {...provider, id: 'openai', name: 'OpenAI'}, notice: '', methods: []},
      ],
    });
    const view = await routed(() => <ConnectDialog />, fixture, {width, rows});
    expect(view.lastFrame()).toContain('Popular');
    expect(view.lastFrame()).toContain('OpenAI');
    expect(view.lastFrame()).toContain('More providers (models.dev)');
    expect(view.lastFrame()).toContain('Fireworks AI');
    expect(view.lastFrame()).toContain('42 models');
    await key(view, 'works');
    expect(view.lastFrame()).toContain('Fireworks AI');
    expect(view.lastFrame()).not.toContain('Provider 0');
    await key(view, enter);
    const methodFrame = view.lastFrame();
    expect(methodFrame).toContain('Your key is sent only to');
    expect(methodFrame.replace(/\s+/g, '')).toContain(fireworks.baseURL);
    expect(methodFrame).toContain('or use $FIREWORKS_API_KEY');
    expect(methodFrame).toContain('Environment variable');
    await key(view, enter);
    expect(view.lastFrame()).toContain('API key (OS keyring)');
    expect(view.lastFrame().replace(/\s+/g, '')).toContain(fireworks.baseURL);
    await key(view, esc);
    await key(view, down);
    await key(view, enter);
    expect(view.lastFrame()).toContain('FIREWORKS_API_KEY');
    await view.unmount();
  });
}

test('/login exposes the catalog and its key destination in the 40x15 shell', async () => {
  const fireworks = {
    ...provider,
    id: 'fireworks-ai',
    name: 'Fireworks AI',
    baseURL: 'https://api.fireworks.ai/inference/v1',
  };
  const fixture = dialogFixture({
    listIntegrations: () => [
      {
        provider: fireworks,
        notice: '',
        methods: [{id: 'api-key', name: 'API key', description: 'Secure key'}],
        modelsDev: {modelCount: 42, env: ['FIREWORKS_API_KEY']},
      },
    ],
  });
  const shell = await openSolid(fixture.client, {width: 40, rows: 15});
  try {
    await shell.executeSlashCommand('/login');
    expect(shell.frame()).toContain('More providers (models.dev)');
    expect(shell.frame()).toContain('42 models');
    await shell.press(enter);
    expect(shell.frame().replace(/\s+/g, '')).toContain(fireworks.baseURL);
    expect(shell.frame()).toContain('or use $FIREWORKS_API_KEY');
  } finally {
    await shell.close();
  }
});

test('connect masks API keys with last 4 chars, clears failed credential and keeps raw error secret', async () => {
  const secret = 'sk-private-api-key-9876543210abcd';
  const loggedOut: {id: string; remove: boolean}[] = [];
  const fixture = dialogFixture({
    addAccount: async (_providerId, _alias, _cred, receivedSecret) => {
      expect(receivedSecret).toBe(secret);
      return {...account, id: '99999999-9999-4999-8999-999999999999'};
    },
    validateAccount: async () => {
      throw new Error('secret-server-response');
    },
    logoutAccount: async (id, remove) => {
      loggedOut.push({id, remove: Boolean(remove)});
    },
  });
  const view = await render(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, enter); // select Sample API
  await key(view, enter); // select API key
  await view.mockInput.pasteBracketedText(`  ${secret}\r\n`);
  await view.flush();
  // Masked with last 4 chars; full key never appears in any rendered frame.
  expect(view.lastFrame()).toContain('abcd');
  expect(view.lastFrame()).not.toContain(secret);
  expect(view.lastFrame()).not.toContain('sk-private');
  await key(view, enter);
  expect(loggedOut).toEqual([{id: '99999999-9999-4999-8999-999999999999', remove: true}]);
  expect(view.lastFrame()).not.toContain('secret-server-response');
  expect(view.frames.join('')).not.toContain(secret);
  expect(view.lastFrame()).toContain('INVALID_INPUT');
});

test('API key field accepts bracketed paste, single-chunk paste, and Ctrl+V / Cmd+V clipboard paste', async () => {
  const received: string[] = [];
  const secretA = 'sk-bracketed-secret-key-aaaa1111';
  const secretB = 'sk-singlechunk-secret-key-bbbb2222';
  const secretC = 'sk-clipboard-secret-key-cccc3333';

  const makeFixture = () =>
    dialogFixture({
      addAccount: async (_p, _a, _c, s) => {
        received.push(s ?? '');
        return account;
      },
      validateAccount: async () => ({models: 2, validation: 'model-discovery'}),
      useAccount: () => account,
      selectModel: () => selection,
    });

  // 1) Bracketed paste with surrounding whitespace and newlines
  const view1 = await routed(() => <ConnectDialog />, makeFixture());
  await settle();
  await key(view1, enter);
  await key(view1, enter);
  await view1.mockInput.pasteBracketedText(`\n  ${secretA}  \r\n`);
  await view1.flush();
  expect(view1.lastFrame()).toContain('1111');
  expect(view1.frames.join('')).not.toContain(secretA);
  await key(view1, enter);
  expect(received[0]).toBe(secretA);
  expect(view1.lastFrame()).toContain('✓ Checked');
  expect(view1.frames.join('')).not.toContain(secretA);
  await view1.unmount();

  // 2) Single-chunk multi-character paste
  const view2 = await routed(() => <ConnectDialog />, makeFixture());
  await settle();
  await key(view2, enter);
  await key(view2, enter);
  await key(view2, ` ${secretB}\n`);
  expect(view2.lastFrame()).toContain('2222');
  expect(view2.frames.join('')).not.toContain(secretB);
  await key(view2, enter);
  expect(received[1]).toBe(secretB);
  expect(view2.frames.join('')).not.toContain(secretB);
  await view2.unmount();

  // Clipboard shortcuts, including terminals that report modifiers through the Kitty keyboard protocol.
  for (const shortcut of ['\x16', '\x1b[118;9u', '\x1b[118;6u']) {
    const view = await routed(() => <ConnectDialog readClipboard={async () => `  ${secretC}\n`} />, makeFixture());
    await key(view, enter);
    await key(view, enter);
    await key(view, shortcut);
    expect(view.lastFrame()).toContain('3333');
    expect(view.frames.join('')).not.toContain(secretC);
    await key(view, enter);
    expect(received.at(-1)).toBe(secretC);
    expect(view.frames.join('')).not.toContain(secretC);
    await view.unmount();
  }
  expect(received.slice(2)).toEqual([secretC, secretC, secretC]);
});

test('cancelling in-flight login with Esc aborts validation, removes stored keyring credential, and steps back', async () => {
  let releaseValidation!: () => void;
  const loggedOut: string[] = [];
  const fixture = dialogFixture({
    addAccount: async () => ({...account, id: '88888888-8888-4888-8888-888888888888'}),
    validateAccount: async (_acc, signal) => {
      await new Promise<void>(resolve => {
        releaseValidation = resolve;
        signal?.addEventListener('abort', () => resolve(), {once: true});
      });
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      return {models: 1, validation: 'model-discovery'};
    },
    logoutAccount: async id => {
      loggedOut.push(id);
    },
  });
  const view = await routed(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, enter); // provider -> method
  expect(view.lastFrame()).toContain('Connect · Sample API');
  await key(view, enter); // method -> secret
  expect(view.lastFrame()).toContain('API key (OS keyring)');
  await view.mockInput.pasteBracketedText('sk-cancel-secret-9999');
  await view.flush();
  await key(view, enter); // starts validation
  expect(view.lastFrame()).toContain('Verifying connection');
  await key(view, esc); // cancel validation -> steps back to secret
  releaseValidation();
  await settle(20);
  expect(loggedOut).toEqual(['88888888-8888-4888-8888-888888888888']);
  expect(view.lastFrame()).toContain('API key (OS keyring)');
  // Esc again steps back from secret -> method -> provider
  await key(view, esc);
  expect(view.lastFrame()).toContain('Connect · Sample API');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Connect a provider');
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
        methods: [{id: 'oauth-browser', name: 'ChatGPT OAuth', description: 'Browser'}],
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

test('provider list orders popular first, marks connected with ✓, and shows OAuth + API key + env methods', async () => {
  const openai = providerSchema.parse({
    id: 'openai',
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    protocol: 'responses',
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
  });
  const anthropic = providerSchema.parse({
    id: 'anthropic',
    name: 'Claude',
    baseURL: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    auth: 'api-key',
    catalog: 'anthropic',
    metadataVersion: 1,
  });
  const fixture = dialogFixture({
    listProviders: () => [anthropic, openai],
    listAccounts: () => [{...account, providerId: 'openai', alias: 'openai'}],
    listIntegrations: () => [
      {
        provider: anthropic,
        notice: '',
        methods: [
          {id: 'api-key', name: 'API key', description: 'OS keyring'},
          {id: 'env', name: 'Environment variable', description: 'Env ref', advanced: true},
        ],
      },
      {
        provider: openai,
        notice: '',
        methods: [
          {id: 'oauth-browser', name: 'Sign in with ChatGPT', description: 'OAuth'},
          {id: 'api-key', name: 'API key', description: 'OS keyring'},
          {id: 'env', name: 'Environment variable', description: 'Env ref', advanced: true},
        ],
      },
    ],
  });
  const view = await render(() => <ConnectDialog />, fixture);
  await settle();
  const frame = view.lastFrame()!;
  expect(frame).toContain('Popular');
  expect(frame).toContain('✓ OpenAI');
  expect(frame.indexOf('OpenAI')).toBeLessThan(frame.indexOf('Claude'));
  expect(frame).toContain('Custom provider (OpenAI-compatible)');
  await key(view, enter); // open OpenAI methods
  const methodsFrame = view.lastFrame()!;
  expect(methodsFrame).toContain('Sign in with ChatGPT');
  expect(methodsFrame).toContain('API key');
  expect(methodsFrame).toContain('Environment variable');
});

test('custom provider wizard validates URLs, fetches non-billable GET /models, saves to host config, and supports edit/remove', async () => {
  const saved: Provider[] = [];
  const updated: {previousId: string; provider: Provider}[] = [];
  const removedProviders: string[] = [];
  const savedSecrets: string[] = [];
  let fetchedWith: {baseURL: string; protocol: string; apiKey?: string} | undefined;

  const customSecret = 'sk-custom-gw-secret-77778888';
  const fixture = dialogFixture({
    listProviders: () => [provider, ...saved],
    listIntegrations: () => [
      {provider, notice: '', methods: [{id: 'api-key', name: 'API key', description: 'Secure key'}]},
      ...saved.map(p => ({
        provider: p,
        notice: '',
        methods: [{id: 'api-key' as const, name: 'API key', description: 'Secure key'}],
      })),
    ],
    fetchCustomModels: async input => {
      fetchedWith = {baseURL: input.baseURL, protocol: input.protocol, apiKey: input.apiKey};
      return [
        {...model, id: 'gw-fast', name: 'GW Fast', contextLimit: 200_000, outputLimit: 16_384},
        {...model, id: 'gw-pro', name: 'GW Pro'},
      ];
    },
    addProvider: p => {
      saved.push(p);
      return p;
    },
    updateProvider: (previousId, p) => {
      updated.push({previousId, provider: p});
      const idx = saved.findIndex(x => x.id === previousId);
      if (idx >= 0) saved[idx] = p;
      return p;
    },
    removeProvider: id => {
      removedProviders.push(id);
      const idx = saved.findIndex(x => x.id === id);
      if (idx >= 0) saved.splice(idx, 1);
    },
    addAccount: async (providerId, alias, credential, secret) => {
      if (secret) savedSecrets.push(secret);
      return {...account, id: '77777777-7777-4777-8777-777777777777', providerId, alias, credential};
    },
    useAccount: () => account,
    selectModel: () => selection,
  });

  const view = await routed(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, 'Custom provider');
  await key(view, enter);
  // Step 1: Display name
  await key(view, 'My Gateway');
  await key(view, enter);
  // Step 2: Slug ID (pre-populated as my-gateway)
  expect(view.lastFrame()).toContain('my-gateway');
  await key(view, enter);
  // Step 3: Base URL validation rejects remote http:// and file://
  await key(view, 'http://remote.example/v1');
  await key(view, enter);
  expect(view.lastFrame()).toContain('HTTPS is required');
  // Clear bad URL and enter valid https URL
  for (let i = 0; i < 30; i++) await key(view, '\x7f');
  await key(view, 'https://gateway.example.test/v1');
  await key(view, enter);
  // Step 4: Protocol (select OpenAI responses)
  expect(view.lastFrame()).toContain('OpenAI chat completions');
  expect(view.lastFrame()).toContain('OpenAI responses');
  expect(view.lastFrame()).toContain('Anthropic messages');
  await key(view, down);
  await key(view, enter);
  // Step 5: Auth (API key OS keyring)
  await key(view, enter);
  // Step 6: Paste API key (masked last 4)
  await view.mockInput.pasteBracketedText(` ${customSecret}\n`);
  await view.flush();
  expect(view.lastFrame()).toContain('8888');
  expect(view.frames.join('')).not.toContain(customSecret);
  await key(view, enter);
  // Step 7: Models -> Fetch GET {base}/models
  await key(view, enter);
  await settle(20);
  expect(fetchedWith).toEqual({
    baseURL: 'https://gateway.example.test/v1',
    protocol: 'responses',
    apiKey: customSecret,
  });
  expect(view.lastFrame()).toContain('Use all 2 fetched models');
  await key(view, enter); // Save all fetched models
  await settle(20);
  expect(saved[0]).toMatchObject({
    id: 'my-gateway',
    name: 'My Gateway',
    baseURL: 'https://gateway.example.test/v1',
    protocol: 'responses',
    auth: 'api-key',
    source: 'config',
    models: ['gw-fast', 'gw-pro'],
  });
  expect(JSON.stringify(saved[0])).not.toContain(customSecret);
  expect(savedSecrets).toEqual([customSecret]);
  expect(view.lastFrame()).toContain('✓ Saved My Gateway');
  expect(view.frames.join('')).not.toContain(customSecret);
  await view.unmount();

  // Edit and remove custom provider from /login
  const manage = await routed(() => <ConnectDialog initialProviderId="my-gateway" />, fixture);
  await settle();
  expect(manage.lastFrame()).toContain('Edit custom provider');
  expect(manage.lastFrame()).toContain('Remove custom provider');
  await key(manage, down); // Edit custom provider
  await key(manage, down); // Remove custom provider
  await key(manage, enter);
  expect(manage.lastFrame()).toContain('Remove custom provider');
  await key(manage, down); // Confirm remove
  await key(manage, enter);
  await settle(20);
  expect(removedProviders).toEqual(['my-gateway']);
});

test('connect account management preserves rename, reconnect, logout and remove choices without switch', async () => {
  let alias = '';
  const fixture = dialogFixture({
    renameAccount: (_id, value) => {
      alias = value;
      return {...account, alias: value};
    },
  });
  const view = await render(() => <ConnectDialog initialStep="accounts" />, fixture);
  await settle();
  await key(view, enter);
  expect(view.lastFrame()).toContain('Reconnect');
  expect(view.lastFrame()).toContain('Remove account');
  expect(view.lastFrame()).not.toContain('Switch account');
  await key(view, enter); // Rename account (first item)
  await key(view, 'Work');
  await key(view, enter);
  expect(alias).toBe('Work');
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
  await key(view, down); // reconnect
  await key(view, down); // add
  await key(view, down); // logout
  await key(view, enter);
  expect(removed).toEqual([]);
  await key(view, down);
  await key(view, enter);
  expect(removed).toEqual([false]);
  await view.unmount();
  const removal = await render(() => <ConnectDialog initialStep="accounts" />, fixture);
  await settle();
  await key(removal, enter);
  await key(removal, down);
  await key(removal, down);
  await key(removal, down);
  await key(removal, down); // remove
  await key(removal, enter);
  await key(removal, down);
  await key(removal, enter);
  expect(removed).toEqual([false, true]);
});
