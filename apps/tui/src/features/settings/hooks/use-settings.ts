import {batch, createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import {
  configurationRows,
  SETTINGS_SECTIONS,
  SETTINGS_TABS,
  statsFields,
  statusFields,
  untrustedSettingsSummary,
  type ConfigurationAction,
  type ConfigurationRow,
  type SettingsSection,
  type SettingsTab,
} from '../logic';
import {useClient} from '../../../contexts/client';
import {useInputEnabled} from '../../../contexts/input-scope';
import {createKeybindings as useKeybindings, type KeybindingOptions} from '../../../contexts/keymap';
import {useOverlay} from '../../../contexts/overlay';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTheme} from '../../../contexts/theme';
import {useUiLanguage} from '../../../contexts/ui-language';
import {useWorkspaceReportClient} from '../../../contexts/workspace-report';
import {canSplitMasterDetail, useMasterDetailFocus} from '../../../ui/layout/master-detail';
import {useDialogFullScreen, useDialogRows} from '../../../ui/dialog/dialog-layout';
import type {FooterActionItem} from '../../../ui/layout/action-bar';
import {useDialogRefresh, useDialogSize, useDialogTask} from '../../../ui/dialog/picker-dialog';
import {useSettingsCopy} from '../copy';
import {
  buildConfigEditFooterItems,
  buildConfigInspectorActions,
  buildConfigNavFooterItems,
  buildSettingsStudioTabs,
  createSafeReportClient,
  describeSettingControl,
  formatRowDescription,
  formatRowScope,
  formatRowValue,
  metaValueTone,
  rowValueTone,
} from '../helpers';
import type {SectionedConfigRow, SettingsDialogProps, SettingsScope, SettingsSubdialogs} from '../types';
import {useSettingsMutations} from './use-settings-mutations';

const useTextInput = (handler: NonNullable<KeybindingOptions['onKey']>) => useKeybindings({}, {onKey: handler});

