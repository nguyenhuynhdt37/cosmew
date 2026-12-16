import type {PluginManagementAction, PluginManagementResult} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';

export type PluginTranslate = (english: string, vietnamese: string) => string;
export const englishPluginText: PluginTranslate = english => english;

export function pluginDoctorStatus(status: 'healthy' | 'warning' | 'error', translate: PluginTranslate): string {
  switch (status) {
    case 'healthy':
      return translate('healthy', 'hoạt động tốt');
    case 'warning':
      return translate('warning', 'có cảnh báo');
    case 'error':
      return translate('error', 'có lỗi');
  }
}

function formatBulkUpdate(message: string): string {
  if (message === 'No plugins installed to update.') return 'Chưa có plugin nào để cập nhật.';
  const summary =
    /^Updated (\d+) plugins?(?:, (\d+) paused pending re-trust)?(?:, (\d+) without source skipped)?\.$/.exec(message);
  if (!summary) return 'Đã kiểm tra cập nhật các plugin đã cài.';
  const [, updated, paused, skipped] = summary;
  return (
    [
      `Đã cập nhật ${updated} plugin`,
      ...(paused ? [`${paused} plugin tạm dừng để chờ duyệt lại`] : []),
      ...(skipped ? [`bỏ qua ${skipped} plugin thiếu nguồn`] : []),
    ].join(' · ') + '.'
  );
}

/** Kết quả thao tác hiển thị cho người dùng. Giữ nguyên văn chẩn đoán và dữ liệu từ backend. */
export function formatPluginResult(
  action: PluginManagementAction,
  result: PluginManagementResult,
  language: UiLanguage,
): string {
  if (language !== 'vi') return result.message;
  if (!result.ok) {
    return result.message ? `Thao tác với plugin thất bại. ${result.message}` : 'Thao tác với plugin thất bại.';
  }
  const plugin = result.plugin;
  const selected = plugin ? `${plugin.id} (v${plugin.version})` : undefined;
  const trustRequired =
    plugin?.trustState === 'untrusted' || plugin?.trustState === 'trust-changed'
      ? ' Mã có thể thực thi tạm dừng cho đến khi bạn phê duyệt mã SHA-256.'
      : '';
  switch (action.type) {
    case 'install':
      return `Đã cài ${selected ?? action.sourcePath}.${trustRequired}`;
    case 'import':
      return `Đã nhập ${selected ?? action.expectedId ?? action.sourcePath}.${trustRequired}`;
    case 'update':
      return action.id
        ? `Đã xử lý cập nhật ${selected ?? action.id}.${trustRequired}`
        : formatBulkUpdate(result.message);
    case 'rollback':
      return `Đã khôi phục ${selected ?? action.id}.${trustRequired}`;
    case 'uninstall':
      return `Đã gỡ plugin ${action.id}.`;
    case 'enable':
      return `Đã bật plugin ${action.id}.${trustRequired}`;
    case 'disable':
      return `Đã tắt plugin ${action.id}.`;
    case 'trust':
      return `Đã phê duyệt tin cậy cho ${action.id} (SHA-256 ${action.hash.slice(0, 12)}…).`;
    case 'revoke':
      return `Đã thu hồi quyền thực thi của plugin ${action.id}.`;
    case 'reload':
      return `Đã tải lại ${result.snapshot.plugins.length} plugin${result.snapshot.untrustedCount ? ` (${result.snapshot.untrustedCount} đang chờ phê duyệt)` : ''}.`;
    case 'marketplace_add':
      return `Đã đăng ký kho plugin từ ${action.source}.`;
    case 'marketplace_remove':
      return `Đã bỏ đăng ký kho plugin ${action.name}.`;
    case 'marketplace_refresh': {
      if (action.name) return `Đã làm mới kho plugin ${action.name}.`;
      const count = result.snapshot.marketplaces?.length;
      return count ? `Đã làm mới ${count} kho plugin.` : 'Chưa có kho plugin nào để làm mới.';
    }
    case 'recommended':
      return `Đã tải ${result.entries?.length ?? 0} plugin đề xuất.`;
    case 'search':
      return `Tìm thấy ${result.entries?.length ?? 0} plugin khớp với “${action.query}”.`;
    case 'import-scan':
      return 'Đã quét nguồn có thể nhập.';
    case 'doctor':
      return action.id ? `Đã chẩn đoán plugin ${action.id}.` : 'Đã chẩn đoán các plugin.';
  }
}
