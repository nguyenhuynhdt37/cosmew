import {FutrynError, type Account, type Provider} from '@cosmew/contracts';
import type {Application} from '../../bootstrap/startup';
import {ask, readSecretStdin, secretInput} from '../../shared/input';
import {check, fail, output, progress, str, type CliOptions} from '../main-options';
import {handleMigrateVaultCommand} from './migrate-vault';

export function uniqueAccountAlias(
  app: Application,
  providerId: string,
  requestedAlias?: string,
  existing?: Account,
): string {
  if (requestedAlias) return requestedAlias;
  if (existing) return existing.alias;
  let alias = providerId.slice(0, 90);
  let suffix = 2;
  while (app.accounts.list().some(account => account.alias === alias)) {
    alias = `${providerId.slice(0, 90)}-${suffix++}`;
  }
  return alias;
}

/**
 * Đăng nhập trình duyệt (ChatGPT OAuth + PKCE, ADR 0047) cho CLI. Chỉ in hướng dẫn
 * ủy quyền công khai; các token được lưu vào keyring của hệ điều hành.
 */
export async function loginOAuth(
  app: Application,
  provider: Provider,
  alias: string,
  signal: AbortSignal,
  existing?: Account,
): Promise<Account> {
  if (provider.auth !== 'oauth') throw new FutrynError('UNSUPPORTED');
  const client = app.createCosmewClient();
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
      /* bước hoàn tất đã tiêu thụ challenge */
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

async function resolveLoginProvider(
  app: Application,
  options: CliOptions,
  existing: Account | undefined,
): Promise<{providerId: string; provider: Provider}> {
  let providerId =
    str(options, 'provider') ??
    existing?.providerId ??
    (await ask('Provider ID (for example openai, anthropic or fireworks-ai)'));
  if (existing && existing.providerId !== providerId) throw new FutrynError('POLICY');
  let provider =
    app.registry.list().find(p => p.id === providerId) ?? app.registry.add(app.integrations.get(providerId).provider);
  const requestedMethod = str(options, 'method');
  const group = app.integrations.list().find(i => (i.providerIds ?? [i.provider.id]).includes(provider.id));
  const target = group?.methods.find(method => method.id === requestedMethod)?.providerId;
  if (target && target !== provider.id) {
    if (existing) throw new FutrynError('POLICY');
    providerId = target;
    provider =
      app.registry.list().find(p => p.id === target) ?? app.registry.add(app.integrations.get(target).provider);
  }
  return {providerId, provider};
}

async function saveNonOAuthAccount(
  app: Application,
  provider: Provider,
  providerId: string,
  alias: string,
  options: CliOptions,
  existing: Account | undefined,
): Promise<Account> {
  // Provider trong cấu hình host có thể chỉ định tên biến khóa (Codex env_key): dùng biến đó nếu đã được đặt.
  const hintedEnv =
    provider.envKey && !options['key-stdin'] && !str(options, 'method') && !str(options, 'env')
      ? provider.envKey
      : undefined;
  if (hintedEnv && !process.env[hintedEnv]) {
    process.stderr.write(
      provider.envKeyInstructions
        ? `${provider.envKeyInstructions}\n`
        : `Tip: set ${hintedEnv} to skip the key prompt.\n`,
    );
  }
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
  const save = (ref: Parameters<Application['accounts']['add']>[2], secret?: string) =>
    existing ? app.accounts.reauthenticate(existing.id, ref, secret) : app.accounts.add(providerId, alias, ref, secret);
  if (method === 'none') return save({kind: 'none'});
  if (method === 'env') {
    const name = str(options, 'env') ?? (await ask('Environment variable NAME (not the key)'));
    return save({kind: 'env', name});
  }
  const secret = options['key-stdin'] ? await readSecretStdin() : await secretInput();
  return save({kind: 'keyring', key: crypto.randomUUID()}, secret);
}

export async function login(app: Application, options: CliOptions, signal: AbortSignal): Promise<Account> {
  const requestedMethod = str(options, 'method');
  if (requestedMethod && !['env', 'api-key', 'none', 'oauth-browser'].includes(requestedMethod)) {
    throw new FutrynError('UNSUPPORTED');
  }
  const existing = str(options, 'account') ? app.accounts.get(str(options, 'account')!) : undefined;
  const {providerId, provider} = await resolveLoginProvider(app, options, existing);
  const alias = uniqueAccountAlias(app, provider.id, str(options, 'alias'), existing);

  if (provider.auth === 'oauth') {
    if (options['key-stdin'] || str(options, 'env') || (requestedMethod && requestedMethod !== 'oauth-browser')) fail();
    const account = await loginOAuth(app, provider, alias, signal, existing);
    output(app, {accountId: account.id, alias: account.alias, status: account.status}, !!options.json);
    return account;
  }

  const account = await saveNonOAuthAccount(app, provider, providerId, alias, options, existing);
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

export async function handleAuthCommand(
  app: Application,
  action: string | undefined,
  options: CliOptions,
  signal: AbortSignal,
  account: () => Account,
): Promise<void> {
  if (action === 'login') return void (await login(app, options, signal));
  if (action === 'list') return output(app, accountView(app), !!options.json);
  if (action === 'methods') {
    return output(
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
  }
  if (action === 'status') {
    const a = account();
    const present =
      a.status !== 'logged-out' && (a.credential.kind === 'none' || !!(await app.vault.get(a.credential)));
    return output(
      app,
      {
        ...accountView(app).find(x => x.id === a.id),
        credentialAvailable: present,
        note: 'Stored validation is historical; providers test checks connectivity now.',
      },
      !!options.json,
    );
  }
  if (action === 'logout') {
    await app.accounts.logout(account().id, true);
    return output(
      app,
      'Logged out locally. Revoke API keys in the provider console; environment values are not deleted from your shell.',
    );
  }
  if (action === 'migrate-vault') {
    return await handleMigrateVaultCommand(app, options);
  }
  fail();
}

export async function handleAccountsCommand(
  app: Application,
  action: string | undefined,
  argument: string | undefined,
  options: CliOptions,
): Promise<void> {
  if (action === 'list') return output(app, accountView(app), !!options.json);
  if (action === 'use') {
    return output(app, {active: app.accounts.use(argument ?? str(options, 'account') ?? fail()).id}, !!options.json);
  }
  if (action === 'remove') {
    await app.accounts.logout(argument ?? str(options, 'account') ?? fail(), true);
    return output(app, 'Account removed; local credentials deleted. Remote keys require console revocation.');
  }
  if (action === 'rename') {
    app.accounts.rename(argument ?? fail(), str(options, 'alias') ?? fail());
    return output(app, 'Account renamed.');
  }
  fail();
}
