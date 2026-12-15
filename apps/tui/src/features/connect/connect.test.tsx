/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {
  CosmewError,
  FutrynError,
  providerSchema,
  type Account,
  type Integration,
  type Provider,
} from '@cosmew/contracts';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {render, routed, key} from '../../testing/feature-harnesses/models-testing';
import {openSolid} from '../../testing/solid-session';
import {settle} from '../../testing/wait';
import {dialogFixture, provider, account, model, selection} from '../../testing/dialog-fixture';
import {ConnectDialog} from './main';

const down = '\x1b[B';
const enter = '\r';
const esc = '\x1b';
const tab = '\t';
const shiftTab = '\x1b[Z';
const right = '\x1b[C';
const left = '\x1b[D';

test('Vietnamese onboarding localizes the authentication form and preserves the provider destination', async () => {
  const fixture = dialogFixture({
    listIntegrations: () => [
      {
        provider,
        notice: '',
        methods: [{id: 'api-key', name: 'API key', description: 'Store securely in the operating system keyring.'}],
        modelsDev: {modelCount: 2, env: ['FIXTURE_API_KEY']},
      },
    ],
  });
  fixture.client.updateUserPreferences({uiLanguage: 'vi'});
  const view = await routed(
    () => <ConnectDialog initialProviderId={provider.id} onboardingStep="Bước 3/5" onOnboardingDone={() => {}} />,
    fixture,
    {width: 40, rows: 15},
  );
  try {
    expect(view.lastFrame()).toContain(`Kết nối · ${provider.name}`);
    expect(view.lastFrame()).toContain('Khóa API');
    expect(view.lastFrame().replace(/\s+/g, '')).toContain(provider.baseURL);
    expect(view.lastFrame()).toContain('$FIXTURE_API_KEY');
    await key(view, enter);
    expect(view.lastFrame()).toContain('Khóa API (kho khóa hệ điều hành)');
    expect(view.lastFrame().replace(/\s+/g, '')).toContain(provider.baseURL);
  } finally {
    await view.unmount();
  }
});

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

