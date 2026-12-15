import type {Integration} from '@cosmew/contracts';
import type {StudioOverviewTone} from '../../ui/layout/studio-chrome';
import type {ConnectProviderState, ConnectStep, CustomAuthChoice, CustomProtocol} from './types';

export const STEP_HINTS: Partial<Record<ConnectStep, string>> = {
  provider: 'Type to search · ↑/↓ move · Enter select · Ctrl+A accounts · Esc close',
  method: '↑/↓ move · Enter select · Esc back',
  secret: 'Paste key (Cmd+V / Ctrl+V) · Enter save to keyring · Esc back',
  env: 'Enter variable name (e.g. OPENAI_API_KEY) · Enter save · Esc back',
  oauth: 'Complete sign-in in browser · Ctrl+Y copy URL · Enter submit · Esc cancel',
  done: '↑/↓ move · Enter select · Esc close',
  'custom-name': 'Display name (e.g. My Gateway) · Enter next · Esc back',
  'custom-id': 'Slug for [model_providers.<id>] · Enter next · Esc back',
  'custom-url': 'HTTPS URL (http allowed for localhost only) · Enter next · Esc back',
  'custom-protocol': '↑/↓ move · Enter next · Esc back',
  'custom-auth': '↑/↓ move · Enter next · Esc back',
  'custom-api-key': 'Paste key (Cmd+V / Ctrl+V) · Enter next · Esc back',
  'custom-env': 'Environment variable name (never writes token) · Enter next · Esc back',
  'custom-models-mode': '↑/↓ move · Enter select · Esc back',
  'custom-models-pick': 'Type to search · ↑/↓ move · Enter save · Esc back',
  'custom-models-manual': 'Comma-separated model IDs · Enter save · Esc back',
  'confirm-remove-provider': '↑/↓ move · Enter confirm · Esc back',
  accounts: 'Type to search · ↑/↓ move · Enter manage · Ctrl+A providers · Esc back',
  actions: '↑/↓ move · Enter select · Esc back',
  rename: 'Enter new alias · Enter save · Esc back',
  confirm: '↑/↓ move · Enter confirm · Esc back',
};

export const VI_STEP_HINTS: typeof STEP_HINTS = {
  provider: 'Gõ để tìm · ↑/↓ di chuyển · Enter chọn · Ctrl+A tài khoản · Esc đóng',
  method: '↑/↓ di chuyển · Enter chọn · Esc quay lại',
  secret: 'Dán khóa (Cmd+V / Ctrl+V) · Enter lưu vào kho khóa · Esc quay lại',
  env: 'Nhập tên biến (ví dụ OPENAI_API_KEY) · Enter lưu · Esc quay lại',
  oauth: 'Đăng nhập trong trình duyệt · Ctrl+Y sao chép URL · Enter gửi · Esc hủy',
  done: '↑/↓ di chuyển · Enter chọn · Esc đóng',
  'custom-name': 'Tên hiển thị (ví dụ My Gateway) · Enter tiếp tục · Esc quay lại',
  'custom-id': 'Mã định danh cho [model_providers.<id>] · Enter tiếp tục · Esc quay lại',
  'custom-url': 'URL HTTPS (HTTP chỉ dùng cho localhost) · Enter tiếp tục · Esc quay lại',
  'custom-protocol': '↑/↓ di chuyển · Enter tiếp tục · Esc quay lại',
  'custom-auth': '↑/↓ di chuyển · Enter tiếp tục · Esc quay lại',
  'custom-api-key': 'Dán khóa (Cmd+V / Ctrl+V) · Enter tiếp tục · Esc quay lại',
  'custom-env': 'Tên biến môi trường · Enter tiếp tục · Esc quay lại',
  'custom-models-mode': '↑/↓ di chuyển · Enter chọn · Esc quay lại',
  'custom-models-pick': 'Gõ để tìm · ↑/↓ di chuyển · Enter lưu · Esc quay lại',
  'custom-models-manual': 'ID mô hình cách nhau bằng dấu phẩy · Enter lưu · Esc quay lại',
  'confirm-remove-provider': '↑/↓ di chuyển · Enter xác nhận · Esc quay lại',
  accounts: 'Gõ để tìm · ↑/↓ di chuyển · Enter quản lý · Ctrl+A nhà cung cấp · Esc quay lại',
  actions: '↑/↓ di chuyển · Enter chọn · Esc quay lại',
  rename: 'Nhập bí danh mới · Enter lưu · Esc quay lại',
  confirm: '↑/↓ di chuyển · Enter xác nhận · Esc quay lại',
};

