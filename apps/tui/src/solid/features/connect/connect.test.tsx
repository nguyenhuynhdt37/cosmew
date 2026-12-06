/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {CosmewError, FutrynError, providerSchema, type Integration, type Provider} from '@cosmew/contracts';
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

test('connect account management preserves rename prefill, quick use/choose model, reconnect, logout and remove choices', async () => {
  let alias = '';
  const openedModels: (string | undefined)[] = [];
  const fixture = dialogFixture({
    renameAccount: (_id, value) => {
      alias = value;
      return {...account, alias: value};
    },
  });
  const view = await render(
    () => <ConnectDialog initialStep="accounts" onOpenModels={id => openedModels.push(id)} />,
    fixture,
  );
  await settle();
  await key(view, enter);
  expect(view.lastFrame()).toContain('Use this account / Choose model');
  expect(view.lastFrame()).toContain('Reconnect');
  expect(view.lastFrame()).toContain('Remove account');
  expect(view.lastFrame()).not.toContain('Switch account');
  await key(view, down); // Rename account (after Use this account)
  await key(view, enter);
  // Prefilled with current alias ("Personal")
  expect(view.lastFrame()).toContain('Personal');
  for (let i = 0; i < 'Personal'.length; i++) await key(view, '\x7f');
  await key(view, 'Work');
  await key(view, enter);
  expect(alias).toBe('Work');
  await view.unmount();

  const quickUse = await render(
    () => <ConnectDialog initialStep="accounts" onOpenModels={id => openedModels.push(id)} />,
    fixture,
  );
  await settle();
  await key(quickUse, enter); // select Personal
  await key(quickUse, enter); // Use this account / Choose model
  expect(openedModels).toEqual([account.id]);
  await quickUse.unmount();

  const secondAccount = {...account, id: '22222222-2222-4222-8222-222222222222', alias: 'Secondary'};
  const used: string[] = [];
  let changed = 0;
  const fallbackFixture = dialogFixture({
    listAccounts: () => [account, secondAccount],
    getAccount: id => (id === secondAccount.id ? secondAccount : account),
    useAccount: id => {
      used.push(id);
      return secondAccount;
    },
  });
  const directUse = await routed(
    () => <ConnectDialog initialStep="accounts" onChanged={() => changed++} />,
    fallbackFixture,
  );
  await settle();
  await key(directUse, down); // select Secondary
  await key(directUse, enter); // open actions
  await key(directUse, enter); // Use this account / Choose model (activates via useAccount)
  await settle();
  expect(used).toEqual([secondAccount.id]);
  expect(changed).toBe(1);
});

test('logout and removal keep separate SDK semantics and default cursor to safe Cancel', async () => {
  const removed: boolean[] = [];
  const fixture = dialogFixture({
    logoutAccount: async (_id, remove) => {
      removed.push(Boolean(remove));
    },
  });
  const view = await render(() => <ConnectDialog initialStep="accounts" />, fixture);
  await settle();
  await key(view, enter);
  await key(view, down); // rename
  await key(view, down); // reconnect
  await key(view, down); // add
  await key(view, down); // logout
  await key(view, enter);
  // Cursor defaults to Cancel: pressing Enter immediately does not sign out
  await key(view, enter);
  expect(removed).toEqual([]);
  expect(view.lastFrame()).toContain('Sign out · delete local credential');

  await key(view, enter); // re-enter Sign out confirmation
  await key(view, down); // move to Sign out
  await key(view, enter);
  expect(removed).toEqual([false]);
  await view.unmount();

  const removal = await render(() => <ConnectDialog initialStep="accounts" />, fixture);
  await settle();
  await key(removal, enter);
  await key(removal, down); // rename
  await key(removal, down); // reconnect
  await key(removal, down); // add
  await key(removal, down); // logout
  await key(removal, down); // remove
  await key(removal, enter);
  // Cursor defaults to Cancel on Remove account too
  await key(removal, enter);
  expect(removed).toEqual([false]);

  await key(removal, enter); // re-enter Remove account confirmation
  await key(removal, down); // move to Remove account
  await key(removal, enter);
  expect(removed).toEqual([false, true]);
});