async function clickText(view: Awaited<ReturnType<typeof render>>, needle: string) {
  const lines = view.lastFrame().split('\n');
  const y = lines.findIndex(line => line.includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = Bun.stringWidth(lines[y]!.slice(0, lines[y]!.indexOf(needle))) + 1;
  await view.mockMouse.click(x, y);
  await view.flush();
}

test('StudioTabs mouse click switches between Providers and Connected with counts and stays hidden in onboarding', async () => {
  const fixture = dialogFixture({
    listAccounts: () => [
      {...account, id: 'acc-1', alias: 'Work Account', providerId: provider.id, status: 'valid'},
      {...account, id: 'acc-2', alias: 'Logged Out', providerId: provider.id, status: 'logged-out'},
    ],
  });

  const view = await routed(() => <ConnectDialog />, fixture, {width: 110, rows: 30});
  await settle();
  expect(view.lastFrame()).toContain('Providers (1)');
  expect(view.lastFrame()).toContain('Connected (1)');
  expect(view.lastFrame()).toContain('+ Custom Provider');
  expect(view.lastFrame()).toContain('1 connected');
  expect(view.lastFrame()).toContain('1 provider');

  await clickText(view, 'Connected (1)');
  expect(view.lastFrame()).toContain('Work Account');
  expect(view.lastFrame()).toContain('Connected accounts');

  await clickText(view, 'Providers (1)');
  expect(view.lastFrame()).toContain('Connect a provider');
  await view.unmount();

  const onboarding = await routed(
    () => <ConnectDialog onboardingStep="Step 2 of 4" onOnboardingDone={() => {}} />,
    fixture,
    {
      width: 110,
      rows: 30,
    },
  );
  await settle();
  expect(onboarding.lastFrame()).not.toContain('Connected (1)');
  expect(onboarding.lastFrame()).not.toContain('+ Custom Provider');
  expect(onboarding.lastFrame()).not.toContain('1 connected');
  expect(onboarding.lastFrame()).not.toContain('← Back');
  await onboarding.unmount();
});

test('connect sub-steps render 2-column live summary, clickable BreadcrumbBar, clickable Copy sign-in URL pill, and never expose plaintext custom API keys', async () => {
  const copied: string[] = [];
  const secretValue = 'sk-super-secret-custom-live-card-4321';
  const openrouter = {...provider, id: 'openrouter', name: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1'};
  const fixture = dialogFixture({
    listProviders: () => [provider, openrouter],
    listIntegrations: () => [
      {
        provider,
        notice: '',
        methods: [
          {id: 'api-key', name: 'API key', description: 'Stored in OS keyring.'},
          {id: 'env', name: 'Environment variable', description: 'Use shell env var.'},
        ],
      },
      {
        provider: openrouter,
        notice: '',
        methods: [{id: 'openrouter-oauth', name: 'OAuth Code', description: 'Browser OAuth code'}],
      },
    ],
    beginProviderAuth: async () => ({
      id: 'challenge-click',
      authorizationURL: 'https://auth.openrouter.test/start',
      userCode: 'WXYZ-9876',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      autoComplete: false,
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
    fixture,
    {width: 116, rows: 30},
  );
  await settle();

  // 1) Method & Secret sub-steps render 2-column live summary + clickable BreadcrumbBar
  await key(view, 'Sample API');
  await key(view, enter); // provider -> method
  expect(view.lastFrame()).toContain('← Back');
  expect(view.lastFrame()).toContain('OS Keyring security');
  expect(view.lastFrame()).toMatch(/Endpoint\s+https:\/\/api\.example\.test\/v1/);
  await key(view, enter); // method -> secret
  expect(view.lastFrame()).toContain('← Back');
  expect(view.lastFrame()).toContain('API key (OS keyring)');
  await clickText(view, '← Back'); // secret -> method
  expect(view.lastFrame()).toContain('Connect · Sample API');
  await clickText(view, '← Back'); // method -> provider
  expect(view.lastFrame()).toContain('Connect a provider');

  // 2) OAuth sub-step shows clickable Copy sign-in URL pill
  await key(view, 'OpenRouter');
  await key(view, enter); // OpenRouter method
  await key(view, enter); // OAuth Code -> oauth step
  await settle();
  expect(view.lastFrame()).toContain('Copy sign-in URL (Ctrl+Y)');
  expect(view.lastFrame()).toContain('WXYZ-9876');
  await clickText(view, 'Copy sign-in URL');
  await settle();
  expect(copied).toEqual(['https://auth.openrouter.test/start']);
  expect(view.lastFrame()).toContain('Sign-in URL copied to clipboard.');
  await clickText(view, '← Back'); // oauth -> method
  await clickText(view, '← Back'); // method -> provider

  // 3) Custom provider wizard shows live summary fields and NEVER prints plaintext API key
  await key(view, 'Custom provider');
  await key(view, enter);
  await key(view, 'Corp Gateway');
  await key(view, enter);
  expect(view.lastFrame()).toContain('Custom provider summary');
  expect(view.lastFrame()).toContain('Name: Corp Gateway');
  expect(view.lastFrame()).toContain('Slug: corp-gateway');
  await key(view, enter); // accept slug -> url
  await key(view, 'https://corp.example.test/v1');
  await key(view, enter); // url -> protocol
  expect(view.lastFrame()).toContain('URL: https://corp.example.test/v1');
  await key(view, enter); // protocol -> auth
  await key(view, enter); // auth (api-key) -> custom-api-key
  await view.mockInput.pasteBracketedText(secretValue);
  await view.flush();
  await key(view, enter); // api-key -> models-mode
  expect(view.lastFrame()).toContain('Keyring: Entered (staged for OS keyring)');
  expect(view.frames.join('\n')).not.toContain(secretValue);
  expect(view.lastFrame()).not.toContain('sk-super-secret');

  // Click BreadcrumbBar to step back from custom-models-mode -> custom-api-key
  await clickText(view, '← Back');
  expect(view.lastFrame()).toContain('Custom provider · API key');
  await view.unmount();

  // 4) Busy OAuth auto-complete step also exposes clickable Copy sign-in URL pill
  const oauth = {...provider, id: 'chatgpt', name: 'ChatGPT', auth: 'oauth' as const};
  const busyCopied: string[] = [];
  const busyFixture = dialogFixture({
    listProviders: () => [oauth],
    listIntegrations: () => [
      {
        provider: oauth,
        notice: '',
        methods: [{id: 'oauth-browser', name: 'OAuth Browser', description: 'Browser'}],
      },
    ],
    beginProviderAuth: async () => ({
      id: 'challenge-busy-click',
      authorizationURL: 'https://auth.example.test/busy-pill',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      autoComplete: true,
    }),
    completeOAuthSignIn: async (_p, _id, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new CosmewError('CANCELLED')), {once: true});
      }),
    cancelProviderAuth: () => {},
  });
  const busyView = await routed(
    () => (
      <ConnectDialog
        writeClipboard={url => {
          busyCopied.push(url);
          return true;
        }}
      />
    ),
    busyFixture,
    {width: 116, rows: 30},
  );
  await settle();
  await key(busyView, enter);
  await key(busyView, enter);
  await settle();
  expect(busyView.lastFrame()).toContain('Copy sign-in URL (Ctrl+Y)');
  await clickText(busyView, 'Copy sign-in URL');
  await settle();
  expect(busyCopied).toEqual(['https://auth.example.test/busy-pill']);
  expect(busyView.lastFrame()).toContain('Sign-in URL copied to clipboard.');
  await key(busyView, esc);
  await busyView.unmount();
});

test('Connect Studio supports Tab/Shift+Tab, + Custom Provider tab from both tabs, arrow pane focus, and keeps digit typing in search', async () => {
  const secondProvider = {...provider, id: 'gw-23', name: 'Gateway 23', baseURL: 'https://gw23.example.test/v1'};
  const fixture = dialogFixture({
    listProviders: () => [provider, secondProvider],
    listIntegrations: () => [
      {provider, notice: '', methods: [{id: 'api-key', name: 'API key', description: 'Key'}]},
      {provider: secondProvider, notice: '', methods: [{id: 'api-key', name: 'API key', description: 'Key'}]},
    ],
  });

  const view = await routed(() => <ConnectDialog />, fixture, {width: 116, rows: 30});
  await settle();
  expect(view.lastFrame()).toContain('Providers (2)');
  expect(view.lastFrame()).toContain('Connected (1)');
  expect(view.lastFrame()).toContain('1 connected · 2 providers');

  // Typing digits filters the provider list rather than switching StudioTabs
  await key(view, '23');
  expect(view.lastFrame()).toContain('23▏');
  expect(view.lastFrame()).toContain('Gateway 23');
  await key(view, esc); // clear search

  // Right/left arrows continue focusing the MasterDetailPane Inspector
  await key(view, right);
  expect(view.lastFrame()).toContain('↑/↓ action');
  expect(view.lastFrame()).toContain('←/Esc back');
  await key(view, left);
  expect(view.lastFrame()).toContain('→ actions');

  // Tab and Shift+Tab switch between Providers and Connected tabs
  await key(view, tab);
  expect(view.lastFrame()).toContain('Connected accounts');
  expect(view.lastFrame()).toContain('Personal');

  // Clicking + Custom Provider from Connected tab launches the custom provider wizard
  await clickText(view, '+ Custom Provider');
  expect(view.lastFrame()).toContain('Custom provider · Display name');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Connected accounts');

  await key(view, shiftTab);
  expect(view.lastFrame()).toContain('Connect a provider');

  // Clicking + Custom Provider from Providers tab also launches the custom provider wizard
  await clickText(view, '+ Custom Provider');
  expect(view.lastFrame()).toContain('Custom provider · Display name');
  await key(view, esc);
  expect(view.lastFrame()).toContain('Connect a provider');
  await view.unmount();
});

test('Connect Studio shows StudioProblemCard with clickable Re-authenticate for invalid/expired accounts and full-width ClickableFooterBar', async () => {
  const expiredAccount: Account = {
    ...account,
    id: '11111111-1111-4111-8111-111111111111',
    alias: 'Expired Acct',
    status: 'expired' as unknown as Account['status'],
  };
  const invalidAccount: Account = {
    ...account,
    id: '22222222-2222-4222-8222-222222222222',
    alias: 'Invalid Acct',
    status: 'invalid',
  };
  const fixture = dialogFixture({
    listAccounts: () => [expiredAccount, invalidAccount],
    getAccount: id => (id === invalidAccount.id ? invalidAccount : expiredAccount),
  });

  const view = await routed(() => <ConnectDialog initialStep="accounts" />, fixture, {width: 116, rows: 30});
  await settle();
  const expiredFrame = view.lastFrame()!;
  expect(expiredFrame).toContain('Connected (2) !');
  expect(expiredFrame).toContain('2 connected');
  expect(expiredFrame).toContain('2 need attention');
  expect(expiredFrame).toContain('⚠ Account needs re-authentication');
  expect(expiredFrame).toContain('has expired');
  expect(expiredFrame).toContain('Quick fix: Re-authenticate');

  // Full-width single-line ClickableFooterBar outside the master column
  const footerLine = expiredFrame.split('\n').find(line => line.includes('Enter manage') && line.includes('Esc back'));
  expect(footerLine).toBeDefined();
  expect(footerLine).toContain('Ctrl+A providers');
  expect(footerLine).toContain('→ actions');

  // Move to Invalid Acct and verify StudioProblemCard quick fix opens account management
  await key(view, down);
  const invalidFrame = view.lastFrame()!;
  expect(invalidFrame).toContain('⚠ Account needs re-authentication');
  expect(invalidFrame).toContain('Your saved credential was rejected');
  expect(invalidFrame).toContain('Re-authenticate to restore access.');
  await clickText(view, 'Quick fix: Re-authenticate');
  expect(view.lastFrame()).toContain('Account · Invalid Acct');
  expect(view.lastFrame()).toContain('Reconnect / replace credential');
  await key(view, esc);

  // Full-width ClickableFooterBar click targets work
  await clickText(view, '→ actions');
  expect(view.lastFrame()).toContain('↑/↓ action');
  await clickText(view, '←/Esc back');
  expect(view.lastFrame()).toContain('→ actions');
  await clickText(view, 'Ctrl+A providers');
  expect(view.lastFrame()).toContain('Connect a provider');
  await clickText(view, 'Esc close');
  expect(view.lastFrame()).not.toContain('Connect a provider');
});

test('Connect Studio renders compact StudioTabs, StudioOverview, and single-line footer cleanly at 40x15', async () => {
  const broken: Account = {...account, status: 'invalid'};
  const fixture = dialogFixture({
    listAccounts: () => [broken],
    getAccount: () => broken,
  });

  const view = await routed(() => <ConnectDialog />, fixture, {width: 40, rows: 15});
  await settle();
  const frame = view.lastFrame()!;
  expect(frame).toContain('Connect a provider');
  expect(frame).toContain('[Providers(1)]');
  expect(frame).toContain('Accounts(1)');
  expect(frame).toContain('+ Custom');
  expect(frame).toContain('1 connected');
  expect(frame.replace(/\s+/g, ' ')).toContain('1 need attention');
  const footerLine = frame.split('\n').find(line => line.includes('Enter select') && line.includes('Esc'));
  expect(footerLine).toBeDefined();
  expect(footerLine).toContain('Ctrl+A accts');
  expect(frame).not.toContain('Tab/Shift+Tab switch');
});

test('Connect Studio fills full-screen 120x40 viewport with expanded list, footerDivider, Rich Inspector StudioMetaGrid, and clickable ✕ Esc across tabs and sub-steps', async () => {
  const providersList: Provider[] = Array.from({length: 24}, (_, index) => ({
    ...provider,
    id: `provider-${String(index).padStart(2, '0')}`,
    name: `Provider ${String(index).padStart(2, '0')}`,
    baseURL: `https://p${String(index).padStart(2, '0')}.example.test/v1`,
  }));
  const integrationsList: Integration[] = providersList.map((entry, index) => ({
    provider: entry,
    notice: '',
    methods: [
      {id: 'api-key', name: 'API key', description: 'Stored securely in OS keyring.'},
      {id: 'env', name: 'Environment variable', description: 'Read from shell env.'},
    ],
    modelsDev: {modelCount: 20 + index, env: [`PROVIDER_${String(index).padStart(2, '0')}_KEY`]},
  }));
  const validAcc: Account = {
    ...account,
    id: '11111111-1111-4111-8111-111111111111',
    providerId: providersList[0]!.id,
    alias: 'Primary Acct',
    status: 'valid',
  };
  const invalidAcc: Account = {
    ...account,
    id: '22222222-2222-4222-8222-222222222222',
    providerId: providersList[1]!.id,
    alias: 'Broken Acct',
    status: 'invalid',
  };
  const fixture = dialogFixture({
    listProviders: () => providersList,
    listIntegrations: () => integrationsList,
    listAccounts: () => [validAcc, invalidAcc],
    getAccount: id => (id === invalidAcc.id ? invalidAcc : validAcc),
  });

  const view = await routed(
    () => (
      <LiveDialog rows={40} fullScreen>
        <ConnectDialog width={120} />
      </LiveDialog>
    ),
    fixture,
    {width: 120, rows: 40},
  );
  await settle();

  // 1) Providers tab: 40/40 rows, top-right ✕ Esc, footerDivider, stretched Inspector border, expanded list, aligned StudioMetaGrid.
  const providersFrame = view.lastFrame()!;
  const lines = providersFrame.split('\n');
  expect(lines).toHaveLength(40);
  expect(lines[1]).toContain('Connect a provider');
  expect(lines[1]).toContain('✕ Esc');
  expect(lines[38]).toContain('─'.repeat(116));
  expect(lines[39]).toContain('Enter select');
  expect(lines[39]).toContain('Esc close');
  expect(lines[36]).toContain('│');
  expect(lines[37]).toMatch(/[│└]/);

  // Expanded fullScreen visibleRows renders well beyond 16 providers at once.
  expect(providersFrame).toContain('Provider 00');
  expect(providersFrame).toContain('Provider 18');

  expect(providersFrame).toContain('Provider details');
  expect(providersFrame).toMatch(/Status\s+✔ 1 connected account\(s\)/);
  expect(providersFrame).toMatch(/Endpoint\s+https:\/\/p00\.example\.test\/v1/);
  expect(providersFrame).toMatch(/Catalog\s+20 models/);
  expect(providersFrame).toMatch(/Env vars\s+\$PROVIDER_00_KEY/);
  expect(providersFrame).toContain('Sign-in methods');
  expect(providersFrame).toContain('• API key — Stored securely in OS keyring.');
  expect(providersFrame).toContain('• Environment variable — Read from shell env.');

  const statusLine = lines.find(line => line.includes('✔ 1 connected account(s)'))!;
  const endpointLine = lines.find(line => line.includes('https://p00.example.test/v1'))!;
  expect(Bun.stringWidth(statusLine.slice(0, statusLine.indexOf('✔ 1 connected account(s)')))).toBe(
    Bun.stringWidth(endpointLine.slice(0, endpointLine.indexOf('https://p00.example.test/v1'))),
  );

  // 2) Sub-steps (method & secret) preserve full-height 40/40 rows, footerDivider, stretched Inspector, and secret masking.
  await key(view, enter); // provider -> method
  const methodFrame = view.lastFrame()!;
  const methodLines = methodFrame.split('\n');
  expect(methodLines).toHaveLength(40);
  expect(methodLines[1]).toContain('Connect · Provider 00');
  expect(methodLines[1]).toContain('✕ Esc');
  expect(methodLines[38]).toContain('─'.repeat(116));
  expect(methodLines[39]).toContain('Enter select');
  expect(methodLines[39]).toContain('Esc back');
  expect(methodLines[36]).toContain('│');
  expect(methodFrame).toContain('Connection details');
  expect(methodFrame).toMatch(/Endpoint\s+https:\/\/p00\.example\.test\/v1/);

  await key(view, enter); // method -> secret
  const secretValue = 'sk-fullheight-secret-9988';
  await view.mockInput.pasteBracketedText(secretValue);
  await view.flush();
  const secretFrame = view.lastFrame()!;
  const secretLines = secretFrame.split('\n');
  expect(secretLines).toHaveLength(40);
  expect(secretLines[38]).toContain('─'.repeat(116));
  expect(secretLines[39]).toContain('Enter save to keyring');
  expect(secretLines[39]).toContain('Esc back');
  expect(secretFrame).toContain('9988');
  expect(view.frames.join('\n')).not.toContain(secretValue);

  // Clicking ✕ Esc steps back through sub-steps cleanly.
  await clickText(view, '✕ Esc');
  expect(view.lastFrame()).toContain('Connect · Provider 00');
  await clickText(view, '✕ Esc');
  expect(view.lastFrame()).toContain('Connect a provider');

  // 3) Connected tab: full-height 40/40 rows + Rich Inspector Account details StudioMetaGrid + StudioProblemCard.
  await clickText(view, 'Connected (2) !');
  const accountsFrame = view.lastFrame()!;
  const accountLines = accountsFrame.split('\n');
  expect(accountLines).toHaveLength(40);
  expect(accountLines[38]).toContain('─'.repeat(116));
  expect(accountLines[36]).toContain('│');
  expect(accountsFrame).toContain('Account details');
  expect(accountsFrame).toMatch(/Status\s+✔ Active \(valid\)/);
  expect(accountsFrame).toMatch(/Provider\s+Provider 00/);
  expect(accountsFrame).toMatch(/Auth\s+none/);
  expect(accountsFrame).toMatch(/Cached models\s+1/);
  expect(accountsFrame).toMatch(/Endpoint\s+https:\/\/p00\.example\.test\/v1/);

  await key(view, down); // Broken Acct
  const brokenFrame = view.lastFrame()!;
  expect(brokenFrame).toMatch(/Status\s+Invalid/);
  expect(brokenFrame).toContain('⚠ Account needs re-authentication');
  expect(brokenFrame).toContain('Quick fix: Re-authenticate');

  // Step back to Providers tab, then click ✕ Esc to close dialog.
  await clickText(view, '✕ Esc');
  expect(view.lastFrame()).toContain('Connect a provider');
  await clickText(view, '✕ Esc');
  expect(view.lastFrame()).not.toContain('Connect a provider');
});

test('Connect Studio stays safe at 40x15 full-screen and leaves onboarding layout untouched', async () => {
  const manyProviders: Provider[] = Array.from({length: 10}, (_, index) => ({
    ...provider,
    id: `prov-${String(index).padStart(2, '0')}`,
    name: `Prov ${String(index).padStart(2, '0')}`,
    baseURL: `https://prov${index}.example.test/v1`,
  }));
  const broken: Account = {...account, providerId: manyProviders[0]!.id, status: 'invalid'};
  const fixture = dialogFixture({
    listProviders: () => manyProviders,
    listIntegrations: () =>
      manyProviders.map(entry => ({
        provider: entry,
        notice: '',
        methods: [{id: 'api-key', name: 'API key', description: 'OS keyring'}],
      })),
    listAccounts: () => [broken],
    getAccount: () => broken,
  });

  const narrow = await routed(
    () => (
      <LiveDialog rows={15} fullScreen>
        <ConnectDialog width={40} />
      </LiveDialog>
    ),
    fixture,
    {width: 40, rows: 15},
  );
  await settle();
  const narrowFrame = narrow.lastFrame()!;
  const narrowLines = narrowFrame.split('\n');
  expect(narrowLines.length).toBeLessThanOrEqual(15);
  expect(narrowFrame).not.toContain('✕ Esc');
  expect(narrowLines[13]?.trim()).not.toBe('─'.repeat(36));
  expect(narrowLines[14]).toContain('Enter select');
  expect(narrowLines[14]).toContain('Esc');
  expect(narrowFrame).toContain('[Providers(10)]');
  expect(narrowFrame).toContain('Prov 00');
  await narrow.unmount();

  const onboarding = await routed(
    () => (
      <LiveDialog rows={40} fullScreen>
        <ConnectDialog width={120} onboardingStep="Step 2 of 4" onOnboardingDone={() => {}} />
      </LiveDialog>
    ),
    fixture,
    {width: 120, rows: 40},
  );
  await settle();
  const onboardingFrame = onboarding.lastFrame()!;
  expect(onboardingFrame).toContain('Step 2 of 4');
  expect(onboardingFrame).toContain('Skip for now');
  expect(onboardingFrame).toContain('Enter to select · Esc back');
  expect(onboardingFrame).not.toContain('Providers (10)');
  expect(onboardingFrame).not.toContain('+ Custom Provider');
  expect(onboardingFrame).not.toContain('Provider details');
  await onboarding.unmount();
});
