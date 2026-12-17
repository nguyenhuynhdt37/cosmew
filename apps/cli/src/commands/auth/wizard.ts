import {CosmewError, modelIdSchema, type Account, type Provider} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import type {Application} from '../../bootstrap/startup';
import type {ChatInput} from '../../shared/input';
import {
  chooseWizardOption,
  connectQuickGateway,
  promptAdvancedCustomProvider,
  type WizardPrint,
} from './custom-gateway';
import {loginOAuth, uniqueAccountAlias} from './login';

async function selectWizardProvider(
  app: Application,
  input: ChatInput,
  print: WizardPrint,
  signal: AbortSignal,
  project: string | undefined,
  existing: Account | undefined,
): Promise<{kind: 'quick-connected'; account: Account} | {kind: 'provider'; provider: Provider}> {
  if (existing) return {kind: 'provider', provider: app.registry.get(existing.providerId)};
  const available = app.integrations.list().map(i => i.provider);
  const id = await chooseWizardOption(
    input,
    print,
    'Provider',
    [...available, {id: '@custom', aliases: ['custom'], name: 'Gateway riêng / 9Router (URL + model)'}],
    '1',
  );
  if (id !== '@custom') {
    const provider = app.registry.list().find(p => p.id === id) ?? app.registry.add(available.find(p => p.id === id)!);
    return {kind: 'provider', provider};
  }
  const first = await input.ask('Base URL (vd: https://gateway.example/v1; nhập ID để cấu hình nâng cao)');
  if (/^https?:\/\//i.test(first)) {
    return {kind: 'quick-connected', account: await connectQuickGateway(app, input, print, first, signal, project)};
  }
  return {kind: 'provider', provider: await promptAdvancedCustomProvider(app, input, print, first)};
}

interface ConnectAccountByMethodOptions {
  app: Application;
  input: ChatInput;
  print: WizardPrint;
  provider: Provider;
  alias: string;
  method: string;
  manualModel: string | undefined;
  signal: AbortSignal;
  existing: Account | undefined;
}

async function connectAccountByMethod(options: ConnectAccountByMethodOptions): Promise<Account> {
  const {app, input, print, provider, alias, method, manualModel, signal, existing} = options;
  if (provider.auth === 'oauth') return loginOAuth(app, provider, alias, signal, existing);
  const client = app.createCosmewClient();
  if (method === 'openrouter-oauth') {
    const challenge = await client.beginProviderAuth(provider.id);
    try {
      print('Mở URL và dán mã xác nhận:');
      print(challenge.authorizationURL);
      const code = await input.secret();
      return await client.connectAccount(
        {
          providerId: provider.id,
          alias,
          credential: {kind: 'keyring', key: crypto.randomUUID()},
          authChallengeId: challenge.id,
          authorizationCode: code,
          reauthenticateAccountId: existing?.id,
          manualModelId: manualModel,
        },
        signal,
      );
    } finally {
      await client.cancelProviderAuth(challenge.id);
    }
  }
  const credential =
    method === 'none'
      ? {kind: 'none' as const}
      : method === 'env'
        ? {kind: 'env' as const, name: await input.ask('Tên biến môi trường (không nhập giá trị key)')}
        : {kind: 'keyring' as const, key: crypto.randomUUID()};
  const secret = method === 'keyring' ? await input.secret() : undefined;
  signal.throwIfAborted();
  return client.connectAccount(
    {
      providerId: provider.id,
      alias,
      credential,
      secret,
      manualModelId: manualModel,
      reauthenticateAccountId: existing?.id,
    },
    signal,
  );
}