test('onboarding footer displays Esc back and retains required Step 2 labels', async () => {
  let cancelled = 0;
  const fixture = dialogFixture();
  const view = await routed(
    () => (
      <ConnectDialog
        onboardingStep="Step 2 of 4"
        onOnboardingDone={() => {}}
        onCancel={() => {
          cancelled++;
        }}
      />
    ),
    fixture,
  );
  await settle();
  const frame = view.lastFrame()!;
  expect(frame).toContain('Step 2 of 4');
  expect(frame).toContain('Search providers');
  expect(frame).toContain('Skip for now');
  expect(frame).toContain('Enter to select · Esc back');
  expect(frame).not.toContain('Esc to close');
  await key(view, esc);
  expect(cancelled).toBe(1);
});

test('validation and API save errors preserve user draft input and custom wizard stepStack history', async () => {
  let rejectSave = true;
  const saved: Provider[] = [];
  const fixture = dialogFixture({
    listProviders: () => [provider, ...saved],
    listIntegrations: () => [
      {
        provider,
        notice: '',
        methods: [
          {id: 'api-key', name: 'API key', description: 'Keyring'},
          {id: 'env', name: 'Environment variable', description: 'Env var'},
        ],
      },
    ],
    addProvider: p => {
      if (rejectSave) throw new CosmewError('TRANSPORT');
      saved.push(p);
      return p;
    },
    addAccount: async (providerId, alias, credential) => ({
      ...account,
      providerId,
      alias,
      credential,
    }),
  });

  // 1) Custom wizard: preserve bad ID/URL/manual models on validation error AND preserve stepStack when save fails
  const view = await routed(() => <ConnectDialog />, fixture);
  await settle();
  await key(view, 'Custom provider');
  await key(view, enter);
  await key(view, 'My Gateway');
  await key(view, enter);
  // Enter duplicate ID "sample" -> error shown and "sample" preserved
  for (let i = 0; i < 'my-gateway'.length; i++) await key(view, '\x7f');
  await key(view, 'sample');
  await key(view, enter);
  expect(view.lastFrame()).toContain('already exists');
  expect(view.lastFrame()).toContain('sample');
  // Fix to "sample-gw"
  await key(view, '-gw');
  await key(view, enter);
  // Invalid URL preserved in input
  await key(view, 'http://bad.example/v1');
  await key(view, enter);
  expect(view.lastFrame()).toContain('HTTPS is required');
  expect(view.lastFrame()).toContain('http://bad.example/v1');
  for (let i = 0; i < 'http://bad.example/v1'.length; i++) await key(view, '\x7f');
  await key(view, 'https://good.example/v1');
  await key(view, enter);
  // Protocol (chat) -> Auth (none) -> Models mode (manual)
  await key(view, enter);
  await key(view, down);
  await key(view, down);
  await key(view, enter);
  await key(view, down);
  await key(view, enter);
  // Invalid manual model list keeps raw input
  await key(view, 'bad model!');
  await key(view, enter);
  expect(view.lastFrame()).toContain('Invalid model ID');
  expect(view.lastFrame()).toContain('bad model!');
  for (let i = 0; i < 'bad model!'.length; i++) await key(view, '\x7f');
  await key(view, 'gw-alpha, gw-beta');
  await key(view, enter);
  await settle(20);
  // API failure returns to custom-models-manual with draft intact and full Esc step history
  expect(view.lastFrame()).toContain('TRANSPORT');
  expect(view.lastFrame()).toContain('gw-alpha, gw-beta');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Custom provider · Models');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Custom provider · Authentication');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Custom provider · Wire protocol');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Custom provider · Base URL');
  expect(view.lastFrame()).toContain('https://good.example/v1');
  await view.unmount();

  // 2) Rename account validation + API error keeps draft intact
  let failRename = true;
  let currentAlias = account.alias;
  const renameFixture = dialogFixture({
    listAccounts: () => [{...account, alias: currentAlias}],
    getAccount: () => ({...account, alias: currentAlias}),
    renameAccount: (_id, value) => {
      if (failRename) throw new CosmewError('INVALID_INPUT');
      currentAlias = value;
      return {...account, alias: value};
    },
  });
  const renameView = await routed(() => <ConnectDialog initialStep="accounts" />, renameFixture);
  await settle();
  await key(renameView, enter);
  await key(renameView, down);
  await key(renameView, enter);
  for (let i = 0; i < 'Personal'.length; i++) await key(renameView, '\x7f');
  await key(renameView, enter);
  expect(renameView.lastFrame()).toContain('Enter a valid account alias');
  await key(renameView, 'TeamAlias');
  await key(renameView, enter);
  await settle();
  expect(renameView.lastFrame()).toContain('INVALID_INPUT');
  expect(renameView.lastFrame()).toContain('TeamAlias');
  failRename = false;
  await key(renameView, '-2');
  await key(renameView, enter);
  await settle();
  expect(renameView.lastFrame()).toContain('TeamAlias-2');
  await renameView.unmount();

  // 3) Env var step keeps draft on validation error and API error
  const envFixture = dialogFixture({
    listIntegrations: () => [
      {provider, notice: '', methods: [{id: 'env', name: 'Environment variable', description: 'Env ref'}]},
    ],
    addAccount: async () => {
      throw new CosmewError('AUTH');
    },
  });
  const envView = await routed(() => <ConnectDialog />, envFixture);
  await settle();
  await key(envView, enter);
  await key(envView, enter);
  await key(envView, 'invalid-env');
  await key(envView, enter);
  expect(envView.lastFrame()).toContain('environment variable NAME');
  expect(envView.lastFrame()).toContain('invalid-env');
  for (let i = 0; i < 'invalid-env'.length; i++) await key(envView, '\x7f');
  await key(envView, 'VALID_ENV_VAR');
  await key(envView, enter);
  await settle();
  expect(envView.lastFrame()).toContain('AUTH');
  expect(envView.lastFrame()).toContain('VALID_ENV_VAR');
  await envView.unmount();
});

