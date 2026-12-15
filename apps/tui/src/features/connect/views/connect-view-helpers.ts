import type {Integration} from '@cosmew/contracts';
import {safeText} from '../../../ui/primitives/text-line';
import type {ActionPill, FooterActionItem} from '../../../ui/layout/action-bar';
import type {InspectorActionItem} from '../../../ui/layout/master-detail';
import type {PickerItem} from '../../../ui/input/list-picker';
import type {ConnectProviderState} from '../types';

export function buildCopyUrlPills(state: ConnectProviderState, onCopyUrl?: (url: string) => void): ActionPill[] {
  const url = state.authChallenge?.authorizationURL;
  if (!url || !onCopyUrl) return [];
  return [
    {
      id: 'copy-url',
      label: 'Copy sign-in URL',
      hint: 'Ctrl+Y',
      tone: 'accent',
      onTrigger: () => onCopyUrl(url),
    },
  ];
}

export function buildConnectInspectorActions(params: {
  step: ConnectProviderState['step'];
  item: PickerItem | undefined;
  busy: boolean;
  onActivate: (id: string) => void;
  onSwitchView?: (step: 'provider' | 'accounts') => void;
}): InspectorActionItem[] {
  const {step, item, busy, onActivate, onSwitchView} = params;
  const list: InspectorActionItem[] = [];
  if (item && !item.disabled) {
    list.push({
      id: 'select',
      label:
        step === 'provider'
          ? item.id === '__custom'
            ? 'Set up custom provider'
            : `Configure ${safeText(item.label).replace(/^✓\s+/, '')}`
          : `Manage ${safeText(item.label)}`,
      tone: 'accent',
      hint: 'Enter',
      onTrigger: () => {
        if (!busy) onActivate(item.id);
      },
    });
  }
  if (onSwitchView) {
    list.push({
      id: 'switch-view',
      label: step === 'provider' ? 'View connected accounts' : 'Connect a new provider',
      hint: 'Ctrl+A',
      onTrigger: () => onSwitchView(step === 'provider' ? 'accounts' : 'provider'),
    });
  }
  return list;
}

export function buildConnectRootFooterItems(params: {
  step: ConnectProviderState['step'];
  isSplit: boolean;
  detailFocused: boolean;
  actionCursor: number;
  hasInspectorActions: boolean;
  hasDialogCancel: boolean;
  width: number;
  highlighted: PickerItem | undefined;
  busy: boolean;
  hasSwitchView: boolean;
  onInvokeAction: (index: number) => void;
  onFocusMaster: () => void;
  onFocusDetail: () => void;
  onActivateHighlighted: () => void;
  onSwitchView?: (step: 'provider' | 'accounts') => void;
  onCancel: () => void;
}): FooterActionItem[] {
  const {isSplit, detailFocused} = params;
  if (isSplit && detailFocused) {
    return [
      {id: 'nav', keys: '↑/↓', label: 'action'},
      {
        id: 'run',
        keys: 'Enter',
        label: 'run',
        onTrigger: () => params.onInvokeAction(params.actionCursor),
      },
      {
        id: 'back',
        keys: '←/Esc',
        label: 'back',
        onTrigger: params.onFocusMaster,
      },
    ];
  }
  const isProvider = params.step === 'provider';
  const hasCancelBack = params.hasDialogCancel || !isProvider;
  const narrow = params.width < 52;
  const list: FooterActionItem[] = [
    {
      id: 'select',
      keys: 'Enter',
      label: isProvider ? 'select' : 'manage',
      disabled: !params.highlighted || Boolean(params.highlighted.disabled),
      onTrigger: params.onActivateHighlighted,
    },
  ];
  if (params.hasSwitchView && params.onSwitchView) {
    const switchView = params.onSwitchView;
    list.push({
      id: 'switch',
      keys: 'Ctrl+A',
      label: isProvider ? (narrow ? 'accts' : 'accounts') : narrow ? 'prov' : 'providers',
      onTrigger: () => {
        if (!params.busy) switchView(isProvider ? 'accounts' : 'provider');
      },
    });
  }
  if (isSplit && params.hasInspectorActions) {
    list.push({
      id: 'actions',
      keys: '→',
      label: 'actions',
      onTrigger: params.onFocusDetail,
    });
  }
  list.push({
    id: 'cancel',
    keys: 'Esc',
    label: narrow ? '' : hasCancelBack ? 'back' : 'close',
    onTrigger: () => {
      if (!params.busy) params.onCancel();
    },
  });
  return list;
}

