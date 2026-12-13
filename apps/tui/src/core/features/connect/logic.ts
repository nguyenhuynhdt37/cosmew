import {FutrynError, modelIdSchema, type Account, type Integration, type Provider} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import type {PickerItem} from '../../ui/list-picker-types';
import type {ConnectProviderState, CustomProtocol} from './types';

/** Popular built-in provider ordering (inspired by OpenCode's INTEGRATION_PRIORITY). */
export const POPULAR_PROVIDER_PRIORITY: Readonly<Record<string, number>> = {
  openai: 0,
  anthropic: 1,
  gemini: 2,
  openrouter: 3,
  deepseek: 4,
  xai: 5,
  ollama: 6,
};

export const DEFAULT_ENV_KEYS: Readonly<Record<string, string>> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  xai: 'XAI_API_KEY',
};

/** Protocols supported by `@cosmew/models` for the custom provider wizard. */
export const CUSTOM_PROTOCOL_OPTIONS: readonly {id: CustomProtocol; label: string; description: string}[] = [
  {id: 'chat', label: 'OpenAI chat completions', description: 'POST /chat/completions'},
  {id: 'responses', label: 'OpenAI responses', description: 'POST /responses'},
  {id: 'anthropic', label: 'Anthropic messages', description: 'POST /messages'},
];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Environment variable NAME (not value) accepted for env-reference credentials. */
export const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,99}$/;
/** Custom provider IDs (slugs for `[model_providers.<id>]`). */
export const PROVIDER_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

export function validateCustomDisplayName(raw: string): string | undefined {
  const name = raw.trim();
  if (!name || name.length > 100 || /[\x00-\x1f\x7f]/.test(name)) {
    return 'Enter a valid display name (1–100 characters).';
  }
  return undefined;
}

export function validateCustomProviderId(
  raw: string,
  editingId: string | undefined,
  takenIds: Iterable<string>,
): string | undefined {
  const id = raw.trim();
  if (!PROVIDER_ID.test(id)) {
    return 'Provider ID must start with a letter/digit and use only letters, digits, ., _, or -.';
  }
  if (id !== editingId) {
    for (const taken of takenIds) {
      if (taken === id) return `Provider ID "${id}" already exists. Choose another slug.`;
    }
  }
  return undefined;
}

export function validateEnvVarName(raw: string, custom = false): string | undefined {
  if (ENV_NAME.test(raw.trim())) return undefined;
  return custom
    ? 'Enter an environment variable NAME (e.g. MY_GATEWAY_API_KEY), not the key value.'
    : 'Enter the environment variable NAME (e.g. OPENAI_API_KEY), not its value.';
}

export function validateAccountAlias(raw: string): string | undefined {
  const alias = raw.trim();
  if (!alias || alias.length > 100 || /[\x00-\x1f\x7f]/.test(alias)) {
    return 'Enter a valid account alias (1–100 characters).';
  }
  return undefined;
}

export function defaultEnvKeyForProvider(providerId?: string, provider?: Provider): string {
  if (provider?.envKey) return provider.envKey;
  return providerId ? (DEFAULT_ENV_KEYS[providerId] ?? '') : '';
}

/** Generate a clean `[model_providers.<id>]` slug from a human display name. */
export function slugifyProviderId(displayName: string): string {
  const slug = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 64);
  if (!slug || !/^[a-z0-9]/.test(slug)) return slug ? `custom-${slug}` : '';
  return slug;
}

/** Validate a custom provider base URL (HTTPS required; HTTP allowed only for loopback hosts). */
export function validateCustomProviderURL(raw: string): {ok: true; url: string} | {ok: false; message: string} {
  const trimmed = raw.trim();
  if (!trimmed) return {ok: false, message: 'Base URL is required.'};
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return {ok: false, message: 'Base URL contains invalid control characters.'};
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return {ok: false, message: 'Enter a valid URL (e.g. https://api.example.com/v1).'};
  }
  if (url.username || url.password) {
    return {ok: false, message: 'Base URL must not contain embedded credentials.'};
  }
  if (/[?#]/.test(url.href)) {
    return {ok: false, message: 'Base URL must not contain a query string or fragment.'};
  }
  const isLoopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol === 'https:') {
    return {ok: true, url: url.href.replace(/\/$/, '')};
  }
  if (url.protocol === 'http:' && isLoopback) {
    return {ok: true, url: url.href.replace(/\/$/, '')};
  }
  if (url.protocol === 'http:') {
    return {ok: false, message: 'HTTPS is required; plain HTTP is allowed only for localhost / 127.0.0.1 / [::1].'};
  }
  return {ok: false, message: `Unsupported URL scheme "${url.protocol}". Use https:// (or http:// for localhost).`};
}