test('OAuth supports copying sign-in URL with c and Ctrl+Y without stealing c in code input', async () => {
  const copied: string[] = [];
  const oauth = {...provider, id: 'chatgpt', auth: 'oauth' as const};

  // 1) Auto-complete browser / device flow: c and Ctrl+Y copy URL
  const browserFixture = dialogFixture({
    listProviders: () => [oauth],
    listIntegrations: () => [
      {
        provider: oauth,
        notice: '',
        methods: [{id: 'oauth-browser', name: 'OAuth Browser', description: 'Browser'}],
      },
    ],
    beginProviderAuth: async () => ({
      id: 'challenge-browser',
      authorizationURL: 'https://auth.example.test/device',
      userCode: 'ABCD-1234',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      autoComplete: true,
    }),
    completeOAuthSignIn: async (_p, _id, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new CosmewError('CANCELLED')), {once: true});
      }),
    cancelProviderAuth: () => {},
  });

  const view = await routed(
    () => (
      <ConnectDialog
        writeClipboard={url => {
          copied.push(url);
          return true;
        }}
      />
    ),
    browserFixture,
  );
  await settle();
  await key(view, enter);
  await key(view, enter);
  await settle();
  expect(view.lastFrame()).toContain('https://auth.example.test/device');
  expect(view.lastFrame()).toContain('c / Ctrl+Y');
  await key(view, 'c');
  await settle();
  expect(copied).toEqual(['https://auth.example.test/device']);
  expect(view.lastFrame()).toContain('Sign-in URL copied to clipboard.');
  await key(view, '\x19'); // Ctrl+Y
  await settle();
  expect(copied).toEqual(['https://auth.example.test/device', 'https://auth.example.test/device']);
  await key(view, esc);
  await view.unmount();

  // 2) Manual authorization code flow: typing "c" goes into input, Ctrl+Y copies URL
  const openrouter = {...provider, id: 'openrouter', name: 'OpenRouter', auth: 'api-key' as const};
  let submittedCode = '';
  const codeFixture = dialogFixture({
    listProviders: () => [openrouter],
    listIntegrations: () => [
      {
        provider: openrouter,
        notice: '',
        methods: [{id: 'openrouter-oauth', name: 'OAuth Code', description: 'Code'}],
      },
    ],
    beginProviderAuth: async () => ({
      id: 'challenge-code',
      authorizationURL: 'https://auth.example.test/code',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      autoComplete: false,
    }),
    completeProviderAuth: async (_providerId, _challengeId, code) => {
      submittedCode = code;
      return 'sk-or-secret';
    },
    addAccount: async (providerId, alias, credential) => ({
      ...account,
      providerId,
      alias,
      credential,
    }),
    validateAccount: async () => ({models: 1, validation: 'model-discovery'}),
    cancelProviderAuth: () => {},
  });
  const codeView = await routed(
    () => (
      <ConnectDialog
        writeClipboard={url => {
          copied.push(url);
          return true;
        }}
      />
    ),
    codeFixture,
  );
  await settle();
  await key(codeView, enter);
  await key(codeView, enter);
  await settle();
  await key(codeView, 'code1');
  await key(codeView, '\x19'); // Ctrl+Y
  await settle();
  expect(copied.at(-1)).toBe('https://auth.example.test/code');
  expect(codeView.lastFrame()).toContain('Sign-in URL copied to clipboard.');
  await key(codeView, enter);
  await settle();
  expect(submittedCode).toBe('code1');
  await codeView.unmount();
});

