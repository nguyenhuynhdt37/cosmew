import {
  FutrynError,
  providerSchema,
  type AuthMethod,
  type Integration,
  type Provider,
  type SettingsStore,
} from '@cosmew/contracts';
import {modelsDevProviders} from '../models-dev-providers';
import {providerPresets} from './provider-presets';

export {providerPresets, reservedProviderIds} from './provider-presets';

const presetsById = new Map(providerPresets.map(p => [p.id, p]));
const catalogIntegrations = new Map(
  modelsDevProviders.map(({id, name, protocol, baseURL, modelCount, env}) => {
    const provider: Provider = {
      id,
      name,
      protocol,
      baseURL,
      auth: 'api-key',
      catalog: protocol === 'anthropic' ? 'anthropic' : 'openai',
      metadataVersion: 1,
      timeoutMs: 60000,
    };
    return [id, {provider, metadata: {modelCount, env}}] as const;
  }),
);

type VersionedSettingsStore = SettingsStore & {cacheKey?: () => string};

export class ProviderRegistry {
  private cached?: {key: string | undefined; list: Provider[]; byId: Map<string, Provider>};
  constructor(private readonly store: SettingsStore) {}
  private storeKey(): string | undefined {
    return (this.store as VersionedSettingsStore).cacheKey?.();
  }
  private invalidate(): void {
    this.cached = undefined;
  }
  list(): Provider[] {
    const key = this.storeKey();
    if (this.cached && (key === undefined || this.cached.key === key)) return this.cached.list;
    const list = this.store.read().providers;
    this.cached = {key, list, byId: new Map(list.map(p => [p.id, p]))};
    return list;
  }
  get(id: string): Provider {
    this.list();
    const p = this.cached!.byId.get(id);
    if (!p) throw new FutrynError('NOT_FOUND');
    return p;
  }
  add(input: unknown): Provider {
    let p: Provider;
    try {
      p = providerSchema.parse(input);
    } catch {
      throw new FutrynError('INVALID_INPUT');
    }
    this.store.update(s => {
      if (s.providers.some(x => x.id === p.id)) throw new FutrynError('INVALID_INPUT');
      s.providers.push(p);
    });
    this.invalidate();
    return p;
  }
  update(previousId: string, input: unknown): Provider {
    this.get(previousId);
    let p: Provider;
    try {
      p = providerSchema.parse(input);
    } catch {
      throw new FutrynError('INVALID_INPUT');
    }
    this.store.update(s => {
      if (p.id !== previousId && s.providers.some(x => x.id === p.id)) throw new FutrynError('INVALID_INPUT');
      const index = s.providers.findIndex(x => x.id === previousId);
      if (index < 0) throw new FutrynError('NOT_FOUND');
      s.providers[index] = p;
      if (p.id !== previousId) {
        for (const account of s.accounts) {
          if (account.providerId === previousId) account.providerId = p.id;
        }
      }
    });
    this.invalidate();
    return p;
  }
  remove(id: string): void {
    this.get(id);
    this.store.update(s => {
      if (s.accounts.some(a => a.providerId === id)) throw new FutrynError('POLICY');
      s.providers = s.providers.filter(p => p.id !== id);
    });
    this.invalidate();
  }
}

/**
 * Đăng ký phương thức thuộc quyền sở hữu của composition root. Host plugin sau này chỉ được nhận
 * registrar giới hạn theo provider, không bao giờ nhận SettingsStore hay CredentialVault. Sổ đăng ký
 * metadata này không kích hoạt tải plugin hay xác thực ủy quyền.
 */
