import type {useTranslateText} from '../../../contexts/ui-language';
import type {ActionPill, FooterActionItem} from '../../../ui/layout/action-bar';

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