test('models.dev connected providers display Connected badge and remove custom provider defaults to Cancel', async () => {
  const fireworks: Provider = {
    ...provider,
    id: 'fireworks-ai',
    name: 'Fireworks AI',
    baseURL: 'https://api.fireworks.ai/inference/v1',
  };
  const customGw = providerSchema.parse({
    id: 'custom-gw',
    name: 'Custom GW',
    baseURL: 'https://gw.example.test/v1',
    protocol: 'chat',
    auth: 'none',
    catalog: 'manual',
    source: 'config',
    metadataVersion: 1,
    models: ['gw-1'],
  });
  let removed = 0;
  const fixture = dialogFixture({
    listProviders: () => [fireworks, customGw],
    listAccounts: () => [{...account, providerId: 'fireworks-ai', alias: 'fw'}],
    listIntegrations: () => [
      {
        provider: fireworks,
        notice: '',
        methods: [{id: 'api-key', name: 'API key', description: 'Key'}],
        modelsDev: {modelCount: 42, env: ['FIREWORKS_API_KEY']},
      },
      {
        provider: customGw,
        notice: '',
        methods: [{id: 'none', name: 'No authentication', description: 'None'}],
      },
    ],
    removeProvider: () => {
      removed++;
    },
  });

  const view = await routed(() => <ConnectDialog />, fixture);
  await settle();
  expect(view.lastFrame()).toContain('✓ Fireworks AI');
  expect(view.lastFrame()).toContain('Connected · 42 models');
  await view.unmount();

  const rmView = await routed(() => <ConnectDialog initialProviderId="custom-gw" />, fixture);
  await settle();
  await key(rmView, down); // Edit custom provider
  await key(rmView, down); // Remove custom provider
  await key(rmView, enter);
  expect(rmView.lastFrame()).toContain('Remove custom provider');
  await key(rmView, enter); // Default cursor is Cancel -> does not remove
  await settle();
  expect(removed).toBe(0);
  expect(rmView.lastFrame()).toContain('Connect · Custom GW');
  await rmView.unmount();
});