const CUSTOM_STEP_LABELS: Partial<Record<ConnectStep, {en: string; vi: string; edit?: string}>> = {
  'custom-name': {en: 'Display name', vi: 'Tên hiển thị', edit: 'Name'},
  'custom-id': {en: 'Provider ID', vi: 'ID', edit: 'ID'},
  'custom-url': {en: 'Base URL', vi: 'URL gốc', edit: 'Base URL'},
  'custom-protocol': {en: 'Wire protocol', vi: 'Giao thức', edit: 'Protocol'},
  'custom-auth': {en: 'Authentication', vi: 'Xác thực', edit: 'Auth'},
  'custom-api-key': {en: 'API key', vi: 'Khóa API', edit: 'API key'},
  'custom-env': {en: 'Environment variable', vi: 'Biến môi trường', edit: 'Env var'},
  'custom-models-mode': {en: 'Models', vi: 'Mô hình'},
  'custom-models-pick': {en: 'Select models', vi: 'Chọn mô hình'},
  'custom-models-manual': {en: 'Manual model IDs', vi: 'Nhập ID mô hình'},
};

export function customStepTitle(st: ConnectProviderState, vi = false): string | undefined {
  if (st.step === 'confirm-remove-provider') return vi ? 'Xóa nhà cung cấp tùy chỉnh' : 'Remove custom provider';
  const label = CUSTOM_STEP_LABELS[st.step];
  if (!label) return undefined;
  if (st.custom.editingId && label.edit) {
    return vi ? `Sửa nhà cung cấp tùy chỉnh · ${label.vi}` : `Edit custom provider · ${label.edit}`;
  }
  return vi ? `Nhà cung cấp tùy chỉnh · ${label.vi}` : `Custom provider · ${label.en}`;
}

export function customEntryLabel(st: ConnectProviderState, vi = false): string | undefined {
  switch (st.step) {
    case 'custom-name':
      return vi ? 'Tên hiển thị' : 'Display name';
    case 'custom-id':
      return vi ? 'ID nhà cung cấp' : 'Provider ID (slug)';
    case 'custom-url':
      return vi ? 'URL gốc' : 'Base URL';
    case 'custom-api-key':
      return st.custom.editingId
        ? vi
          ? 'Khóa API (để trống để giữ khóa hiện tại)'
          : 'API key (leave blank to keep existing)'
        : vi
          ? 'Khóa API (kho khóa hệ điều hành)'
          : 'API key (OS keyring)';
    case 'custom-env':
      return vi ? 'Biến môi trường' : 'Environment variable';
    case 'custom-models-manual':
      return vi ? 'ID mô hình (cách nhau bằng dấu phẩy)' : 'Model IDs (comma-separated)';
    default:
      return undefined;
  }
}

export function customInitialValue(st: ConnectProviderState): string | undefined {
  switch (st.step) {
    case 'custom-name':
      return st.draft || st.custom.name;
    case 'custom-id':
      return st.draft || st.custom.id;
    case 'custom-url':
      return st.draft || st.custom.baseURL;
    case 'custom-env':
      return st.draft || st.custom.envKey;
    case 'custom-models-manual':
      return st.draft || st.custom.models.join(', ');
    default:
      return undefined;
  }
}

export function connectStepTitle(st: ConnectProviderState, onOnboardingDone?: () => void, vi = false): string {
  const custom = customStepTitle(st, vi);
  if (custom) return custom;
  switch (st.step) {
    case 'provider':
      return onOnboardingDone
        ? vi
          ? 'Kết nối tài khoản'
          : 'Connect an account'
        : vi
          ? 'Kết nối nhà cung cấp'
          : 'Connect a provider';
    case 'method':
      return st.providerLabel
        ? `${vi ? 'Kết nối' : 'Connect'} · ${st.providerLabel}`
        : vi
          ? 'Chọn cách xác thực'
          : 'Choose authentication method';
    case 'secret':
      return [st.providerLabel, vi ? 'Khóa API' : 'API key'].filter(Boolean).join(' · ');
    case 'env':
      return [st.providerLabel, vi ? 'Biến môi trường' : 'Environment variable'].filter(Boolean).join(' · ');
    case 'oauth':
      return [st.providerLabel, vi ? 'Đăng nhập OAuth' : 'OAuth sign-in'].filter(Boolean).join(' · ');
    case 'done':
      return [vi ? 'Đã kết nối' : 'Connected', st.providerLabel].filter(Boolean).join(' · ');
    case 'accounts':
      return vi ? 'Tài khoản đã kết nối' : 'Connected accounts';
    case 'actions':
      return st.providerLabel
        ? `${vi ? 'Tài khoản' : 'Account'} · ${st.providerLabel}`
        : vi
          ? 'Quản lý tài khoản'
          : 'Manage account';
    case 'rename':
      return vi ? 'Đổi tên tài khoản' : 'Rename account';
    case 'confirm':
      return st.pendingAction === 'remove' ? (vi ? 'Xóa tài khoản' : 'Remove account') : vi ? 'Đăng xuất' : 'Sign out';
    default:
      return `${vi ? 'Kết nối' : 'Connect'} · ${st.step}`;
  }
}

