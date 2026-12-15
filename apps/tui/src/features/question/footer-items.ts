import type {FooterActionItem} from '../../ui/layout/action-bar';

export interface QuestionFooterParams {
  typing: boolean;
  review: boolean;
  multiple: boolean;
  compact: boolean;
  several: boolean;
  tr: (en: string, vi: string) => string;
  triggerSubmit: () => void;
  triggerClose: () => void;
  triggerToggle: () => void;
  triggerNextTab: () => void;
}

export function buildQuestionFooterItems(params: QuestionFooterParams): FooterActionItem[] {
  const {typing, review, multiple, compact, several, tr, triggerSubmit, triggerClose, triggerToggle, triggerNextTab} =
    params;

  if (typing) {
    if (compact) {
      return [
        {id: 'confirm', keys: 'Enter', label: tr('confirm', 'xác nhận'), onTrigger: triggerSubmit},
        {id: 'stop', keys: 'Esc', label: tr('stop', 'dừng'), onTrigger: triggerClose},
      ];
    }
    return [
      {id: 'confirm', keys: 'Enter', label: tr('confirm', 'xác nhận'), onTrigger: triggerSubmit},
      ...(several ? [{id: 'tab', keys: 'Tab', label: tr('questions', 'câu hỏi'), onTrigger: triggerNextTab}] : []),
      {id: 'stop', keys: 'Esc', label: tr('stop editing', 'dừng nhập'), onTrigger: triggerClose},
    ];
  }
  if (review) {
    return [
      {id: 'select', keys: 'Enter', label: tr('select', 'chọn'), onTrigger: triggerSubmit},
      compact
        ? {id: 'tab', keys: '←/→', label: '', onTrigger: several ? triggerNextTab : undefined}
        : {
            id: 'tab',
            keys: 'Tab/←/→',
            label: tr('questions', 'câu hỏi'),
            onTrigger: several ? triggerNextTab : undefined,
          },
      {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
    ];
  }
  if (multiple) {
    if (compact) {
      return [
        {id: 'toggle', keys: 'Space', label: tr('toggle', 'bật/tắt'), onTrigger: triggerToggle},
        several
          ? {id: 'tab', keys: '←/→', label: '', onTrigger: triggerNextTab}
          : {id: 'select', keys: 'Enter', label: '', onTrigger: triggerSubmit},
        {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
      ];
    }
    return [
      {id: 'toggle', keys: 'Space', label: tr('toggle', 'bật/tắt'), onTrigger: triggerToggle},
      {id: 'select', keys: 'Enter', label: tr('select', 'chọn'), onTrigger: triggerSubmit},
      several
        ? {id: 'tab', keys: 'Tab/←/→', label: tr('questions', 'câu hỏi'), onTrigger: triggerNextTab}
        : {id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')},
      {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
    ];
  }
  if (compact) {
    return [
      {id: 'select', keys: 'Enter', label: tr('select', 'chọn'), onTrigger: triggerSubmit},
      several ? {id: 'tab', keys: '←/→', label: '', onTrigger: triggerNextTab} : {id: 'move', keys: '↑/↓', label: ''},
      {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
    ];
  }
  return [
    {id: 'select', keys: 'Enter', label: tr('select', 'chọn'), onTrigger: triggerSubmit},
    several
      ? {id: 'tab', keys: 'Tab/←/→', label: tr('questions', 'câu hỏi'), onTrigger: triggerNextTab}
      : {id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')},
    {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
  ];
}