export function buildConnectSubStepListFooterItems(params: {
  step: ConnectProviderState['step'];
  highlighted: PickerItem | undefined;
  busy: boolean;
  onActivateHighlighted: () => void;
  onCancel: () => void;
}): FooterActionItem[] {
  const selectLabel =
    params.step === 'confirm' || params.step === 'confirm-remove-provider'
      ? 'confirm'
      : params.step === 'custom-protocol' || params.step === 'custom-auth'
        ? 'next'
        : 'select';
  const backLabel = params.step === 'done' ? 'close' : 'back';
  return [
    {id: 'nav', keys: '↑/↓', label: 'move'},
    {
      id: 'select',
      keys: 'Enter',
      label: selectLabel,
      disabled: !params.highlighted || Boolean(params.highlighted.disabled),
      onTrigger: params.onActivateHighlighted,
    },
    {
      id: 'back',
      keys: 'Esc',
      label: backLabel,
      onTrigger: () => {
        if (!params.busy) params.onCancel();
      },
    },
  ];
}

export function buildConnectSubStepEntryFooterItems(params: {
  state: ConnectProviderState;
  busy: boolean;
  onCopyUrl?: (url: string) => void;
  onCancel: () => void;
}): FooterActionItem[] {
  const {state, busy, onCopyUrl, onCancel} = params;
  const list: FooterActionItem[] = [];
  const authUrl = state.authChallenge?.authorizationURL;
  if (authUrl && onCopyUrl) {
    list.push({
      id: 'copy-url',
      keys: 'Ctrl+Y',
      label: 'copy URL',
      onTrigger: () => {
        if (!busy) onCopyUrl(authUrl);
      },
    });
  }
  const submitLabel =
    state.step === 'secret'
      ? 'save to keyring'
      : state.step === 'oauth'
        ? 'submit'
        : state.step === 'env' || state.step === 'rename' || state.step === 'custom-models-manual'
          ? 'save'
          : 'next';
  list.push({id: 'submit', keys: 'Enter', label: submitLabel});
  list.push({
    id: 'back',
    keys: 'Esc',
    label: state.step === 'oauth' ? 'cancel' : 'back',
    onTrigger: () => {
      if (!busy) onCancel();
    },
  });
  return list;
}

export function computeConnectListVisibleRows(params: {
  state: ConnectProviderState;
  onboardingStep?: string;
  fullScreen: boolean;
  screenBudget: number | undefined;
  width: number;
  terminalRows: number;
  showTopTabs: boolean;
  isSubStep: boolean;
  brokenAccountCount: number;
  infoIntegration: Integration | undefined;
  searchable: boolean;
  choicesLength: number;
  hasMessage: boolean;
  distinctChoiceGroups: number;
  dialogVisibleRows: number | undefined;
  sizeVisibleRows: number;
  onboardingVisibleRows: number | undefined;
  showCatalogCounts: boolean;
}): number {
  const {state, screenBudget, width} = params;
  if (!params.onboardingStep && params.fullScreen && screenBudget) {
    const compactRows = screenBudget < 18;
    const tabRows = params.showTopTabs ? 1 + (width >= 56 ? 1 : 0) : 0;
    const overviewRows = params.showTopTabs
      ? width < 52 && params.brokenAccountCount > 0
        ? 2
        : width < 44
          ? 2
          : 1
      : 0;
    const breadcrumbRows = params.isSubStep ? 1 : 0;
    const infoRows =
      (params.infoIntegration?.modelsDev
        ? 1 + (width < 60 ? 1 : 0) + (params.infoIntegration.modelsDev.env.length > 0 ? 1 : 0)
        : 0) +
      (state.step === 'done' && state.verificationSummary ? 1 : 0) +
      (state.step === 'confirm' || state.step === 'confirm-remove-provider' ? 1 : 0);
    const showsSearch = params.searchable && (state.step === 'provider' || params.choicesLength > 8);
    const searchRows = showsSearch ? (compactRows ? 1 : 3) : 0;
    const messageRows = params.hasMessage ? 1 : 0;
    const footerRows = (!compactRows ? 1 : 0) + 1;
    const groupAndOverflow = Math.min(compactRows ? 2 : 3, params.distinctChoiceGroups) + (compactRows ? 1 : 2);
    const chrome =
      2 + tabRows + overviewRows + breadcrumbRows + infoRows + searchRows + messageRows + footerRows + groupAndOverflow;
    const computed = Math.max(2, screenBudget - chrome);
    return params.dialogVisibleRows !== undefined ? Math.min(params.sizeVisibleRows, computed) : computed;
  }
  return params.showCatalogCounts && params.terminalRows < 18
    ? Math.min(params.onboardingVisibleRows ?? 8, Math.max(2, params.terminalRows - (params.showTopTabs ? 13 : 12)))
    : (params.onboardingVisibleRows ?? params.sizeVisibleRows);
}