/** Backwards-compatible boolean helper used by tests and validators. */
export function isValidCustomBaseURL(raw: string): boolean {
  return validateCustomProviderURL(raw).ok;
}

/** Parse comma/whitespace/newline-separated manual model IDs and validate each one. */
export function parseManualModelIds(raw: string): {ok: true; models: string[]} | {ok: false; message: string} {
  const tokens = raw
    .split(/[,\n]+/)
    .map(part => part.trim())
    .filter(Boolean);
  if (!tokens.length) return {ok: false, message: 'Enter at least one model ID.'};
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (!modelIdSchema.safeParse(token).success) {
      return {ok: false, message: `Invalid model ID: "${token.slice(0, 40)}".`};
    }
    if (!seen.has(token)) {
      seen.add(token);
      unique.push(token);
    }
  }
  if (unique.length > 500) return {ok: false, message: 'At most 500 model IDs are supported.'};
  return {ok: true, models: unique};
}

export function filterIntegrations(integrations: Integration[], query: string): Integration[] {
  const q = query.trim().toLowerCase();
  if (!q) return integrations;
  return integrations.filter(i =>
    `${i.provider.name} ${i.provider.id} ${i.provider.baseURL} ${i.providerIds?.join(' ') ?? ''} ${i.methods.map(m => m.name).join(' ')}`
      .toLowerCase()
      .includes(q),
  );
}

export function connectedAccountsForIntegration(integration: Integration, accounts: Account[]): Account[] {
  const ids = new Set(integration.providerIds ?? [integration.provider.id]);
  return accounts.filter(a => ids.has(a.providerId) && a.status !== 'logged-out' && a.status !== 'invalid');
}