export function useSettings(props: SettingsDialogProps, subdialogs: SettingsSubdialogs) {
  const onNavigate = (action: ConfigurationAction) => props.onNavigate?.(action);
  const initialTab = props.initialTab ?? 'Config';
  const client = useClient();
  const reportClient = useWorkspaceReportClient();
  const safeReportClient = createSafeReportClient(reportClient);
  const router = useOverlay();
  const {language} = useUiLanguage();
  const copy = useSettingsCopy();
  const vietnamese = () => language() === 'vi';
  const inputEnabled = useInputEnabled();
  const theme = useTheme();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const totalRows = () => dialogRows() ?? terminal().rows;
  const showDetailLine = () => totalRows() >= 20;
  const {refresh, revision} = useDialogRefresh();
  const task = useDialogTask();

  const [tab, setTab] = createSignal<SettingsTab>(initialTab);
  const [cursor, setCursor] = createSignal(0);
  const [highlightedIndex, setHighlightedIndex] = createSignal(0);
  const [scope, setScope] = createSignal<SettingsScope>('global');
  const [details, setDetails] = createSignal(false);
  const [activeSection, setActiveSection] = createSignal<SettingsSection>('General');

  const toggleScope = () => setScope(s => (s === 'global' ? 'project' : 'global'));

  const mutations = useSettingsMutations({
    client,
    engine: theme.engine,
    task,
    refresh,
    copy,
    width: () => size.width,
    isStreaming: () => Boolean(props.isStreaming),
    scope,
    rows: () => rows(),
    onNavigate,
    subdialogs,
  });

  createEffect(() => {
    if (tab() === 'Usage') mutations.refreshQuota();
  });
  createEffect(() => {
    if (tab() !== 'Usage') return;
    const timer = setInterval(refresh, 30_000);
    (timer as {unref?: () => void}).unref?.();
    onCleanup(() => clearInterval(timer));
  });

  const selectTab = (next: SettingsTab) => {
    if (next === tab()) return;
    batch(() => {
      setDetails(false);
      setTab(next);
    });
  };
  const switchTab = (delta: number) => {
    selectTab(SETTINGS_TABS[(SETTINGS_TABS.indexOf(tab()) + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length]!);
  };

  useTextInput((input, key) => {
    if (key.eventType === 'release') return;
    if (key.ctrl && input === 'g') toggleScope();
    else if (!key.ctrl && !key.meta && input.toLowerCase() === 'd' && (tab() === 'Status' || tab() === 'Usage')) {
      setDetails(v => !v);
    } else if (!key.ctrl && !key.meta && input.toLowerCase() === 'r' && tab() === 'Usage') mutations.refreshQuota();
  });

  // Trong Settings, chỉ Tab / Shift+Tab mới chuyển trang; ←/→ chỉ thay đổi giá trị mục đang chọn.
  useKeybindings({
    Tabs: {
      'tabs:next': stroke => (stroke.key === 'right' ? false : switchTab(1)),
      'tabs:previous': stroke => (stroke.key === 'left' ? false : switchTab(-1)),
    },
  });
  // Chặn tiêu thụ ←/→ trên các tab không phải Config để phím mũi tên không bao giờ chuyển trang trong Settings.
  useKeybindings(
    {
      Settings: {
        'settings:previous': () => {},
        'settings:next': () => {},
      },
    },
    {isActive: () => tab() !== 'Config'},
  );

  const untrusted = createMemo(() => {
    revision();
    return untrustedSettingsSummary(client);
  });
  const untrustedScopes = () => untrusted().scopes.map(copy).join(', ');
  useKeybindings(
    {
      Select: {
        'select:accept': () => {
          onNavigate('permissions');
        },
      },
    },
    {isActive: () => tab() === 'Status' && untrusted().count > 0 && !task.busy()},
  );

  const rows = createMemo<SectionedConfigRow[]>(() => {
    revision();
    const currentOverrides = mutations.overrides();
    const appearance = mutations.activeAppearance();
    return tab() === 'Config'
      ? SETTINGS_SECTIONS.flatMap(section =>
          configurationRows(client, section, appearance, theme.mode, currentOverrides, language()).map(row => ({
            ...row,
            section,
          })),
        )
      : [];
  });
  const highlightedRow = () => rows()[highlightedIndex()];
  const hasShadowedAppearance = createMemo(() =>
    rows().some(row => row.section === 'Appearance' && row.source === 'workspace'),
  );
  const fields = createMemo(() => {
    revision();
    return tab() === 'Status' ? statusFields(client) : tab() === 'Stats' ? statsFields(reportClient) : [];
  });
  const persistenceNotice = createMemo(() => {
    revision();
    return client.appearanceNotices().map(copy).join(' ');
  });
  const statusMessage = () => {
    const notice = task.message() || persistenceNotice();
    return mutations.inlineMessage() ?? (notice ? {text: notice, tone: 'warning' as const} : undefined);
  };

  const rowScope = (row: SectionedConfigRow) => formatRowScope(row, scope(), copy);
  const rowValue = (row: ConfigurationRow) => formatRowValue(row, vietnamese(), untrusted().count, copy);
  const rowDescription = (row: ConfigurationRow) =>
    formatRowDescription(row, vietnamese(), untrusted().count, untrustedScopes(), copy);
  const describeControl = (row: SectionedConfigRow) => describeSettingControl(row, mutations.activeAppearance(), copy);

  const narrow = () => size.width < 64;
  const page = () => tab() + (details() ? '-details' : '');
  const configSplit = () =>
    tab() === 'Config' && fullScreen() && canSplitMasterDetail(Math.max(20, size.width - 2), totalRows(), 92, 18);

  const configActions = createMemo(() => {
    const row = highlightedRow();
    return buildConfigInspectorActions({
      row,
      index: highlightedIndex(),
      appearance: mutations.activeAppearance(),
      scope: scope(),
      vietnamese: vietnamese(),
      copy,
      rowValueText: row ? rowValue(row) : '',
      onStep: mutations.step,
      onActivate: mutations.activate,
      onToggleScope: toggleScope,
    });
  });

  const focus = useMasterDetailFocus({enabled: configSplit, actions: configActions});
  const studioTabs = createMemo(() => buildSettingsStudioTabs(untrusted().count, vietnamese(), copy));

  const configPickerItems = createMemo(() =>
    rows().map((row, index) => ({
      id: String(index),
      label: copy(row.label),
      description: rowValue(row),
      descriptionTone: rowValueTone(row),
      group: copy(row.section),
      keywords: vietnamese() ? `${row.label} ${row.section}` : undefined,
      section: row.section,
    })),
  );

  const configEditFooterItems = createMemo(() =>
    buildConfigEditFooterItems({
      narrow: narrow(),
      configSplit: configSplit(),
      copy,
      onFocusDetail: () => focus.focusDetail(0),
    }),
  );
  const configNavFooterItems = createMemo(() =>
    buildConfigNavFooterItems({
      narrow: narrow(),
      copy,
      onSwitchTab: () => switchTab(1),
      onToggleScope: toggleScope,
      onClose: () => router.close(),
    }),
  );
  const configDetailFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'action', keys: '↑/↓', label: copy('action')},
    {
      id: 'apply',
      keys: 'Enter',
      label: copy('apply'),
      disabled: task.busy() || configActions().length === 0,
      onTrigger: () => focus.invokeAction(focus.actionCursor()),
    },
    {id: 'back', keys: 'Alt+←/Esc', label: copy('back to list'), onTrigger: () => focus.focusMaster()},
  ]);
  const nonConfigNavigationFooter = createMemo<FooterActionItem[]>(() => [
    {id: 'pages', keys: narrow() ? 'Tab' : 'Tab/Shift+Tab', label: copy('pages'), onTrigger: () => switchTab(1)},
    {id: 'close', keys: 'Esc', label: copy('to close'), onTrigger: () => router.close()},
  ]);
  const detailFooterItems = createMemo<FooterActionItem[]>(() => [
    {
      id: 'details',
      keys: 'd',
      label: copy(details() ? 'summary' : 'details'),
      onTrigger: () => setDetails(v => !v),
    },
    ...(tab() === 'Usage'
      ? [{id: 'refresh-quota', keys: 'r', label: copy('refresh quota'), onTrigger: () => mutations.refreshQuota()}]
      : []),
  ]);

  return {
    client,
    safeReportClient,
    router,
    copy,
    vietnamese,
    inputEnabled,
    size,
    fullScreen,
    totalRows,
    showDetailLine,
    revision,
    task,
    tab,
    selectTab,
    cursor,
    setCursor,
    setHighlightedIndex,
    scope,
    toggleScope,
    activeSection,
    setActiveSection,
    untrusted,
    untrustedScopes,
    highlightedRow,
    hasShadowedAppearance,
    fields,
    statusMessage,
    rowScope,
    rowValue,
    rowDescription,
    metaValueTone,
    describeControl,
    narrow,
    page,
    configSplit,
    configActions,
    focus,
    studioTabs,
    configPickerItems,
    configEditFooterItems,
    configNavFooterItems,
    configDetailFooterItems,
    nonConfigNavigationFooter,
    detailFooterItems,
    step: mutations.step,
    activate: mutations.activate,
    onNavigate,
  };
}

export type SettingsState = ReturnType<typeof useSettings>;
