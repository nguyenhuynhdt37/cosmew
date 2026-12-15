import {
  CosmewError,
  ProviderBillingError,
  type Message,
  type PartialAppearanceConfig,
  type SessionRecord,
} from '@cosmew/contracts';
import type {AccountVerificationFailure, DisplayMode, UiLanguage} from './client-types';

/** Sanitized host management failure; arbitrary transport errors never become UI messages. */
export class McpManagementError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Provider errors that invalidate a previously verified account or model. */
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

/** Provider continuation is private model state; UI/session exports receive only visible messages. */
export function visibleMessage<T extends Message>(message: T): Omit<T, 'providerReplay'> {
  const {providerReplay: _providerReplay, ...visible} = message;
  return visible;
}

/** The committed history of a stored session: the journal reconstruction when present. */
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

/** Sync-with-system fields present in an appearance patch (contract 1.72, ADR 0127). */
export function pickSync(patch: PartialAppearanceConfig): PartialAppearanceConfig {
  return {
    ...(patch.syncWithSystem !== undefined ? {syncWithSystem: patch.syncWithSystem} : {}),
    ...(patch.lightTheme !== undefined ? {lightTheme: patch.lightTheme} : {}),
    ...(patch.darkTheme !== undefined ? {darkTheme: patch.darkTheme} : {}),
  };
}