export function connectionChoices(
  state: ConnectProviderState,
  integrations: Integration[],
  accounts: Account[],
  activeAccountId?: string | null,
  vi = false,
): PickerItem[] {
  const integration = integrations.find(i => (i.providerIds ?? [i.provider.id]).includes(state.providerId!));
  const nameOf = (id: string) =>
    integrations.find(i => (i.providerIds ?? [i.provider.id]).includes(id))?.provider.name ?? id;

  switch (state.step) {
    case 'provider': {
      const sorted = [...filterIntegrations(integrations, state.query)].sort((a, b) => {
        const aPop = POPULAR_PROVIDER_PRIORITY[a.provider.id];
        const bPop = POPULAR_PROVIDER_PRIORITY[b.provider.id];
        const aCustom = a.provider.source === 'config' ? 1 : 0;
        const bCustom = b.provider.source === 'config' ? 1 : 0;
        if (aPop !== undefined && bPop !== undefined) return aPop - bPop;
        if (aPop !== undefined) return -1;
        if (bPop !== undefined) return 1;
        if (aCustom !== bCustom) return aCustom - bCustom;
        return a.provider.name.localeCompare(b.provider.name);
      });
      const popularItems: PickerItem[] = [];
      const catalogItems: PickerItem[] = [];
      const otherItems: PickerItem[] = [];
      const customItems: PickerItem[] = [];
      for (const item of sorted) {
        const linked = connectedAccountsForIntegration(item, accounts);
        const connected = linked.length > 0;
        const group = item.modelsDev
          ? 'More providers (models.dev)'
          : item.provider.id in POPULAR_PROVIDER_PRIORITY
            ? 'Popular'
            : item.provider.source === 'config'
              ? 'Custom'
              : 'Other';
        const connectedLabel = vi ? 'Đã kết nối' : 'Connected';
        const linkedText = linked.length > 1 ? `${connectedLabel} (${linked.length})` : connectedLabel;
        const modelCountText = item.modelsDev
          ? `${item.modelsDev.modelCount} ${vi ? 'mô hình' : item.modelsDev.modelCount === 1 ? 'model' : 'models'}`
          : undefined;
        const description = connected
          ? modelCountText
            ? `${linkedText} · ${modelCountText}`
            : linkedText
          : (modelCountText ?? (item.provider.source === 'config' ? item.provider.baseURL : undefined));
        const pickerItem: PickerItem = {
          id: item.provider.id,
          label: connected ? `✓ ${item.provider.name}` : item.provider.name,
          description,
          descriptionTone: connected ? 'success' : 'dim',
          keywords: `${item.provider.id} ${item.provider.baseURL} ${item.providerIds?.join(' ') ?? ''} ${item.methods.map(m => m.name).join(' ')} ${connected ? 'connected' : ''}`,
          group: vi
            ? {
                'More providers (models.dev)': 'Nhà cung cấp khác (models.dev)',
                Popular: 'Phổ biến',
                Custom: 'Tùy chỉnh',
                Other: 'Khác',
              }[group]
            : group,
        };
        if (group === 'Popular') popularItems.push(pickerItem);
        else if (item.modelsDev) catalogItems.push(pickerItem);
        else if (group === 'Custom') customItems.push(pickerItem);
        else otherItems.push(pickerItem);
      }
      customItems.push({
        id: '__custom',
        label: vi ? 'Nhà cung cấp tùy chỉnh (tương thích OpenAI)' : 'Custom provider (OpenAI-compatible)',
        description: vi
          ? 'Thêm điểm cuối OpenAI Chat/Responses hoặc Anthropic'
          : 'Add OpenAI chat/responses or Anthropic endpoint',
        keywords: 'custom openai anthropic gateway endpoint litellm 9router vllm local',
        group: vi ? 'Tùy chỉnh' : 'Custom',
      });
      return [...popularItems, ...catalogItems, ...otherItems, ...customItems];
    }

    case 'method': {
      const account = state.accountId ? accounts.find(a => a.id === state.accountId) : undefined;
      const methods = (integration?.methods ?? [])
        .filter(m => !account || !m.providerId || m.providerId === account.providerId)
        .map<PickerItem>(m => {
          const translated = vi && Object.hasOwn(AUTH_METHOD_VI, m.name) ? AUTH_METHOD_VI[m.name] : undefined;
          return {
            id: m.id,
            label: translated?.label ?? m.name,
            description:
              m.available === false
                ? (m.diagnostic ?? (vi ? 'Không khả dụng' : 'Unavailable'))
                : (translated?.description ?? m.description),
            disabled: m.available === false,
          };
        });
      const items: PickerItem[] = [...methods];
      if (!state.accountId && integration) {
        const linked = connectedAccountsForIntegration(integration, accounts);
        if (linked.length > 0) {
          items.push({
            id: '__manage-accounts',
            label: `${vi ? 'Quản lý tài khoản đã kết nối' : 'Manage connected accounts'} (${linked.length})`,
            description: vi ? 'Đổi tên, kết nối lại hoặc đăng xuất' : 'Rename, reconnect, or sign out',
            group: vi ? 'Quản lý' : 'Manage',
          });
        }
        if (integration.provider.source === 'config') {
          if (CUSTOM_PROTOCOL_OPTIONS.some(option => option.id === integration.provider.protocol)) {
            items.push({
              id: '__edit-custom',
              label: vi ? 'Sửa nhà cung cấp tùy chỉnh' : 'Edit custom provider',
              description: integration.provider.baseURL,
              group: vi ? 'Nhà cung cấp tùy chỉnh' : 'Custom provider',
            });
          }
          items.push({
            id: '__remove-custom',
            label: vi ? 'Xóa nhà cung cấp tùy chỉnh' : 'Remove custom provider',
            description: vi
              ? 'Xóa khỏi ~/.cosmew/config.toml và đăng xuất'
              : 'Delete from ~/.cosmew/config.toml and sign out',
            group: vi ? 'Nhà cung cấp tùy chỉnh' : 'Custom provider',
          });
        }
      }
      return items;
    }

    case 'custom-protocol':
      return CUSTOM_PROTOCOL_OPTIONS.map(option => ({
        id: option.id,
        label: option.label,
        description: option.description,
        current: state.custom.protocol === option.id,
      }));

    case 'custom-auth':
      return [
        {
          id: 'api-key',
          label: vi ? 'Khóa API (kho khóa hệ điều hành)' : 'API key (OS keyring)',
          description: vi
            ? 'Dán hoặc nhập khóa. Khóa chỉ được lưu trong kho khóa hệ điều hành.'
            : 'Paste or type key; stored only in the OS keyring',
          current: state.custom.authChoice === 'api-key',
        },
        {
          id: 'env',
          label: vi ? 'Biến môi trường' : 'Environment variable',
          description: vi ? 'Chỉ lưu tên biến môi trường' : 'Reference an env var name (never writes the secret)',
          current: state.custom.authChoice === 'env',
        },
        {
          id: 'none',
          label: vi ? 'Không xác thực' : 'No authentication',
          description: vi
            ? 'Cổng công khai hoặc cổng cục bộ không yêu cầu xác thực'
            : 'Public or local loopback gateway without auth',
          current: state.custom.authChoice === 'none',
        },
      ];

    case 'custom-models-mode':
      return [
        {
          id: 'fetch',
          label: `${vi ? 'Tải danh sách mô hình qua GET' : 'Fetch models from GET'} ${state.custom.baseURL || '{base}'}/models`,
          description: vi ? 'Tìm mô hình không phát sinh phí' : 'Non-billable model discovery',
        },
        {
          id: 'manual',
          label: vi ? 'Nhập ID mô hình thủ công' : 'Enter model IDs manually',
          description: vi
            ? 'Nhập một hoặc nhiều ID mô hình, cách nhau bằng dấu phẩy'
            : 'Specify one or more comma-separated model IDs',
        },
      ];

    case 'confirm-remove-provider':
      return [
        {id: 'cancel', label: vi ? 'Hủy' : 'Cancel'},
        {
          id: 'confirm',
          label: `${vi ? 'Xóa' : 'Remove'} ${state.providerLabel ?? state.providerId ?? (vi ? 'nhà cung cấp tùy chỉnh' : 'custom provider')}`,
        },
      ];

    case 'done':
      return [
        {
          id: 'models',
          label: vi ? 'Chọn mô hình' : 'Choose model',
          description: vi ? 'Mở bộ chọn /model' : 'Open /model picker',
        },
        {id: 'providers', label: vi ? 'Kết nối nhà cung cấp khác' : 'Connect another provider'},
        {id: 'close', label: vi ? 'Xong' : 'Done'},
      ];

    case 'accounts':
      return accounts
        .filter(a => !state.providerId || (integration?.providerIds ?? [state.providerId]).includes(a.providerId))
        .filter(a =>
          `${a.alias} ${a.providerId} ${nameOf(a.providerId)}`.toLowerCase().includes(state.query.toLowerCase()),
        )
        .map(a => ({
          id: a.id,
          current: a.id === activeAccountId,
          label: a.alias,
          description: `${nameOf(a.providerId)} · ${a.status === 'logged-out' ? (vi ? 'Đã đăng xuất' : 'Signed out') : a.status}`,
        }));

    case 'actions': {
      const account = state.accountId ? accounts.find(a => a.id === state.accountId) : undefined;
      const loggedOut = account?.status === 'logged-out';
      return [
        {
          id: 'use',
          label: vi ? 'Dùng tài khoản này / Chọn mô hình' : 'Use this account / Choose model',
          description: loggedOut
            ? vi
              ? 'Hãy đăng nhập hoặc kết nối lại trước'
              : 'Sign in or reconnect first'
            : vi
              ? 'Dùng tài khoản này rồi chọn mô hình'
              : 'Select this account and choose a model',
          disabled: loggedOut,
        },
        {id: 'rename', label: vi ? 'Đổi tên tài khoản' : 'Rename account'},
        {id: 'reconnect', label: vi ? 'Kết nối lại / Thay thông tin xác thực' : 'Reconnect / replace credential'},
        {id: 'add', label: vi ? 'Thêm tài khoản khác' : 'Add another account'},
        {
          id: 'logout',
          label: vi ? 'Đăng xuất và xóa thông tin xác thực trên máy' : 'Sign out · delete local credential',
        },
        {
          id: 'remove',
          label: vi ? 'Xóa tài khoản và thông tin xác thực trên máy' : 'Remove account and local credential',
        },
      ];
    }

    case 'confirm':
      return [
        {id: 'cancel', label: vi ? 'Hủy' : 'Cancel'},
        {
          id: 'confirm',
          label:
            state.pendingAction === 'remove'
              ? vi
                ? 'Xóa tài khoản'
                : 'Remove account'
              : vi
                ? 'Đăng xuất'
                : 'Sign out',
        },
      ];

    default:
      return [];
  }
}

