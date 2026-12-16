import {
  CosmewError,
  ProviderBillingError,
  type Message,
  type PartialAppearanceConfig,
  type SessionRecord,
} from '@cosmew/contracts';
import type {AccountVerificationFailure, DisplayMode, UiLanguage} from './client-types';

/** Lỗi quản lý host đã làm sạch; lỗi truyền tải tuỳ ý không bao giờ trở thành thông báo UI. */
export class McpManagementError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Các lỗi provider làm mất hiệu lực tài khoản hoặc mô hình đã xác minh trước đó. */
export function accountVerificationFailure(error: unknown): AccountVerificationFailure | undefined {
  if (!(error instanceof CosmewError)) return;
  if (error.code === 'AUTH' || error.code === 'FORBIDDEN') return {ok: false, reason: 'auth'};
  if (error.code === 'NOT_FOUND') return {ok: false, reason: 'model'};
  if (error.code === 'PROVIDER_BILLING') {
    const providerHint = error instanceof ProviderBillingError ? error.providerHint : undefined;
    return {ok: false, reason: 'billing', ...(providerHint ? {providerHint} : {})};
  }
}

export function isDisplayMode(value: unknown): value is DisplayMode {
  return value === 'fullscreen' || value === 'inline';
}

export function isUiLanguage(value: unknown): value is UiLanguage {
  return value === 'en' || value === 'vi';
}

export const DEFAULT_USER_PREFERENCES = Object.freeze({
  autoCompact: true,
  autoFormat: true,
  verbose: false,
  showTurnDuration: true,
  learnFromMistakes: true,
  desktopNotifications: true,
  displayMode: 'fullscreen' as DisplayMode,
});

/** Trạng thái tiếp nối của provider là dữ liệu riêng của mô hình; UI và bản xuất session chỉ nhận tin nhắn hiển thị. */
export function visibleMessage<T extends Message>(message: T): Omit<T, 'providerReplay'> {
  const {providerReplay: _providerReplay, ...visible} = message;
  return visible;
}

/** Lịch sử đã commit của session lưu trữ: dùng bản tái dựng từ journal khi có. */
export function committedSessionMessages(stored: SessionRecord): Message[] {
  if (stored.recovery?.messages) return stored.recovery.messages;
  return stored.messages
    .filter(m => m.state === 'committed')
    .map(({role, content, toolCalls, toolCallId, toolName, attachments}) => ({
      role,
      content,
      toolCalls,
      toolCallId,
      toolName,
      ...(attachments ? {attachments} : {}),
    }));
}

/** Các trường đồng bộ theo hệ thống có trong bản vá giao diện (hợp đồng 1.72, ADR 0127). */
export function pickSync(patch: PartialAppearanceConfig): PartialAppearanceConfig {
  return {
    ...(patch.syncWithSystem !== undefined ? {syncWithSystem: patch.syncWithSystem} : {}),
    ...(patch.lightTheme !== undefined ? {lightTheme: patch.lightTheme} : {}),
    ...(patch.darkTheme !== undefined ? {darkTheme: patch.darkTheme} : {}),
  };
}
