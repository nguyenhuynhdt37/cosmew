import type {FooterActionItem} from '../../../ui/layout/action-bar';
import {graphemes, safeText, stringCells} from '../../../ui/primitives/text-line';

export function formatPanelPair(left: string, right: string, width: number): string {
  const clean = safeText(left).replace(/\n/g, ' ');
  const available = Math.max(0, width - stringCells(right) - 1);
  if (stringCells(clean) <= available)
    return clean + ' '.repeat(width - stringCells(clean) - stringCells(right)) + right;
  let clipped = '';
  let remaining = Math.max(0, available - 1);
  for (const {segment} of graphemes.segment(clean)) {
    remaining -= stringCells(segment);
    if (remaining < 0) break;
    clipped += segment;
  }
  if (available > 0) clipped += '…';
  return clipped + ' '.repeat(Math.max(1, width - stringCells(clipped) - stringCells(right))) + right;
}

export interface BuildPanelFooterInput {
  width: number;
  focused: boolean;
  expanded: boolean;
  hasFile: boolean;
  keys: {
    focus: string;
    scrollUp: string;
    scrollDown: string;
    prevFile: string;
    nextFile: string;
    open: string;
    back: string;
    copy: string;
    source: string;
    page: string;
  };
  tr: (en: string, vi: string) => string;
  onFocus?: () => void;
  onBlur?: () => void;
  onChangeBase: () => void;
  onCopy: () => void;
  onToggleExpanded: () => void;
  onCollapseToFiles: () => void;
}

export function buildPanelFooterRows(input: BuildPanelFooterInput): [FooterActionItem[], FooterActionItem[]] {
  const {
    width,
    focused,
    expanded,
    hasFile,
    keys,
    tr,
    onFocus,
    onBlur,
    onChangeBase,
    onCopy,
    onToggleExpanded,
    onCollapseToFiles,
  } = input;
  if (!focused) {
    const line1: FooterActionItem[] = [
      {id: 'focus', keys: keys.focus, label: 'focus', onTrigger: onFocus},
      {id: 'source', keys: keys.source, label: tr('source', 'nguồn'), onTrigger: onChangeBase},
    ];
    const line2: FooterActionItem[] = [
      {
        id: 'files',
        keys: `${keys.scrollUp.split('/')[0]}/${keys.scrollDown.split('/')[0]}`,
        label: tr('files', 'tệp'),
      },
    ];
    if (width >= 26) {
      line2.push({id: 'copy', label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: onCopy});
    }
    return [line1, line2];
  }
  const arrows = `${keys.prevFile.split('/')[0]}/${keys.nextFile.split('/')[0]}`;
  if (expanded) {
    const line1: FooterActionItem[] =
      width >= 36
        ? [
            {id: 'scroll', keys: `${arrows}/${keys.page.toLowerCase()}`, label: tr('scroll', 'cuộn')},
            {id: 'copy', keys: keys.copy, label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: onCopy},
            {id: 'files', keys: keys.back, label: tr('files', 'tệp'), onTrigger: onCollapseToFiles},
          ]
        : width >= 28
          ? [
              {id: 'scroll', keys: arrows, label: tr('scroll', 'cuộn')},
              {id: 'copy', keys: keys.copy, label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: onCopy},
              {id: 'files', keys: keys.back, label: tr('files', 'tệp'), onTrigger: onCollapseToFiles},
            ]
          : [
              {id: 'scroll', label: arrows},
              {id: 'copy', label: keys.copy, disabled: !hasFile, onTrigger: onCopy},
              {id: 'files', keys: keys.back, label: tr('files', 'tệp'), onTrigger: onCollapseToFiles},
            ];
    const line2: FooterActionItem[] =
      width >= 28
        ? [
            {id: 'source', keys: keys.source, label: tr('source', 'nguồn'), onTrigger: onChangeBase},
            {id: 'prompt', keys: keys.focus, label: 'prompt', onTrigger: onBlur},
          ]
        : [{id: 'prompt', keys: keys.focus, label: 'prompt', onTrigger: onBlur}];
    return [line1, line2];
  }
  const line1: FooterActionItem[] =
    width >= 31
      ? [
          {id: 'files', keys: arrows, label: tr('files', 'tệp')},
          {id: 'open', keys: keys.open, label: tr('open', 'mở'), disabled: !hasFile, onTrigger: onToggleExpanded},
          {id: 'copy', keys: keys.copy, label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: onCopy},
        ]
      : width >= 22
        ? [
            {id: 'files', keys: arrows, label: tr('files', 'tệp')},
            {id: 'open', label: keys.open, disabled: !hasFile, onTrigger: onToggleExpanded},
            {id: 'copy', keys: keys.copy, label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: onCopy},
          ]
        : [
            {id: 'files', label: arrows},
            {id: 'open', label: keys.open, disabled: !hasFile, onTrigger: onToggleExpanded},
            {id: 'copy', label: keys.copy, disabled: !hasFile, onTrigger: onCopy},
          ];
  const line2: FooterActionItem[] =
    width >= 28
      ? [
          {id: 'source', keys: keys.source, label: tr('source', 'nguồn'), onTrigger: onChangeBase},
          {id: 'prompt', keys: keys.focus, label: 'prompt', onTrigger: onBlur},
        ]
      : width >= 21
        ? [
            {id: 'source', label: keys.source, onTrigger: onChangeBase},
            {id: 'prompt', keys: keys.focus, label: 'prompt', onTrigger: onBlur},
          ]
        : [{id: 'prompt', keys: keys.focus, label: 'prompt', onTrigger: onBlur}];
  return [line1, line2];
}