/** Built-in labels from the provider registry. Provider-supplied copy stays as received. */
const AUTH_METHOD_VI: Readonly<Record<string, {label: string; description: string}>> = {
  'Sign in with ChatGPT': {
    label: 'Đăng nhập bằng ChatGPT',
    description:
      'Đăng nhập trong trình duyệt. Cosmew chạy tác nhân và công cụ. Token được lưu trong kho khóa hệ điều hành.',
  },
  'No authentication': {
    label: 'Không xác thực',
    description: 'Dùng với điểm cuối công khai hoặc cục bộ được khai báo rõ ràng.',
  },
  'Token command': {
    label: 'Lệnh lấy token',
    description: 'Token Bearer lấy từ lệnh trong cấu hình máy. Cosmew không lưu token.',
  },
  'AWS Credentials (IAM / SigV4)': {
    label: 'Thông tin xác thực AWS (IAM / SigV4)',
    description:
      'Ký yêu cầu Bedrock bằng AWS SigV4 với AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY hoặc ~/.aws/credentials.',
  },
  'Google Cloud ADC / Service Account': {
    label: 'Google Cloud ADC / Tài khoản dịch vụ',
    description: 'Lấy token OAuth2 Bearer từ GOOGLE_APPLICATION_CREDENTIALS, credential_file hoặc gcloud ADC.',
  },
  'API key': {
    label: 'Khóa API',
    description: 'Lưu an toàn trong kho khóa của hệ điều hành.',
  },
  'Environment variable': {
    label: 'Biến môi trường',
    description: 'Dùng biến môi trường có sẵn.',
  },
  'OpenRouter OAuth (PKCE)': {
    label: 'OpenRouter OAuth (PKCE)',
    description: 'Cấp quyền trong trình duyệt rồi dán mã dùng một lần. Sử dụng tín dụng API OpenRouter.',
  },
};

