import {FutrynError, type Account, type Integration} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import type {PickerItem} from '../../ui/input/list-picker-types';
import {CUSTOM_PROTOCOL_OPTIONS, connectedAccountsForIntegration, providerPickerChoices} from './providers';
import type {ConnectProviderState} from './types';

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
    case 'provider':
      return providerPickerChoices(integrations, accounts, state.query, vi);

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
