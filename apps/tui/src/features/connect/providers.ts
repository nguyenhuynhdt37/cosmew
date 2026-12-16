import {modelIdSchema, type Account, type Integration, type Provider} from '@cosmew/contracts';
import type {PickerItem} from '../../ui/input/list-picker-types';
import type {CustomProtocol} from './types';

/** Thứ tự các provider tích hợp phổ biến (lấy cảm hứng từ INTEGRATION_PRIORITY của OpenCode). */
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

/** Các giao thức được `@cosmew/models` hỗ trợ cho wizard cấu hình provider tùy chỉnh. */
export const CUSTOM_PROTOCOL_OPTIONS: readonly {id: CustomProtocol; label: string; description: string}[] = [
  {id: 'chat', label: 'OpenAI chat completions', description: 'POST /chat/completions'},
  {id: 'responses', label: 'OpenAI responses', description: 'POST /responses'},
  {id: 'anthropic', label: 'Anthropic messages', description: 'POST /messages'},
];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** TÊN biến môi trường (không phải giá trị) được chấp nhận cho thông tin xác thực tham chiếu env. */
export const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,99}$/;
/** ID provider tùy chỉnh (slug dùng cho `[model_providers.<id>]`). */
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

/** Tạo slug `[model_providers.<id>]` hợp lệ từ tên hiển thị thân thiện. */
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

/** Xác thực URL gốc của provider tùy chỉnh (bắt buộc HTTPS; chỉ cho phép HTTP với host loopback). */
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

/** Hàm trợ giúp trả về boolean giữ tương thích ngược cho test và trình xác thực. */
export function isValidCustomBaseURL(raw: string): boolean {
  return validateCustomProviderURL(raw).ok;
}

/** Phân tích danh sách ID model nhập thủ công cách nhau bởi dấu phẩy/khoảng trắng/xuống dòng và kiểm tra từng ID. */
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

export function providerPickerChoices(
  integrations: Integration[],
  accounts: Account[],
  query: string,
  vi: boolean,
): PickerItem[] {
  const sorted = [...filterIntegrations(integrations, query)].sort((a, b) => {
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

/** Che phần API-key ở giữa khi hiển thị dòng `URL | API_KEY | MODEL` vừa dán lên màn hình. */
export function maskQuickProviderDraft(value: string): string {
  const parts = value.split('|');
  if (parts.length < 2) return value;
  const rawKey = parts[1]!;
  const trimmedKey = rawKey.trim();
  const maskedKey = trimmedKey ? ` ${'•'.repeat(Math.min(16, Array.from(trimmedKey).length))} ` : rawKey;
  return [parts[0], maskedKey, ...parts.slice(2)].join('|');
}

/** `Name=Value; Name2=$ENV_VAR` → header tĩnh và header lấy từ biến môi trường; chuỗi trả về là thông báo lỗi. */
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
