/** @jsxImportSource @opentui/solid */
import {verificationModeSchema, type AppearanceConfig} from '@cosmew/contracts';
import type {MouseEvent} from '@opentui/core';
import {useWorkspaceReportClient} from '../../hooks/workspace-report';
import {callClient, isRemoteClient} from '../../hooks/client-call';
import {useInputEnabled} from '../../contexts/input-scope';
import {useOverlay} from '../../contexts/overlay';
import {ThemesDialog} from '../themes';
import {SandboxDialog} from '../sandbox';
import {batch, createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings as useKeybindings} from '../../contexts/keymap';
const useTextInput = (handler: NonNullable<import('../../contexts/keymap').KeybindingOptions['onKey']>) =>
  useKeybindings(
    {},
    {
      onKey: handler,
    },
  );
import {useTheme} from '../../contexts/theme';
import {useTerminalSize} from '../../contexts/terminal-size';
import {
  Box,
  ClickableFooterBar,
  DialogBody,
  DialogFrame,
  InspectorActions,
  ListPicker,
  MasterDetailPane,
  StudioMetaGrid,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
  safeText,
  Text,
  TextLine,
  canSplitMasterDetail,
  useDialogBodyRows,
  useDialogFullScreen,
  useDialogRows,
  useMasterDetailFocus,
  wrapText,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioMetaRow,
  type StudioOverviewTone,
  type StudioTabItem,
} from '../../ui';
import {describeDialogError, useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {reportRows} from '../../../core/features/usage/logic';
import {
  configurationRows,
  isInlineValueAction,
  SETTINGS_SECTIONS,
  SETTINGS_TABS,
  stepAgentMode,
  stepAppearanceSetting,
  stepBudget,
  statusFields,
  statsFields,
  quotaAccounts,
  untrustedSettingsSummary,
  type BudgetAction,
  type ConfigurationAction,
  type ConfigurationOverrides,
  type ConfigurationRow,
  type SettingsSection,
  type SettingsTab,
} from '../../../core/features/settings/logic';
import {SettingsFields, UsageOverview} from './overview';
export {configurationRows, SETTINGS_SECTIONS, settingsRows, clampStep} from '../../../core/features/settings/logic';
export interface SettingsDialogProps extends DialogProps {
  onNavigate?: (action: ConfigurationAction) => void;
  isStreaming?: boolean;
  /** Kept for the host: every section is one searchable list now (spec 7). */
  initialSection?: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
  /** Tab shown first: `/config` Config, `/status` Status, `/usage` Usage, `/cost` Stats. */
  initialTab?: SettingsTab;
}
function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

export function SettingsDialog(input: SettingsDialogProps) {
  const props = input;
  const onNavigate = (action: ConfigurationAction) => input.onNavigate?.(action);
  const initialTab = input.initialTab ?? 'Config';
  const client = useClient();
  const reportClient = useWorkspaceReportClient();
  const safeReportClient = isRemoteClient(reportClient)
    ? reportClient
    : new Proxy(reportClient, {
        get(target, key, receiver) {
          if (key === 'getWorkspaceDiff') {
            return () => {
              try {
                return target.getWorkspaceDiff();
              } catch {
                return null;
              }
            };
          }
          const value = Reflect.get(target, key, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
  const router = useOverlay();
  const inputEnabled = useInputEnabled();
  const theme = useTheme();
  const engine = theme.engine;
  const color = theme.color;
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
  const [scope, setScope] = createSignal<'global' | 'project'>('global');
  const [details, setDetails] = createSignal(false);
  const [activeSection, setActiveSection] = createSignal<SettingsSection>('General');
  const [overrides, setOverrides] = createSignal<ConfigurationOverrides>({});
  const [appearanceOverride, setAppearanceOverride] = createSignal<AppearanceConfig | undefined>(undefined);
  const [inlineMessage, setInlineMessage] = createSignal<{text: string; tone: 'error' | 'warning'} | undefined>(
    undefined,
  );
  let mounted = true;
  const mutationTokens = new Map<string, number>();
  const deferredSaves = new Map<string, {timer: ReturnType<typeof setTimeout>; flush: () => void}>();
  const nextToken = (key: string) => {
    const token = (mutationTokens.get(key) ?? 0) + 1;
    mutationTokens.set(key, token);
    return token;
  };
  const isCurrent = (key: string, token: number) => mutationTokens.get(key) === token;
  const runBackground = (
    key: string,
    token: number,
    persist: () => Promise<unknown>,
    onSuccess: () => void,
    onFailure: (error: unknown) => void,
  ) => {
    const existing = deferredSaves.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      deferredSaves.delete(key);
    }
    const execute = () => {
      deferredSaves.delete(key);
      let work: Promise<unknown>;
      try {
        work = Promise.resolve(persist());
      } catch (error) {
        work = Promise.reject(error);
      }
      void work.then(
        () => {
          if (!mounted || !isCurrent(key, token)) return;
          onSuccess();
          refresh();
        },
        error => {
          if (!mounted || !isCurrent(key, token)) return;
          onFailure(error);
          refresh();
        },
      );
    };
    if (isRemoteClient(client)) {
      queueMicrotask(() => {
        if (isCurrent(key, token)) execute();
      });
      return;
    }
    // In-process writes hit settings.json synchronously; paint the optimistic row first, then persist.
    const timer = setTimeout(() => {
      if (isCurrent(key, token)) execute();
    }, 0);
    deferredSaves.set(key, {timer, flush: execute});
  };
  const quotaRequest: {
    current: AbortController | null;
  } = {
    current: null,
  };
  const refreshQuota = () => {
    if (quotaRequest.current) return;
    const abort = new AbortController();
    quotaRequest.current = abort;
    void client
      .refreshLimits(abort.signal)
      .catch(() => {})
      .finally(() => {
        if (quotaRequest.current === abort) quotaRequest.current = null;
        if (!abort.signal.aborted) refresh();
      });
  };
  onCleanup(() => {
    mounted = false;
    quotaRequest.current?.abort();
    quotaRequest.current = null;
    // Flush queued in-process saves so pressing Enter/←/→ then Esc immediately never loses a toggle.
    for (const entry of [...deferredSaves.values()]) {
      clearTimeout(entry.timer);
      entry.flush();
    }
    deferredSaves.clear();
  });
  createEffect(() => {
    if (tab() === 'Usage') refreshQuota();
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
    if (key.ctrl && input === 'g') setScope(s => (s === 'global' ? 'project' : 'global'));
    else if (!key.ctrl && !key.meta && input.toLowerCase() === 'd' && (tab() === 'Status' || tab() === 'Usage')) {
      setDetails(v => !v);
    } else if (!key.ctrl && !key.meta && input.toLowerCase() === 'r' && tab() === 'Usage') refreshQuota();
  });
  // In Settings, only Tab / Shift+Tab switch pages; ←/→ only change the selected setting value.
  useKeybindings({
    Tabs: {
      'tabs:next': stroke => (stroke.key === 'right' ? false : switchTab(1)),
      'tabs:previous': stroke => (stroke.key === 'left' ? false : switchTab(-1)),
    },
  });
  // Consume ←/→ on non-Config tabs so arrows never switch pages anywhere in Settings.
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
  const activeAppearance = () => appearanceOverride() ?? engine.getActiveAppearance();
  const rows = createMemo(() => {
    revision();
    const currentOverrides = overrides();
    const appearance = activeAppearance();
    return tab() === 'Config'
      ? SETTINGS_SECTIONS.flatMap(section =>
          configurationRows(client, section, appearance, theme.mode, currentOverrides).map(row => ({...row, section})),
        )
      : [];
  });
  const highlightedRow = () => rows()[highlightedIndex()];
  const hasShadowedAppearance = createMemo(() =>
    rows().some(row => row.section === 'Appearance' && row.source === 'workspace'),
  );
  const formatRowScope = (row: ConfigurationRow & {section: SettingsSection}) => {
    if (row.section === 'Appearance') {
      if (scope() === 'project') return 'This session (session override)';
      if (row.source === 'workspace') return 'Global (shadowed by session override)';
      return 'Global';
    }
    if (row.source === 'session override') return 'This session (session override)';
    if (row.scope === 'session' || row.source === 'session' || row.source === 'session only') return 'This session';
    if (row.scope === 'readonly') return 'Read-only';
    return 'Global';
  };
  const fields = createMemo(() => {
    revision();
    return tab() === 'Status' ? statusFields(client) : tab() === 'Stats' ? statsFields(reportClient) : [];
  });
  const clearPreferenceOverride = (action: keyof import('@cosmew/sdk').UserPreferences) => {
    setOverrides(prev => {
      if (!prev.userPreferences || !(action in prev.userPreferences)) return prev;
      const nextPrefs = {...prev.userPreferences};
      delete nextPrefs[action];
      return {...prev, userPreferences: Object.keys(nextPrefs).length ? nextPrefs : undefined};
    });
  };
  const applyInline = (row: ReturnType<typeof rows>[number], delta: 1 | -1): boolean => {
    const action = row.action;
    if (!action) return false;
    if (action === 'displayMode') {
      const current = overrides().userPreferences?.displayMode ?? client.userPreferences().displayMode ?? 'fullscreen';
      const next = current === 'inline' ? 'fullscreen' : 'inline';
      const key = 'pref:displayMode';
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, userPreferences: {...prev.userPreferences, displayMode: next}}));
      runBackground(
        key,
        token,
        () => callClient(client, 'updateUserPreferences', {displayMode: next}),
        () => {
          clearPreferenceOverride('displayMode');
          const notices = client.appearanceNotices().join(' ');
          if (notices) setInlineMessage({text: notices, tone: 'warning'});
        },
        error => {
          clearPreferenceOverride('displayMode');
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (
      action === 'autoCompact' ||
      action === 'autoFormat' ||
      action === 'verbose' ||
      action === 'showTurnDuration' ||
      action === 'learnFromMistakes' ||
      action === 'desktopNotifications'
    ) {
      const current = overrides().userPreferences?.[action] ?? client.userPreferences()[action] ?? true;
      const next = !current;
      const key = `pref:${action}`;
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, userPreferences: {...prev.userPreferences, [action]: next}}));
      runBackground(
        key,
        token,
        () => callClient(client, 'updateUserPreferences', {[action]: next}),
        () => {
          clearPreferenceOverride(action);
          const notices = client.appearanceNotices().join(' ');
          if (notices) setInlineMessage({text: notices, tone: 'warning'});
        },
        error => {
          clearPreferenceOverride(action);
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (input.isStreaming && action !== 'sandbox' && !action.startsWith('appearance-')) {
      setInlineMessage({text: 'Wait for the active turn before changing agent settings.', tone: 'warning'});
      return true;
    }
    if (action === 'verification') {
      const modes = verificationModeSchema.options;
      const current = overrides().verificationMode ?? client.verification().settingsMode;
      const next = modes[(modes.indexOf(current) + delta + modes.length) % modes.length]!;
      const token = nextToken(action);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, verificationMode: next}));
      runBackground(
        action,
        token,
        () => callClient(client, 'setVerificationMode', next, 'user'),
        () => setOverrides(prev => ({...prev, verificationMode: undefined})),
        error => {
          setOverrides(prev => ({...prev, verificationMode: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action === 'editor-mode') {
      const current = overrides().editorMode ?? client.editorMode();
      const next = current === 'vim' ? 'normal' : 'vim';
      const key = 'editor-mode';
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, editorMode: next}));
      runBackground(
        key,
        token,
        () => callClient(client, 'setEditorMode', next),
        () => setOverrides(prev => ({...prev, editorMode: undefined})),
        error => {
          setOverrides(prev => ({...prev, editorMode: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action === 'mode') {
      const current = overrides().mode ?? client.mode();
      const next = stepAgentMode(current, delta);
      const key = 'mode';
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, mode: next}));
      runBackground(
        key,
        token,
        () => callClient(client, 'setMode', next),
        () => setOverrides(prev => ({...prev, mode: undefined})),
        error => {
          setOverrides(prev => ({...prev, mode: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action.startsWith('budget-')) {
      const current = overrides().turnBudget ? overrides().turnBudget!.value : client.turnBudget();
      const next = stepBudget(action as BudgetAction, current, delta);
      const key = 'turnBudget';
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, turnBudget: {value: next}}));
      runBackground(
        key,
        token,
        () => callClient(client, 'setDefaultTurnBudget', next),
        () => setOverrides(prev => ({...prev, turnBudget: undefined})),
        error => {
          setOverrides(prev => ({...prev, turnBudget: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action.startsWith('appearance-')) {
      const index = Number(action.slice(11));
      const app = activeAppearance();
      const stepped = stepAppearanceSetting(index, app, delta);
      if (!stepped) return false;
      const key = 'appearance';
      const token = nextToken(key);
      const targetScope = scope();
      task.setMessage('');
      setInlineMessage(undefined);
      setAppearanceOverride(stepped.next);
      runBackground(
        key,
        token,
        () =>
          stepped.kind === 'mode'
            ? engine.setMode(stepped.mode, targetScope)
            : stepped.kind === 'animation'
              ? engine.updateAnimation(stepped.patch, targetScope)
              : engine.updateAppearance(stepped.patch, targetScope),
        () => setAppearanceOverride(undefined),
        error => {
          setAppearanceOverride(undefined);
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    return false;
  };
  const step = (index: number, delta: 1 | -1) => {
    const row = rows()[index];
    if (!row || row.disabled) return;
    if (!isInlineValueAction(row.action, activeAppearance())) return;
    applyInline(row, delta);
  };
  const activate = (index: number) => {
    const row = rows()[index];
    if (!row) return;
    if (row.disabled) {
      setInlineMessage({text: row.disabled, tone: 'warning'});
      return;
    }
    const action = row.action;
    if (!action) return;
    if (isInlineValueAction(action, activeAppearance())) {
      applyInline(row, 1);
      return;
    }
    void task.run(async () => {
      setInlineMessage(undefined);
      if (input.isStreaming && action !== 'sandbox' && action !== 'keybindings' && !action.startsWith('appearance-')) {
        setInlineMessage({text: 'Wait for the active turn before changing agent settings.', tone: 'warning'});
        return;
      }
      if (action === 'sandbox') {
        router.push('sandbox', () => <SandboxDialog width={size.width} />);
        return;
      }
      if (action === 'appearance-0' || action === 'appearance-1') {
        router.push('themes', () => <ThemesDialog {...props} scope={scope()} />);
        return;
      }
      onNavigate(action);
      refresh();
    });
  };
  const statusMessage = () =>
    inlineMessage() ?? (task.message() ? {text: task.message(), tone: 'warning' as const} : undefined);
  const muted = () => color('foregroundMuted');
  const valueTone = (row: ReturnType<typeof rows>[number]): 'warning' | 'success' | 'dim' | 'command' => {
    if (row.label === 'Untrusted repository settings') return 'warning';
    if (row.action === 'sandbox') return row.value === 'Enabled' ? 'success' : 'warning';
    if (row.disabled || ['OFF', 'DISABLED', 'COLLAPSED'].includes(row.value)) return 'dim';
    if (['ON', 'ENABLED', 'VISIBLE'].includes(row.value)) return 'success';
    return 'command';
  };
  const metaValueTone = (row: ReturnType<typeof rows>[number]): StudioOverviewTone => {
    const tone = valueTone(row);
    if (tone === 'warning') return 'warning';
    if (tone === 'success') return 'success';
    if (tone === 'dim') return 'foregroundMuted';
    return 'info';
  };
  const describeControl = (row: ReturnType<typeof rows>[number]): {label: string; tone?: StudioOverviewTone} => {
    if (row.disabled) return {label: 'Unavailable', tone: 'warning'};
    if (!row.action) return {label: 'Read-only', tone: 'foregroundMuted'};
    if (isInlineValueAction(row.action, activeAppearance())) return {label: '←/→ or Enter to cycle'};
    return {label: 'Enter to open'};
  };
  const narrow = () => size.width < 64;
  const page = () => tab() + (details() ? '-details' : '');
  const configSplit = () =>
    tab() === 'Config' && fullScreen() && canSplitMasterDetail(Math.max(20, size.width - 2), totalRows(), 92, 18);

  const configActions = createMemo<InspectorActionItem[]>(() => {
    const row = highlightedRow();
    if (!row) return [];
    const list: InspectorActionItem[] = [];
    const idx = highlightedIndex();
    if (!row.disabled && row.action) {
      if (isInlineValueAction(row.action, activeAppearance())) {
        list.push({
          id: 'next',
          label: `Change / Next value (${row.value})`,
          tone: 'accent',
          hint: '→ or Enter',
          onTrigger: () => step(idx, 1),
        });
        list.push({
          id: 'prev',
          label: 'Previous value',
          hint: '←',
          onTrigger: () => step(idx, -1),
        });
      } else {
        list.push({
          id: 'open',
          label: `Open ${row.label}…`,
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => activate(idx),
        });
      }
    }
    if (row.section === 'Appearance') {
      list.push({
        id: 'scope',
        label: `Switch scope to ${scope() === 'global' ? 'project (session only)' : 'global'}`,
        hint: 'Ctrl+G',
        onTrigger: () => setScope(s => (s === 'global' ? 'project' : 'global')),
      });
    }
    return list;
  });

  const focus = useMasterDetailFocus({
    enabled: configSplit,
    actions: configActions,
  });

  const studioTabs = createMemo<readonly StudioTabItem<SettingsTab>[]>(() => {
    const untrustedCount = untrusted().count;
    return SETTINGS_TABS.map(id => ({
      id,
      label: id,
      ...(id === 'Status' && untrustedCount > 0 ? {count: untrustedCount, attention: true} : {}),
    }));
  });

  const configPickerItems = createMemo(() =>
    rows().map((row, index) => ({
      id: String(index),
      label: row.label,
      description: row.value,
      descriptionTone: valueTone(row),
      group: row.section,
      section: row.section,
    })),
  );

  const configEditFooterItems = createMemo<FooterActionItem[]>(() =>
    narrow()
      ? [
          {id: 'move', keys: '↑/↓', label: 'move'},
          {id: 'change', keys: '←/→', label: 'change'},
          {id: 'search', keys: '/', label: 'search'},
        ]
      : [
          {id: 'move', keys: '↑/↓', label: 'move'},
          {id: 'change', keys: '←/→/Enter', label: 'change'},
          ...(configSplit()
            ? [
                {
                  id: 'actions',
                  keys: 'Alt+→',
                  label: 'actions',
                  onTrigger: () => {
                    focus.focusDetail(0);
                  },
                },
              ]
            : []),
          {id: 'search', keys: '/', label: 'search'},
        ],
  );

  const configNavFooterItems = createMemo<FooterActionItem[]>(() => [
    {
      id: 'pages',
      keys: narrow() ? 'Tab' : 'Tab/Shift+Tab',
      label: 'pages',
      onTrigger: () => {
        switchTab(1);
      },
    },
    {
      id: 'scope',
      keys: 'Ctrl+G',
      label: narrow() ? 'scope' : 'appearance scope',
      onTrigger: () => {
        setScope(s => (s === 'global' ? 'project' : 'global'));
      },
    },
    {
      id: 'close',
      keys: 'Esc',
      label: narrow() ? 'close' : 'to close',
      onTrigger: () => {
        router.close();
      },
    },
  ]);

  const configDetailFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'action', keys: '↑/↓', label: 'action'},
    {
      id: 'apply',
      keys: 'Enter',
      label: 'apply',
      disabled: task.busy() || configActions().length === 0,
      onTrigger: () => {
        focus.invokeAction(focus.actionCursor());
      },
    },
    {
      id: 'back',
      keys: 'Alt+←/Esc',
      label: 'back to list',
      onTrigger: () => {
        focus.focusMaster();
      },
    },
  ]);

  const nonConfigNavigationFooter = createMemo<FooterActionItem[]>(() => [
    {
      id: 'pages',
      keys: narrow() ? 'Tab' : 'Tab/Shift+Tab',
      label: 'pages',
      onTrigger: () => {
        switchTab(1);
      },
    },
    {
      id: 'close',
      keys: 'Esc',
      label: 'to close',
      onTrigger: () => {
        router.close();
      },
    },
  ]);

  const detailFooterItems = createMemo<FooterActionItem[]>(() => [
    {
      id: 'details',
      keys: 'd',
      label: details() ? 'summary' : 'details',
      onTrigger: () => {
        setDetails(v => !v);
      },
    },
    ...(tab() === 'Usage'
      ? [
          {
            id: 'refresh-quota',
            keys: 'r',
            label: 'refresh quota',
            onTrigger: () => {
              refreshQuota();
            },
          },
        ]
      : []),
  ]);

  return (
    <DialogFrame
      width={size.width}
      ruleGlyph="▔"
      header={{title: 'Settings'}}
      onClose={() => router.close()}
      subject={
        <>
          <StudioTabs
            tabs={studioTabs()}
            selected={tab()}
            onSelect={selectTab}
            width={Math.max(20, size.width - 2)}
            showHint={totalRows() >= 22 && !narrow()}
            hint="Tab/Shift+Tab switch · Click any tab"
          />
          <Show when={tab() === 'Config'}>
            <Box justifyContent="space-between" columnGap={2}>
              <TextLine bold color={color('accent')} wrap="truncate-end">
                {activeSection()}
              </TextLine>
              <Box
                flexShrink={1}
                minWidth={0}
                onMouseDown={event => {
                  if (!isPrimaryClick(event)) return;
                  event.stopPropagation();
                  if (inputEnabled()) setScope(s => (s === 'global' ? 'project' : 'global'));
                }}
              >
                <TextLine color={muted()} wrap="truncate-end">
                  {narrow()
                    ? `Appearance scope: ${scope()}`
                    : `Appearance scope: ${scope() === 'project' ? 'project (session only)' : hasShadowedAppearance() ? 'global (session override active)' : scope()}`}
                </TextLine>
              </Box>
            </Box>
          </Show>
          <Show when={(tab() === 'Config' || tab() === 'Status') && untrusted().count > 0}>
            <Box
              minWidth={0}
              onMouseDown={event => {
                if (!isPrimaryClick(event)) return;
                event.stopPropagation();
                if (inputEnabled() && !task.busy()) onNavigate('permissions');
              }}
            >
              <TextLine wrap="truncate-end" color={color('warning')}>
                {`⚠ Untrusted ${untrusted().scopes.join(', ')} — press Enter to review in /permissions`}
              </TextLine>
            </Box>
          </Show>
        </>
      }
      body={
        <Show
          when={tab() === 'Config'}
          fallback={
            <Show when={page()} keyed>
              {view => {
                const usage = createMemo(() => {
                  revision();
                  return view === 'Usage' ? {accounts: quotaAccounts(client), summary: client.usage()} : undefined;
                });
                const report = createMemo(() => {
                  revision();
                  return view.endsWith('-details')
                    ? reportRows(
                        safeReportClient as Parameters<typeof reportRows>[0],
                        view === 'Status-details' ? 'status' : 'usage',
                        '',
                        true,
                      )
                    : undefined;
                });
                return (
                  <DialogBody arrowKeys>
                    {report() ? (
                      report()!.map(row => <TextLine>{row}</TextLine>)
                    ) : usage() ? (
                      <UsageOverview
                        accounts={usage()!.accounts}
                        summary={usage()!.summary}
                        width={size.width - 2}
                        fullScreen={fullScreen()}
                      />
                    ) : (
                      <SettingsFields
                        groups={fields()}
                        width={size.width - 2}
                        twoColumns={fullScreen() && size.width >= 96 && fields().length >= 2}
                      />
                    )}
                  </DialogBody>
                );
              }}
            </Show>
          }
        >
          <ConfigBody compact={narrow()} fullScreen={fullScreen()}>
            {room => (
              <MasterDetailPane
                width={Math.max(20, size.width - 2)}
                rows={totalRows()}
                minSplitWidth={fullScreen() ? 92 : Number.MAX_SAFE_INTEGER}
                masterRatio={0.54}
                masterMin={48}
                masterMax={66}
                arrowFocus={false}
                focus={configSplit() ? focus : undefined}
                actions={configActions()}
                master={(_masterWidth, isSplit) => (
                  <ListPicker
                    settingsKeys
                    keepDescriptions
                    isActive={!isSplit || !focus.detailFocused()}
                    items={configPickerItems()}
                    placeholder="Search settings…"
                    visibleRows={room()}
                    cursor={cursor()}
                    onCursorChange={setCursor}
                    onHighlight={item => {
                      setActiveSection(item.section);
                      setHighlightedIndex(Number(item.id));
                    }}
                    hint={false}
                    onSelect={item => activate(Number(item.id))}
                    onStep={(item, delta) => step(Number(item.id), delta)}
                  />
                )}
                detail={detailWidth => {
                  const row = highlightedRow();
                  const cardWidth = Math.max(16, detailWidth - 2);
                  const sectionGap = totalRows() >= 34 ? 1 : 0;
                  const renderUntrustedCard = () => (
                    <Show when={untrusted().count > 0}>
                      <Box marginTop={sectionGap} flexDirection="column" minWidth={0}>
                        <StudioProblemCard
                          title="Untrusted repository settings"
                          explanation={`Untrusted ${untrusted().scopes.join(', ')} ignored until approved by SHA-256 hash.`}
                          quickFixLabel="review in /permissions"
                          onQuickFix={() => {
                            if (!task.busy()) onNavigate('permissions');
                          }}
                          isActive={!task.busy()}
                          width={cardWidth}
                        />
                      </Box>
                    </Show>
                  );
                  if (!row) {
                    return (
                      <Box flexDirection="column" width={detailWidth} minWidth={0}>
                        <TextLine color={muted()}>Select a setting to view details and adjust its value.</TextLine>
                        {renderUntrustedCard()}
                      </Box>
                    );
                  }
                  const control = describeControl(row);
                  const detailRows: StudioMetaRow[] = [
                    {label: 'Value', value: safeText(row.value), tone: metaValueTone(row)},
                    {label: 'Section', value: row.section},
                    {label: 'Scope', value: formatRowScope(row)},
                    {label: 'Control', value: control.label, tone: control.tone},
                  ];
                  return (
                    <Box flexDirection="column" width={detailWidth} minWidth={0}>
                      <Text bold color={color('accent')} wrap="truncate-end">
                        {safeText(row.label)}
                      </Text>
                      <StudioSection title="Setting details" width={detailWidth} divider marginTop={sectionGap}>
                        <StudioMetaGrid width={detailWidth} rows={detailRows} />
                      </StudioSection>
                      <StudioSection title="Description" width={detailWidth} marginTop={sectionGap}>
                        <For each={wrapText(safeText(row.description ?? row.value), cardWidth)}>
                          {line => <TextLine>{line}</TextLine>}
                        </For>
                        <Show when={row.disabled}>
                          {reason => (
                            <Box marginTop={sectionGap} minWidth={0}>
                              <TextLine color={color('warning')}>{`⚠ ${safeText(reason())}`}</TextLine>
                            </Box>
                          )}
                        </Show>
                      </StudioSection>
                      {renderUntrustedCard()}
                      <InspectorActions
                        actions={configActions()}
                        focused={focus.detailFocused()}
                        cursor={focus.actionCursor()}
                        onInvoke={idx => focus.invokeAction(idx)}
                        arrowHint={false}
                      />
                    </Box>
                  );
                }}
              />
            )}
          </ConfigBody>
        </Show>
      }
      footer={
        <Show
          when={tab() === 'Config'}
          fallback={
            <>
              <Show when={tab() === 'Status' && untrusted().count > 0}>
                <ClickableFooterBar
                  items={[
                    {
                      id: 'untrusted',
                      keys: 'Enter',
                      label: 'review untrusted settings in /permissions',
                      disabled: task.busy(),
                      onTrigger: () => {
                        onNavigate('permissions');
                      },
                    },
                  ]}
                />
              </Show>
              <ClickableFooterBar items={nonConfigNavigationFooter()} />
              <Show when={tab() === 'Usage' || tab() === 'Status'}>
                <ClickableFooterBar items={detailFooterItems()} />
              </Show>
            </>
          }
        >
          <Show when={!configSplit() && showDetailLine() && highlightedRow()}>
            {row => (
              <Box minWidth={0}>
                <Text wrap="truncate-end">
                  <Text bold color={color('accent')}>
                    {safeText(formatRowScope(row()))}
                  </Text>
                  <Text color={muted()}>{` · ${safeText(row().description ?? row().value)}`}</Text>
                </Text>
              </Box>
            )}
          </Show>
          <Show when={statusMessage()}>
            {message => (
              <TextLine wrap="truncate-end" color={color(message().tone === 'error' ? 'error' : 'warning')}>
                {message().text}
              </TextLine>
            )}
          </Show>
          <Show
            when={configSplit() && focus.detailFocused()}
            fallback={
              <>
                <ClickableFooterBar wrap items={configEditFooterItems()} />
                <ClickableFooterBar wrap items={configNavFooterItems()} />
              </>
            }
          >
            <ClickableFooterBar wrap items={configDetailFooterItems()} />
          </Show>
        </Show>
      }
    />
  );
}

function ConfigBody(props: {compact: boolean; fullScreen?: boolean; children: (rows: () => number) => JSX.Element}) {
  const available = useDialogBodyRows();
  // Leave room for the search box, section group headers, and list continuation markers.
  const rows = () => {
    const budget = available();
    if (props.fullScreen) {
      return Math.max(1, budget - (props.compact ? 4 : 7));
    }
    return Math.max(1, Math.min(24, budget - (props.compact ? 4 : 8)));
  };
  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={props.fullScreen ? 1 : undefined}
      minHeight={props.fullScreen ? 0 : undefined}
      maxHeight={available()}
      overflow="hidden"
    >
      {props.children(rows)}
    </Box>
  );
}