async function authenticateWizardProvider(
  app: Application,
  input: ChatInput,
  print: WizardPrint,
  initialProvider: Provider,
  signal: AbortSignal,
  existing: Account | undefined,
): Promise<{account: Account; provider: Provider; manualModel?: string}> {
  let provider = initialProvider;
  const integration = app.integrations.list().find(i => (i.providerIds ?? [i.provider.id]).includes(provider.id));
  if (integration?.modelsDev) {
    print(`Your key is sent only to ${provider.baseURL}`);
    const env = integration.modelsDev.env.map(name => `$${name}`).join(' or ');
    if (env) print(`or use ${env}`);
  }
  // Các gateway do người dùng tự cấu hình không thuộc danh mục tích hợp; fallback sang lựa chọn API-key/none thông thường.
  const methods: {id: string; name: string; providerId?: string}[] =
    integration?.methods ??
    (provider.auth === 'api-key'
      ? [{id: 'api-key', name: 'API key'}]
      : [{id: 'none', name: 'Không cần key (local/public)'}]);
  const method =
    provider.auth !== 'api-key'
      ? 'none'
      : await chooseWizardOption(
          input,
          print,
          'Cách đăng nhập',
          methods.map(m => ({id: m.id === 'api-key' ? 'keyring' : m.id, name: m.name})),
          methods[0]?.id === 'api-key' ? 'keyring' : methods[0]?.id,
        );
  const selected = methods.find(m => m.id === (method === 'keyring' ? 'api-key' : method));
  if (selected?.providerId && selected.providerId !== provider.id) {
    provider =
      app.registry.list().find(p => p.id === selected.providerId) ??
      app.registry.add(app.integrations.get(selected.providerId).provider);
  }
  const alias = uniqueAccountAlias(app, provider.id, undefined, existing);
  const manualModel =
    provider.catalog === 'manual' && provider.auth !== 'oauth'
      ? modelIdSchema.parse(await input.ask('Model ID', existing?.defaultModel))
      : undefined;
  const account = await connectAccountByMethod({
    app,
    input,
    print,
    provider,
    alias,
    method,
    manualModel,
    signal,
    existing,
  });
  return {account, provider, manualModel};
}

interface FinalizeWizardSelectionOptions {
  app: Application;
  input: ChatInput;
  print: WizardPrint;
  account: Account;
  provider: Provider;
  manualModel: string | undefined;
  reuse: boolean;
  validate: (account: Account) => Promise<unknown>;
  signal: AbortSignal;
  project?: string;
}

async function finalizeWizardSelection(options: FinalizeWizardSelectionOptions): Promise<Account> {
  const {app, input, print, account, provider, manualModel, reuse, validate, signal, project} = options;
  if (manualModel) {
    app.catalog(account).manual(manualModel);
    // Bước kiểm tra phải dùng model thủ công vừa chọn thay vì mặc định cũ của tài khoản.
    app.router.select(
      account,
      app
        .catalog(account)
        .cached()
        .find(m => m.id === manualModel)!,
      project,
    );
  }
  if (reuse) {
    print('Đang kiểm tra kết nối…');
    await validate(app.accounts.get(account.id));
  }
  signal.throwIfAborted();
  const refreshed = app.accounts.get(account.id);
  const models = app.catalog(refreshed).cached();
  if (!models.length) throw new CosmewError('NOT_FOUND');
  const defaultModel = models.find(m => m.id === refreshed.defaultModel)?.id ?? models[0]!.id;
  const selected =
    manualModel ??
    (await chooseWizardOption(
      input,
      print,
      'Model',
      models.map(m => ({id: m.id, name: `${m.name} · ${m.id}`})),
      defaultModel,
    ));
  app.router.select(
    refreshed,
    models.find(m => m.id === selected)!,
    project,
  );
  print(`Đã đăng nhập ${refreshed.alias} · ${provider.name} · ${selected}. Bạn có thể chat ngay.`);
  return refreshed;
}

export async function loginWizard(
  app: Application,
  input: ChatInput,
  signal: AbortSignal,
  validate: (account: Account) => Promise<unknown>,
  project?: string,
  accountId?: string,
): Promise<Account> {
  const print: WizardPrint = text => process.stdout.write(terminalText(app.redactor.text(text)) + '\n');
  print('Đăng nhập — chọn hãng rồi chọn cách đăng nhập. /cancel để hủy.');
  const existing = accountId ? app.accounts.get(accountId) : undefined;
  const picked = await selectWizardProvider(app, input, print, signal, project, existing);
  if (picked.kind === 'quick-connected') return picked.account;

  const reuse = !!existing && existing.status !== 'logged-out';
  const authResult = reuse
    ? {account: existing, provider: picked.provider, manualModel: undefined}
    : await authenticateWizardProvider(app, input, print, picked.provider, signal, existing);

  // Mọi bước sau connectAccount vẫn có thể lỗi (danh mục rỗng hoặc ghi lựa chọn thất bại): dọn sạch tài khoản mới tạo.
  try {
    return await finalizeWizardSelection({
      app,
      input,
      print,
      account: authResult.account,
      provider: authResult.provider,
      manualModel: authResult.manualModel,
      reuse,
      validate,
      signal,
      project,
    });
  } catch (error) {
    if (!reuse) await app.accounts.logout(authResult.account.id, !existing);
    throw error;
  }
}
