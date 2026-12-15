import type {MouseEvent} from '@opentui/core';
import type {FutrynClient} from '@cosmew/sdk';
import {safeText} from '../../ui/primitives/text-layout';
import type {HeroQuickStartKey} from './types';

/** Keep the final directory visible, using terminal cell width (including wide characters). */
export function welcomePath(path: string, width: number): string {
  const clean = safeText(path).replace(/\n/g, ' ');
  if (Bun.stringWidth(clean) <= width) return clean;
  let tail = clean.split('/').filter(Boolean).at(-1) ?? '';
  while (tail && Bun.stringWidth(`/…/${tail}`) > width) tail = Array.from(tail).slice(1).join('');
  return width >= 3 ? `/…/${tail}` : '…'.slice(0, width);
}

/** Dispatch left-click hero actions while preserving modified clicks for terminal selection. */
export function activateHeroAction(event: MouseEvent, value: string, callback?: (value: string) => void): void {
  if (!callback || event.button !== 0 || event.modifiers.shift || event.modifiers.alt || event.modifiers.ctrl) return;
  event.stopPropagation();
  callback(value);
}

export function normalizeUpdateVersion(latestVersion?: string): string {
  return safeText(latestVersion ?? '')
    .replace(/^v/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function welcomeQuickCommands(room: number): readonly string[] {
  if (room >= 31) return ['/model', '/resume', '/view', '/help'] as const;
  if (room >= 23) return ['/model', '/resume', '/help'] as const;
  if (room >= 15) return ['/resume', '/help'] as const;
  return ['/help'] as const;
}

export function dispatchQuickStartKey(
  event: MouseEvent,
  key: HeroQuickStartKey,
  trigger: (event: MouseEvent, value: string, callback?: (value: string) => void) => void,
  handlers: {
    onCommand?: (command: string) => void;
    onPrefill?: (text: string) => void;
    onCycleMode?: () => void;
  },
): void {
  if (key.startsWith('/')) trigger(event, key, handlers.onCommand);
  else if (key === '@file') trigger(event, '@', handlers.onPrefill);
  else if (key === 'Shift+Tab') trigger(event, key, () => handlers.onCycleMode?.());
}

export function resolveWelcomeReadiness(
  status: ReturnType<FutrynClient['status']>,
  tr: (en: string, vi: string) => string,
) {
  const account = status.activeAccount;
  const connected = Boolean(account && account.status !== 'logged-out');
  const model = status.selection?.modelId;
  const action = !connected
    ? tr('/login to connect an account', '/login để kết nối tài khoản')
    : !model
      ? tr('/model to choose a model', '/model để chọn mô hình')
      : '';
  const readiness = !connected
    ? tr('○ No account connected', '○ Chưa kết nối tài khoản')
    : !model
      ? tr('○ Select a model', '○ Chọn mô hình')
      : tr('● Ready', '● Sẵn sàng');
  return {
    account,
    connected,
    model,
    action,
    readiness,
    readyRole: (action ? 'warning' : 'success') as 'warning' | 'success',
  };
}