export class AuthMethodRegistry {
  methods(provider: Provider): AuthMethod[] {
    if (provider.auth === 'oauth')
      return [
        {
          id: 'oauth-browser',
          name: 'Sign in with ChatGPT',
          description: 'Browser sign-in; Cosmew runs the agent and tools. Tokens stay in the OS keyring.',
          autoComplete: true,
        },
      ];
    const methods: AuthMethod[] =
      provider.auth === 'none'
        ? [{id: 'none', name: 'No authentication', description: 'For explicitly configured local or public endpoints.'}]
        : provider.auth === 'command'
          ? [
              {
                id: 'none',
                name: 'Token command',
                description: 'The bearer token comes from the command set in your host config; nothing is stored.',
              },
            ]
          : provider.auth === 'aws-sigv4'
            ? [
                {
                  id: 'none',
                  name: 'AWS Credentials (IAM / SigV4)',
                  description:
                    'Signs Bedrock requests with AWS SigV4 using AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY or ~/.aws/credentials.',
                },
              ]
            : provider.auth === 'google-adc'
              ? [
                  {
                    id: 'none',
                    name: 'Google Cloud ADC / Service Account',
                    description:
                      'Exchanges GOOGLE_APPLICATION_CREDENTIALS, configured credential_file, or gcloud ADC for OAuth2 Bearer tokens.',
                  },
                ]
              : [
                  {id: 'api-key', name: 'API key', description: 'Store securely in the operating system keyring.'},
                  {
                    id: 'env',
                    name: 'Environment variable',
                    description: 'Use an existing environment variable.',
                    advanced: true,
                  },
                ];
    if (
      provider.id === 'openrouter' &&
      provider.baseURL === 'https://openrouter.ai/api/v1' &&
      provider.protocol === 'chat' &&
      provider.auth === 'api-key'
    ) {
      methods.push({
        id: 'openrouter-oauth',
        name: 'OpenRouter OAuth (PKCE)',
        description: 'Authorize in your browser, then paste the one-time code. Uses your OpenRouter API credits.',
      });
    }
    return methods;
  }
}

export class IntegrationRegistry {
  constructor(
    private readonly providers: ProviderRegistry,
    private readonly auth = new AuthMethodRegistry(),
  ) {}
  private sources(): Map<string, Provider> {
    const merged = new Map(presetsById);
    for (const p of this.providers.list()) merged.set(p.id, p);
    for (const [id, {provider}] of catalogIntegrations) {
      if (!merged.has(id)) merged.set(id, provider);
    }
    return merged;
  }
  get(id: string): Integration {
    const provider =
      this.providers.list().find(p => p.id === id) ?? presetsById.get(id) ?? catalogIntegrations.get(id)?.provider;
    if (!provider) throw new FutrynError('NOT_FOUND');
    return this.describe(provider);
  }
  private describe(provider: Provider): Integration {
    const bundled = catalogIntegrations.get(provider.id);
    // Sau khi kết nối, provider đã lưu giữ nguyên endpoint ngay cả khi snapshot tương lai thay đổi nó.
    const modelsDev =
      bundled && (bundled.provider === provider || Bun.deepEquals(bundled.provider, provider))
        ? bundled.metadata
        : undefined;
    return {
      provider: modelsDev ? {...provider} : provider,
      providerIds: [provider.id],
      methods: this.auth.methods(provider).map(method => ({...method, providerId: provider.id})),
      notice:
        provider.id === 'anthropic' ? 'Claude subscription sign-in requires Anthropic approval. Use API key.' : '',
      ...(modelsDev ? {modelsDev: {...modelsDev, env: [...modelsDev.env]}} : {}),
    };
  }
  list(): Integration[] {
    const groups = new Map<string, Integration>();
    for (const provider of this.sources().values()) {
      const source = this.describe(provider);
      const groupId = provider.family ?? provider.id;
      const group = groups.get(groupId);
      if (group) {
        group.providerIds!.push(provider.id);
        group.methods.push(...source.methods);
      } else groups.set(groupId, {...source, providerIds: [provider.id]});
    }
    return [...groups.values()].map(group => ({
      ...group,
      methods: group.methods.toSorted(
        (a, b) => Number(!a.autoComplete) - Number(!b.autoComplete) || Number(!!a.advanced) - Number(!!b.advanced),
      ),
    }));
  }
}

export {ModelRouter as ModelSelector} from './router';
