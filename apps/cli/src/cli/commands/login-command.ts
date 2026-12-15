import {resolve} from 'node:path';
import {FutrynError, type Account, type ModelInfo, type Provider} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import type {Application} from '../../bootstrap/startup';
import {ChatInput, ask, readSecretStdin, secretInput} from '../../shared/input';
import {check, fail, output, progress, str, type CliOptions} from './main-options';

/** Browser sign-in (ChatGPT OAuth + PKCE, ADR 0047) for the CLI. Prints public authorization
 * instructions only; tokens go to the OS keyring. */
export async function loginOAuth(
  app: Application,
  provider: Provider,
  alias: string,
  signal: AbortSignal,
  existing?: Account,
): Promise<Account> {
  if (provider.auth !== 'oauth') throw new FutrynError('UNSUPPORTED');
  const client = app.createFutrynClient();
  const challenge = await client.beginProviderAuth(provider.id, 'oauth-browser');
  let previous = '';
  const display = () => {
    try {
      const progressState = client.providerAuthProgress(challenge.id);
      const value = [
        progressState.message,
        progressState.authorizationURL,
        progressState.userCode ? `Device code: ${progressState.userCode}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      if (value && value !== previous) {
        process.stdout.write(app.redactor.text(value) + '\n');
        previous = value;
      }
    } catch {
      /* completion consumed the challenge */
    }
  };
  display();
  const timer = setInterval(display, 150);
  try {
    return await client.connectAccount(
      {
        providerId: provider.id,
        alias,
        reauthenticateAccountId: existing?.id,
        credential: {kind: 'keyring', key: crypto.randomUUID()},
        authChallengeId: challenge.id,
      },
      signal,
    );
  } finally {
    clearInterval(timer);
    await client.cancelProviderAuth(challenge.id);
  }
}

export async function login(app: Application, options: CliOptions, signal: AbortSignal): Promise<Account> {
  if (str(options, 'method') && !['env', 'api-key', 'none', 'oauth-browser'].includes(str(options, 'method')!)) {
    throw new FutrynError('UNSUPPORTED');
  }
  const existing = str(options, 'account') ? app.accounts.get(str(options, 'account')!) : undefined;
  let providerId =
    str(options, 'provider') ??
    existing?.providerId ??
    (await ask('Provider ID (for example openai, anthropic or fireworks-ai)'));
  if (existing && existing.providerId !== providerId) throw new FutrynError('POLICY');
  let provider = app.registry.list().find(p => p.id === providerId);
  if (!provider) {
    provider = app.registry.add(app.integrations.get(providerId).provider);
  }
  const requestedMethod = str(options, 'method');
  const group = app.integrations.list().find(i => (i.providerIds ?? [i.provider.id]).includes(provider!.id));
  const target = group?.methods.find(method => method.id === requestedMethod)?.providerId;
  if (target && target !== provider.id) {
    if (existing) throw new FutrynError('POLICY');
    providerId = target;
    provider =
      app.registry.list().find(p => p.id === target) ?? app.registry.add(app.integrations.get(target).provider);
  }
  let alias = str(options, 'alias') ?? existing?.alias ?? provider.id.slice(0, 90);
  if (!str(options, 'alias') && !existing) {
    let suffix = 2;
    while (app.accounts.list().some(account => account.alias === alias))
      alias = `${provider.id.slice(0, 90)}-${suffix++}`;
  }
  if (provider.auth === 'oauth') {
    if (options['key-stdin'] || str(options, 'env') || (requestedMethod && requestedMethod !== 'oauth-browser')) fail();
    const account = await loginOAuth(app, provider, alias, signal, existing);
    output(app, {accountId: account.id, alias: account.alias, status: account.status}, !!options.json);
    return account;
  }
  // A host-config provider can name its key variable (Codex env_key): use it when it is set.
  const hintedEnv =
    provider.envKey && !options['key-stdin'] && !str(options, 'method') && !str(options, 'env')
      ? provider.envKey
      : undefined;
  if (hintedEnv && !process.env[hintedEnv])
    process.stderr.write(
      provider.envKeyInstructions
        ? `${provider.envKeyInstructions}\n`
        : `Tip: set ${hintedEnv} to skip the key prompt.\n`,
    );
  if (hintedEnv && process.env[hintedEnv]) options.env = hintedEnv;
  const method =
    str(options, 'method') ?? (str(options, 'env') ? 'env' : provider.auth !== 'api-key' ? 'none' : 'api-key');
  if (!['env', 'api-key', 'none'].includes(method)) throw new FutrynError('UNSUPPORTED');
  if (
    (options['key-stdin'] && str(options, 'env')) ||
    (method === 'none' && (options['key-stdin'] || str(options, 'env')))
  ) {
    fail();
  }
  let account: Account;
  const save = (ref: Parameters<Application['accounts']['add']>[2], secret?: string) =>
    existing ? app.accounts.reauthenticate(existing.id, ref, secret) : app.accounts.add(providerId, alias, ref, secret);
  if (method === 'none') account = await save({kind: 'none'});
  else if (method === 'env') {
    const name = str(options, 'env') ?? (await ask('Environment variable NAME (not the key)'));
    account = await save({kind: 'env', name});
  } else {
    const secret = options['key-stdin'] ? await readSecretStdin() : await secretInput();
    account = await save({kind: 'keyring', key: crypto.randomUUID()}, secret);
  }
  if (str(options, 'model')) app.router.select(account, app.catalog(account).manual(str(options, 'model')!));
  output(
    app,
    {accountId: account.id, alias: account.alias, status: 'unvalidated', credentialStorage: account.credential.kind},
    !!options.json,
  );
  try {
    output(
      app,
      await progress('Validating account', () => check(app, app.accounts.get(account.id), signal)),
      !!options.json,
    );
  } catch (error) {
    await app.accounts.logout(account.id, !existing);
    throw error;
  }
  return app.accounts.get(account.id);
}

export function accountView(app: Application) {
  const state = app.settings.read();
  return state.accounts.map(a => ({
    id: a.id,
    providerId: a.providerId,
    alias: a.alias,
    authentication: a.credential.kind,
    status: a.status,
    validatedAt: a.validatedAt,
    defaultModel: a.defaultModel ?? null,
    active: state.activeAccountId === a.id,
  }));
}

export async function loginGatewayUrl(
  app: Application,
  action: string,
  options: CliOptions,
  signal: AbortSignal,
  chooseGatewayModelFn: (
    input: ChatInput,
    print: (text: string) => void,
    catalog: readonly ModelInfo[],
  ) => Promise<string>,
): Promise<void> {
  const trimmed = action.trim();
  if (trimmed.includes('|')) {
    const rawKey = trimmed.split('|')[1]?.trim();
    if (rawKey) app.redactor.register(rawKey);
  }
  const apiKey = trimmed.includes('|')
    ? undefined
    : options['no-auth']
      ? undefined
      : options['key-stdin']
        ? await readSecretStdin()
        : process.stdin.isTTY
          ? await secretInput('API key (Enter to skip if no auth)')
          : undefined;
  if (apiKey) app.redactor.register(apiKey);
  const client = app.createFutrynClient(resolve('.'));
  const chooseModel =
    process.stdin.isTTY && !options.json && !options['key-stdin']
      ? async (models: readonly ModelInfo[]) => {
          const input = new ChatInput(signal);
          try {
            return await chooseGatewayModelFn(
              input,
              line => {
                process.stderr.write(terminalText(app.redactor.text(line)) + '\n');
              },
              models,
            );
          } finally {
            input.close();
          }
        }
      : undefined;
  const result = await progress('Checking gateway', () =>
    client.quickConnectProvider(
      {
        ...(trimmed.includes('|') ? {raw: trimmed} : {baseURL: trimmed, apiKey, modelId: str(options, 'model')}),
        ...(str(options, 'alias') ? {alias: str(options, 'alias')} : {}),
        ...(options.project ? {project: resolve('.')} : {}),
        chooseModel,
      },
      signal,
    ),
  );
  output(
    app,
    options.json
      ? {
          accountId: result.account.id,
          alias: result.account.alias,
          providerId: result.provider.id,
          protocol: result.protocol,
          catalog: result.catalog,
          modelsCount: result.modelsCount,
          model: result.model.id,
          contextLimit: result.model.contextLimit,
          outputLimit: result.model.outputLimit,
          capabilities: result.model.capabilities,
          reusedProvider: result.reusedProvider,
          summary: result.summary,
        }
      : result.summary,
    !!options.json,
  );
}

export async function handleAuthCommand(
  app: Application,
  action: string | undefined,
  options: CliOptions,
  signal: AbortSignal,
  account: () => Account,
): Promise<void> {
  if (action === 'login') await login(app, options, signal);
  else if (action === 'list') output(app, accountView(app), !!options.json);
  else if (action === 'methods') {
    output(
      app,
      {
        integrations: app.integrations
          .list()
          .map(i => ({provider: i.provider.id, methods: i.methods, notice: i.notice})),
        unsupportedSubscriptionMethods: [
          {
            provider: 'Claude',
            reason: 'Third-party subscription sign-in requires Anthropic approval; use API access.',
          },
        ],
        note: 'Cosmew calls provider APIs only; no external agent runtime is started. Account entitlements apply.',
      },
      !!options.json,
    );
  } else if (action === 'status') {
    const a = account();
    const present =
      a.status !== 'logged-out' && (a.credential.kind === 'none' || !!(await app.vault.get(a.credential)));
    output(
      app,
      {
        ...accountView(app).find(x => x.id === a.id),
        credentialAvailable: present,
        note: 'Stored validation is historical; providers test checks connectivity now.',
      },
      !!options.json,
    );
  } else if (action === 'logout') {
    await app.accounts.logout(account().id, true);
    output(
      app,
      'Logged out locally. Revoke API keys in the provider console; environment values are not deleted from your shell.',
    );
  } else {
    fail();
  }
}

export async function handleAccountsCommand(
  app: Application,
  action: string | undefined,
  argument: string | undefined,
  options: CliOptions,
): Promise<void> {
  if (action === 'list') output(app, accountView(app), !!options.json);
  else if (action === 'use')
    output(app, {active: app.accounts.use(argument ?? str(options, 'account') ?? fail()).id}, !!options.json);
  else if (action === 'remove') {
    await app.accounts.logout(argument ?? str(options, 'account') ?? fail(), true);
    output(app, 'Account removed; local credentials deleted. Remote keys require console revocation.');
  } else if (action === 'rename') {
    app.accounts.rename(argument ?? fail(), str(options, 'alias') ?? fail());
    output(app, 'Account renamed.');
  } else {
    fail();
  }
}