export function connectEntryLabel(st: ConnectProviderState, vi = false): string {
  const custom = customEntryLabel(st, vi);
  if (custom) return custom;
  switch (st.step) {
    case 'secret':
      return vi ? 'Khóa API (kho khóa hệ điều hành)' : 'API key (OS keyring)';
    case 'env':
      return vi ? 'Biến môi trường' : 'Environment variable';
    case 'oauth':
      return vi ? 'Mã xác thực' : 'Authorization code';
    case 'rename':
      return vi ? 'Bí danh tài khoản' : 'Account alias';
    default:
      return st.step;
  }
}

export function customProtocolLabel(protocol: CustomProtocol): string {
  switch (protocol) {
    case 'responses':
      return 'OpenAI responses';
    case 'anthropic':
      return 'Anthropic messages';
    default:
      return 'OpenAI chat completions';
  }
}

export function customAuthLabel(auth: CustomAuthChoice): string {
  switch (auth) {
    case 'env':
      return 'Environment variable';
    case 'none':
      return 'No authentication';
    default:
      return 'API key (OS keyring)';
  }
}

export function customStepProgress(st: ConnectProviderState): string | undefined {
  const total = st.custom.authChoice === 'none' ? 7 : 8;
  switch (st.step) {
    case 'custom-name':
      return `Step 1 of ${total} · Display name`;
    case 'custom-id':
      return `Step 2 of ${total} · Provider slug`;
    case 'custom-url':
      return `Step 3 of ${total} · Base URL`;
    case 'custom-protocol':
      return `Step 4 of ${total} · Wire protocol`;
    case 'custom-auth':
      return `Step 5 of ${total} · Authentication`;
    case 'custom-api-key':
      return `Step 6 of ${total} · API key`;
    case 'custom-env':
      return `Step 6 of ${total} · Environment variable`;
    case 'custom-models-mode':
      return `Step ${st.custom.authChoice === 'none' ? 6 : 7} of ${total} · Model source`;
    case 'custom-models-pick':
    case 'custom-models-manual':
      return `Step ${total} of ${total} · Model selection`;
    default:
      return undefined;
  }
}

export function isBrokenAccountStatus(status: string): boolean {
  return status === 'invalid' || status === 'expired';
}

export function accountStatusMeta(status: string, isActive: boolean): {label: string; tone: StudioOverviewTone} {
  if (status === 'expired') return {label: 'Expired', tone: 'warning'};
  if (status === 'invalid') return {label: 'Invalid', tone: 'error'};
  if (status === 'logged-out') return {label: 'Logged out', tone: 'foregroundMuted'};
  if (status === 'unvalidated') return {label: isActive ? '✔ Active (unvalidated)' : 'Unvalidated', tone: 'info'};
  return {label: isActive ? '✔ Active (valid)' : 'Valid', tone: 'success'};
}

export function providerCatalogLabel(integration?: Integration): string {
  if (!integration) return '';
  if (integration.modelsDev) return `${integration.modelsDev.modelCount} models`;
  if (integration.provider.models?.length) return `${integration.provider.models.length} configured`;
  return integration.provider.catalog;
}

export function providerEnvVarsLabel(integration?: Integration): string {
  if (!integration) return '';
  if (integration.modelsDev?.env.length) return integration.modelsDev.env.map(name => `$${name}`).join(', ');
  if (integration.provider.envKey) return `$${integration.provider.envKey}`;
  return '';
}
