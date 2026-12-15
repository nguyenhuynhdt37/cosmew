import type {FooterActionItem} from '../../../ui/layout/action-bar';

export function buildDiffDialogFooterItems(input: {
  width: number;
  expanded: boolean;
  canCopy: boolean;
  tr: (en: string, vi: string) => string;
  onCopy: () => void;
  onRefresh: () => void;
  onChangeBase: () => void;
  onOpenFull: () => void;
  onBackToFiles: () => void;
  onClose?: () => void;
}): FooterActionItem[] {
  const {width, expanded, canCopy, tr, onCopy, onRefresh, onChangeBase, onOpenFull, onBackToFiles, onClose} = input;
  if (expanded) {
    if (width >= 54) {
      return [
        {id: 'scroll', keys: '↑/↓/pgdn', label: tr('scroll', 'cuộn')},
        {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: onCopy},
        {id: 'refresh', keys: 'r', label: tr('refresh', 'làm mới'), onTrigger: onRefresh},
        {id: 'source', label: 'ctrl+x b', onTrigger: onChangeBase},
        {id: 'files', keys: 'esc', label: tr('files', 'tệp'), onTrigger: onBackToFiles},
      ];
    }
    if (width >= 40) {
      return [
        {id: 'scroll', keys: '↑/↓/pgdn', label: tr('scroll', 'cuộn')},
        {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: onCopy},
        {id: 'refresh', label: 'r', onTrigger: onRefresh},
        {id: 'files', keys: 'esc', label: tr('files', 'tệp'), onTrigger: onBackToFiles},
      ];
    }
    return [
      {id: 'scroll', keys: '↑/↓/pgdn', label: tr('scroll', 'cuộn')},
      {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: onCopy},
      {id: 'files', keys: 'esc', label: tr('files', 'tệp'), onTrigger: onBackToFiles},
    ];
  }
  if (width >= 72) {
    return [
      {id: 'files', keys: '↑/↓', label: tr('files', 'tệp')},
      {id: 'open', keys: 'enter', label: tr('open', 'mở'), disabled: !canCopy, onTrigger: onOpenFull},
      {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: onCopy},
      {id: 'refresh', keys: 'r', label: tr('refresh', 'làm mới'), onTrigger: onRefresh},
      {id: 'source', keys: 'ctrl+x b', label: tr('source', 'nguồn'), onTrigger: onChangeBase},
      {id: 'close', keys: 'esc', label: tr('close', 'đóng'), onTrigger: onClose},
    ];
  }
  if (width >= 50) {
    return [
      {id: 'files', keys: '↑/↓', label: tr('files', 'tệp')},
      {id: 'open', keys: 'enter', label: tr('open', 'mở'), disabled: !canCopy, onTrigger: onOpenFull},
      {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: onCopy},
      {id: 'source', label: 'ctrl+x b', onTrigger: onChangeBase},
      {id: 'close', label: 'esc', onTrigger: onClose},
    ];
  }
  return [
    {id: 'files', label: '↑/↓'},
    {id: 'open', label: 'enter', disabled: !canCopy, onTrigger: onOpenFull},
    {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: onCopy},
    {id: 'source', label: 'ctrl+x b', onTrigger: onChangeBase},
    {id: 'close', label: 'esc', onTrigger: onClose},
  ];
}
