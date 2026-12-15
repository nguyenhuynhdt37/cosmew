import type {OpenDialogFooterAction, OpenDialogTabItem} from '../open-dialog';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from './types';

export interface BuildSelectFooterActionsParams<T, TTab extends string> {
  current: OpenDialogSelectOption<T> | undefined;
  tabs?: readonly OpenDialogTabItem<TTab>[];
  hasSelectTab: boolean;
  keybinds?: readonly OpenDialogSelectKeybind<T>[];
  spaceMode: 'always' | 'whenEmpty' | 'off';
  hasSpaceHandler: boolean;
  spaceLabel?: string | ((active: OpenDialogSelectOption<T> | undefined) => string | undefined);
  selectLabel?: string | ((active: OpenDialogSelectOption<T> | undefined) => string | undefined);
  queryLength: number;
  tr: (en: string, vi: string) => string;
  cycleTabs: (delta: 1 | -1) => boolean;
  triggerSpace: () => boolean;
  activate: (option: OpenDialogSelectOption<T> | undefined) => void;
}

export function buildSelectFooterActions<T, TTab extends string>(
  params: BuildSelectFooterActionsParams<T, TTab>,
): {secondary: OpenDialogFooterAction[]; primary: OpenDialogFooterAction[]} {
  const {current, tr} = params;
  const secondary: OpenDialogFooterAction[] = [];
  const primary: OpenDialogFooterAction[] = [];

  if (params.tabs && params.tabs.length > 1 && params.hasSelectTab) {
    secondary.push({
      id: 'tab-cycle',
      title: tr('view', 'đổi tab'),
      keybind: 'tab',
      onTrigger: () => {
        params.cycleTabs(1);
      },
    });
  }

  for (const kb of params.keybinds ?? []) {
    const hidden = typeof kb.hidden === 'function' ? kb.hidden(current) : Boolean(kb.hidden);
    if (hidden) continue;
    const disabled = typeof kb.disabled === 'function' ? kb.disabled(current) : Boolean(kb.disabled);
    const item: OpenDialogFooterAction = {
      id: kb.id,
      title: kb.title,
      keybind: kb.keybindLabel ?? kb.chord,
      tone: kb.tone,
      disabled,
      onTrigger: () => {
        kb.onTrigger(current);
      },
    };
    if (kb.placement === 'primary') primary.push(item);
    else secondary.push(item);
  }

  if (params.spaceMode !== 'off' && params.hasSpaceHandler) {
    const label =
      typeof params.spaceLabel === 'function'
        ? params.spaceLabel(current)
        : (params.spaceLabel ?? tr('toggle', 'bật/tắt'));
    if (label) {
      primary.push({
        id: 'space-toggle',
        title: label,
        keybind: params.spaceMode === 'whenEmpty' && params.queryLength > 0 ? 'ctrl+space' : 'space',
        disabled: !current || Boolean(current.disabled),
        onTrigger: () => {
          params.triggerSpace();
        },
      });
    }
  }

  const enterLabel =
    typeof params.selectLabel === 'function'
      ? params.selectLabel(current)
      : (params.selectLabel ?? tr('select', 'chọn'));
  if (enterLabel) {
    primary.push({
      id: 'enter-select',
      title: enterLabel,
      keybind: 'enter',
      tone: 'accent',
      disabled: !current || Boolean(current.disabled),
      onTrigger: () => {
        params.activate(current);
      },
    });
  }

  return {secondary, primary};
}