const SUBSCRIPTION_HINTS = (name: string): Record<string, string> => ({
  AUTH: `${name} sign-in could not be verified. Try signing in again.`,
  FORBIDDEN: `${name} signed in, but subscription access was denied. Check your plan or organization policy.`,
  STORAGE: 'Secure sign-in storage is unavailable. Unlock the OS keyring and retry.',
  INVALID_INPUT:
    'This sign-in may already belong to another profile. Use the existing profile or sign in with a different account.',
  POLICY: 'This account is busy or changed. Cancel the active request and retry.',
  TRANSPORT: `${name} could not be reached. Check the network and retry.`,
});

const PROVIDER_HINTS: Record<string, string> = {
  AUTH: 'Credential rejected or missing. Reconnect with a valid API key or environment variable.',
  FORBIDDEN: 'Access denied. Check API entitlement, billing and endpoint permissions.',
  STORAGE:
    'OS keyring unavailable or storage failed. Unlock the keyring or choose an environment reference. Retry /logout if cleanup failed.',
  TRANSPORT: 'Endpoint unreachable. Check base URL, network and server availability.',
  TIMEOUT: 'Endpoint timed out. Check the server and retry.',
  CANCELLED: 'Authentication cancelled; new credentials removed.',
  POLICY: 'Policy denied the endpoint or account. Use HTTPS or explicit loopback HTTP.',
  NOT_FOUND: 'Endpoint or model list not found. Check the URL or enter model IDs manually.',
  RATE_LIMIT: 'Provider rate limited this request. Wait and retry.',
  INVALID_INPUT: 'Check the fields and use a unique provider/account name.',
};

/** Redacted, actionable text for a provider failure; never includes response bodies or secrets. */
export function describeProviderError(client: CosmewClient, error: unknown, providerId: string | undefined): string {
  const code = error instanceof FutrynError ? error.code : 'INVALID_INPUT';
  const provider =
    client.listProviders().find(p => p.id === providerId) ??
    client.listIntegrations().find(i => i.provider.id === providerId)?.provider;
  if (provider?.auth === 'oauth') {
    const hint = SUBSCRIPTION_HINTS(provider.name)[code];
    if (hint) return `${code}: ${hint}`;
  }
  return `${code}: ${PROVIDER_HINTS[code] ?? 'Provider response was invalid. Check API protocol and model discovery settings.'}`;
}

/** Mask the middle API-key segment of a pasted `URL | API_KEY | MODEL` line on screen. */
export function maskQuickProviderDraft(value: string): string {
  const parts = value.split('|');
  if (parts.length < 2) return value;
  const rawKey = parts[1]!;
  const trimmedKey = rawKey.trim();
  const maskedKey = trimmedKey ? ` ${'•'.repeat(Math.min(16, Array.from(trimmedKey).length))} ` : rawKey;
  return [parts[0], maskedKey, ...parts.slice(2)].join('|');
}

/** `Name=Value; Name2=$ENV_VAR` → static and environment-backed headers; a string is an error message. */
export function parseHeaderDraft(
  draft: string,
): {httpHeaders?: Record<string, string>; envHttpHeaders?: Record<string, string>} | string {
  const httpHeaders: Record<string, string> = {};
  const envHttpHeaders: Record<string, string> = {};
  for (const part of draft
    .split(';')
    .map(item => item.trim())
    .filter(Boolean)) {
    const at = part.indexOf('=');
    if (at <= 0) return 'Invalid header: expected Name=Value or Name=$ENV_VAR.';
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (value.startsWith('$')) envHttpHeaders[name] = value.slice(1);
    else httpHeaders[name] = value;
  }
  return {
    ...(Object.keys(httpHeaders).length ? {httpHeaders} : {}),
    ...(Object.keys(envHttpHeaders).length ? {envHttpHeaders} : {}),
  };
}
