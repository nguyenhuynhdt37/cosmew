import type {
  WebSearchConnectionState,
  WebSearchKeySource,
  WebSearchProviderEntry,
  WebSearchProviderId,
  WebSearchStatus,
} from '@cosmew/contracts';
import type {OpenDialogSelectOption} from '../../ui/dialog/open-dialog-select/types';
import type {UiThemeToken} from '../../ui/tokens/ui-theme';
import type {WebSearchChoice} from './types';

export type TranslateFn = (en: string, vi: string) => string;

export function webSearchKeySourceLabel(
  source: WebSearchKeySource,
  supportsFreeTier: boolean,
  tr: TranslateFn,
): string {
  if (source === 'vault') return tr('Vault key', 'Khóa Vault');
  if (source === 'env') return tr('Env key', 'Biến môi trường');
  return supportsFreeTier ? tr('Free tier', 'Miễn phí') : tr('No key', 'Chưa có khóa');
}

export function webSearchKeySourceTone(source: WebSearchKeySource, supportsFreeTier: boolean): UiThemeToken {
  if (source === 'vault') return 'success';
  if (source === 'env') return 'accent';
  return supportsFreeTier ? 'warning' : 'dim';
}

export function webSearchConnectionLabel(state: WebSearchConnectionState, tr: TranslateFn): string {
  if (state === 'connected') return tr('connected', 'đã kết nối');
  if (state === 'failed') return tr('last request failed', 'lần gọi gần nhất lỗi');
  return tr('ready', 'sẵn sàng');
}

export function webSearchProviderLabel(status: WebSearchStatus, provider: WebSearchProviderId): string {
  return status.providers.find(entry => entry.id === provider)?.label ?? provider;
}

/** Chuỗi giá trị gọn hiển thị tại dòng `Web search` trong `/config`. */
export function formatWebSearchConfigValue(status: WebSearchStatus, tr: TranslateFn): string {
  const activeEntry = status.providers.find(item => item.id === status.activeProvider);
  const label = activeEntry?.label ?? status.activeProvider;
  const source = webSearchKeySourceLabel(status.activeKeySource, Boolean(activeEntry?.supportsFreeTier), tr);
  if (status.preference === 'auto') {
    return `${tr('Auto', 'Tự động')} → ${label} (${source})`;
  }
  return `${label} (${source})`;
}

/** Chuỗi phụ đề cho tiêu đề `WebSearchDialog`. */
export function webSearchSubtitle(status: WebSearchStatus, tr: TranslateFn): string {
  const activeEntry = status.providers.find(item => item.id === status.activeProvider);
  const label = activeEntry?.label ?? status.activeProvider;
  const source = webSearchKeySourceLabel(status.activeKeySource, Boolean(activeEntry?.supportsFreeTier), tr);
  const mode = status.preference === 'auto' ? tr('Auto', 'Tự động') : tr('Pinned', 'Đã ghim');
  return `${mode}: ${label} · ${source} · ${webSearchConnectionLabel(status.lastStatus, tr)}`;
}

/** Tóm tắt một dòng cho lệnh `/search status`. */
export function formatWebSearchStatusNotice(status: WebSearchStatus, tr: TranslateFn): string {
  const activeEntry = status.providers.find(item => item.id === status.activeProvider);
  const label = activeEntry?.label ?? status.activeProvider;
  const source = webSearchKeySourceLabel(status.activeKeySource, Boolean(activeEntry?.supportsFreeTier), tr);
  const configured = status.providers.filter(item => item.keySource !== 'none').length;
  return tr(
    `Web Search: ${label} (${source}, mode: ${status.preference}, ${configured}/${status.providers.length} keys configured). Run /search to configure or test.`,
    `Tìm kiếm Web: ${label} (${source}, chế độ: ${status.preference === 'auto' ? 'tự động' : 'ghim'}, đã cấu hình ${configured}/${status.providers.length} khóa). Chạy /search để cài đặt hoặc kiểm tra.`,
  );
}

