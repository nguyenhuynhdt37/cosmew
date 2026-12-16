import type {useTranslateText} from '../../../contexts/ui-language';
import type {ActionPill, FooterActionItem} from '../../../ui/layout/action-bar';
import {graphemes, safeText, stringCells} from '../../../ui/primitives/text-layout';

type Translate = ReturnType<typeof useTranslateText>;

export function buildConversationToolbarPills(params: {
  width: number;
  hasSwitch: boolean;
  isRunning: boolean;
  canMessage: boolean;
  detailed: boolean;
  following: boolean;
  tr: Translate;
  onBack: () => void;
  onSwitch?: (delta: number) => void;
  onStop: () => void;
  onOpenCompose: () => void;
  onToggleDetailed: () => void;
  onToBottom: () => void;
}): ActionPill[] {
  const {tr} = params;
  const compact = params.width < 64;
  const items: ActionPill[] = [{id: 'back', label: tr('← Back', '← Quay lại'), onTrigger: params.onBack}];
  if (params.hasSwitch) {
    items.push(
      {id: 'prev', label: '◀', tone: 'accent', onTrigger: () => params.onSwitch?.(-1)},
      {id: 'next', label: '▶', tone: 'accent', onTrigger: () => params.onSwitch?.(1)},
    );
  }
  if (params.isRunning) {
    items.push({id: 'stop', label: tr('■ Stop', '■ Dừng'), tone: 'error', onTrigger: params.onStop});
  }
  if (params.canMessage) {
    items.push({
      id: 'message',
      label: compact ? tr('✎ Msg', '✎ Nhắn') : tr('✎ Message', '✎ Nhắn tin'),
      onTrigger: params.onOpenCompose,
    });
  }
  items.push({
    id: 'detailed',
    label: compact ? tr('☷ Det', '☷ Chi tiết') : tr('☷ Detailed', '☷ Xem chi tiết'),
    active: params.detailed,
    onTrigger: params.onToggleDetailed,
  });
  if (!params.following) {
    items.push({
      id: 'follow',
      label: compact ? tr('⇣ End', '⇣ Cuối') : tr('⇣ Follow', '⇣ Theo dõi'),
      tone: 'accent',
      onTrigger: params.onToBottom,
    });
  }
  return items;
}

export function buildConversationFooterItems(params: {
  backKey: string;
  composeKey: string;
  nextToolKey: string;
  toggleKey: string;
  expandKey: string;
  stopKey: string;
  detailed: boolean;
  isRunning: boolean;
  tr: Translate;
  onBack: () => void;
  onOpenCompose: () => void;
  onFocusNextTool: () => void;
  onToggleFocused: () => void;
  onToggleDetailed: () => void;
  onStop: () => void;
}): FooterActionItem[] {
  const {tr} = params;
  const items: FooterActionItem[] = [
    {id: 'back', keys: params.backKey, label: tr('back', 'quay lại'), onTrigger: params.onBack},
    {id: 'message', keys: params.composeKey, label: tr('message', 'nhắn tin'), onTrigger: params.onOpenCompose},
    {id: 'tool', keys: params.nextToolKey, label: tr('tool', 'công cụ'), onTrigger: params.onFocusNextTool},
    {id: 'toggle', keys: params.toggleKey, label: tr('toggle', 'bật/tắt'), onTrigger: params.onToggleFocused},
    {
      id: 'expand',
      keys: params.expandKey,
      label: params.detailed ? tr('collapse', 'thu gọn') : tr('expand tools', 'mở rộng công cụ'),
      onTrigger: params.onToggleDetailed,
    },
  ];
  if (params.isRunning) {
    items.push({id: 'stop', keys: params.stopKey, label: tr('stop', 'dừng'), onTrigger: params.onStop});
  }
  return items;
}

export function formatSubagentSendError(error: unknown, aborted: boolean, tr: Translate): string {
  if (aborted) return tr('Send cancelled; draft retained.', 'Đã hủy gửi và giữ bản nháp.');
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'SEND_FAILED';
  const safeCode = /^[A-Z_]{1,64}$/.test(code) ? code : 'SEND_FAILED';
  return `${safeCode}; draft retained.`;
}

export function isPrimaryClick(event: {
  button: number;
  modifiers?: {shift?: boolean; alt?: boolean; ctrl?: boolean};
}): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

/** Giữ con trỏ soạn thảo `▏`, phần đuôi bản nháp gần nhất và gợi ý phím phía sau hiển thị rõ trên thanh hẹp. */
export function formatAgentComposeLine(
  draft: string,
  width: number,
  sendKey: string,
  cancelKey: string,
  sending = false,
  language: 'en' | 'vi' = 'en',
): string {
  const suffix = ` · ${sendKey} ${language === 'vi' ? 'gửi' : 'send'} · ${cancelKey} ${language === 'vi' ? 'hủy' : 'cancel'}`;
  if (sending) return `${language === 'vi' ? 'Đang gửi…' : 'Sending…'}${suffix}`;
  const prefix = language === 'vi' ? 'Tin nhắn: ' : 'Message: ';
  const cursor = '▏';
  const cleanDraft = safeText(draft);
  const budget = width - stringCells(prefix) - stringCells(cursor) - stringCells(suffix);
  if (budget <= 0 || stringCells(cleanDraft) <= budget) {
    return `${prefix}${cleanDraft}${cursor}${suffix}`;
  }
  if (budget === 1) return `${prefix}…${cursor}${suffix}`;
  const clusters = Array.from(graphemes.segment(cleanDraft), part => part.segment);
  let tail = '';
  let used = 1;
  for (let i = clusters.length - 1; i >= 0; i--) {
    const seg = clusters[i]!;
    const cells = stringCells(seg);
    if (used + cells > budget) break;
    tail = seg + tail;
    used += cells;
  }
  return `${prefix}…${tail}${cursor}${suffix}`;
}