function providerDetails(entry: WebSearchProviderEntry, status: WebSearchStatus, tr: TranslateFn): string[] {
  const lines = [
    `${tr('Endpoint', 'Điểm cuối')}: ${entry.endpoint}`,
    `${tr('Environment variable', 'Biến môi trường')}: ${entry.envVar} (${entry.hasEnvKey ? tr('set', 'đã đặt') : tr('unset', 'chưa đặt')})`,
    `${tr('SecureVault key', 'Khóa SecureVault')}: ${entry.hasVaultKey ? tr('saved (encrypted, priority over env)', 'đã lưu (mã hóa, ưu tiên hơn biến môi trường)') : tr('not saved', 'chưa lưu')}`,
  ];
  if (entry.supportsFreeTier) {
    lines.push(
      tr(
        'Supports public free endpoint without an API key (subject to IP rate limits).',
        'Hỗ trợ endpoint miễn phí công khai không cần khóa (dễ chạm giới hạn tốc độ theo IP).',
      ),
    );
  } else {
    lines.push(
      tr(
        'Requires an API key (saved in SecureVault or exported via environment variable).',
        'Yêu cầu khóa API (lưu trong SecureVault hoặc đặt qua biến môi trường).',
      ),
    );
  }
  if (entry.active && status.lastStatus === 'failed') {
    lines.push(
      tr(
        'Last search request failed — press Ctrl+T to test connectivity or Ctrl+K to update the API key.',
        'Lần tìm kiếm gần nhất bị lỗi — nhấn Ctrl+T để kiểm tra kết nối hoặc Ctrl+K để cập nhật khóa API.',
      ),
    );
  }
  return lines;
}

export function buildWebSearchOptions(
  status: WebSearchStatus,
  tr: TranslateFn,
): OpenDialogSelectOption<WebSearchChoice>[] {
  const activeEntry = status.providers.find(item => item.id === status.activeProvider);
  const activeLabel = activeEntry?.label ?? status.activeProvider;
  const activeSource = webSearchKeySourceLabel(status.activeKeySource, Boolean(activeEntry?.supportsFreeTier), tr);

  const autoOption: OpenDialogSelectOption<WebSearchChoice> = {
    value: 'auto',
    id: 'auto',
    title: tr('Auto (Priority order)', 'Tự động (Theo thứ tự ưu tiên)'),
    description: tr(
      `Exa → Tavily → Firecrawl → Parallel · active: ${activeLabel}`,
      `Exa → Tavily → Firecrawl → Parallel · đang dùng: ${activeLabel}`,
    ),
    category: tr('Mode', 'Chế độ'),
    footer: activeSource,
    footerTone: webSearchKeySourceTone(status.activeKeySource, Boolean(activeEntry?.supportsFreeTier)),
    current: status.preference === 'auto',
    searchText: 'auto automatic default priority tu dong mac dinh',
    detail: [
      tr(`Currently resolves to ${activeLabel} (${activeSource}).`, `Hiện đang chọn ${activeLabel} (${activeSource}).`),
      tr(
        'Order: Exa → Tavily → Firecrawl → Parallel, falling back to Exa free tier if no key is configured.',
        'Thứ tự: Exa → Tavily → Firecrawl → Parallel, quay về Exa miễn phí nếu chưa cấu hình khóa.',
      ),
      tr(
        'Vault keys take precedence over environment variables and are never written to settings.json.',
        'Khóa trong SecureVault ưu tiên hơn biến môi trường và không bao giờ ghi dạng chữ vào settings.json.',
      ),
    ],
  };

  const providerOptions: OpenDialogSelectOption<WebSearchChoice>[] = status.providers.map(entry => ({
    value: entry.id,
    id: entry.id,
    title: entry.label,
    description: `${entry.endpoint} · ${entry.envVar}`,
    category: tr('Search Providers', 'Nhà cung cấp tìm kiếm'),
    footer: webSearchKeySourceLabel(entry.keySource, entry.supportsFreeTier, tr),
    footerTone: webSearchKeySourceTone(entry.keySource, entry.supportsFreeTier),
    current: status.preference === entry.id,
    searchText: `${entry.id} ${entry.label} ${entry.envVar} ${entry.endpoint}`,
    detail: providerDetails(entry, status, tr),
  }));

  return [autoOption, ...providerOptions];
}

export function validateWebSearchKeyInput(raw: string, tr: TranslateFn): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return tr('API key cannot be empty.', 'Khóa API không được để trống.');
  if (trimmed.length > 4096)
    return tr('API key is too long (max 4096 characters).', 'Khóa API quá dài (tối đa 4096 ký tự).');
  if (/[\r\n\0]/.test(trimmed)) return tr('API key must be a single line.', 'Khóa API phải nằm trên một dòng.');
  return undefined;
}
