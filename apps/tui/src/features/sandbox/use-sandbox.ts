import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import type {SandboxDependenciesReport} from '@cosmew/contracts';
import {callClient} from '../../platform/client-call';
import {useClient, useClientState} from '../../contexts/client';
import {createKeybindings as useKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {canSplitMasterDetail, useMasterDetailFocus, type InspectorActionItem} from '../../ui/layout/master-detail';
import {useDialogRows} from '../../ui/dialog/dialog-layout';
import type {FooterActionItem} from '../../ui/layout/action-bar';
import type {StudioOverviewSegment, StudioTabItem} from '../../ui/layout/studio-chrome';
import {useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import {activeSandboxMode, dependencyEntries, SANDBOX_MODES, SANDBOX_TABS, type DependencyDisplayEntry} from './logic';
import {
  buildConfigRows,
  buildDependencyProblem,
  buildProtectionMatrixRows,
  buildSandboxSummaryRows,
} from './presentation';
import type {SandboxDepStatus, SandboxDialogProps} from './types';

export function useSandbox(props: SandboxDialogProps) {
  const client = useClient();
  const router = useOverlay();
  const state = useClientState();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const totalRows = () => dialogRows() ?? terminal().rows;
  const task = useDialogTask();
  const sandbox = createMemo(() => {
    state.revision();
    return client.permissionSettings().sandbox;
  });
  const [tab, setTab] = createSignal(0);
  const [cursor, setCursor] = createSignal(activeSandboxMode(sandbox()));
  const [error, setError] = createSignal('');
  const [depReport, setDepReport] = createSignal<SandboxDependenciesReport | null>(null);
  const [depStatus, setDepStatus] = createSignal<SandboxDepStatus>('loading');

  createEffect(() => {
    if (tab() !== 1) return;
    let active = true;
    setDepStatus('loading');
    void client
      .sandboxDependencies()
      .then(report => {
        if (active) {
          setDepReport(report);
          setDepStatus('ready');
        }
      })
      .catch(() => {
        if (active) setDepStatus('error');
      });
    onCleanup(() => {
      active = false;
    });
  });

  const moveTab = (delta: number) => {
    if (task.busy()) return;
    setTab(at => (at + delta + SANDBOX_TABS.length) % SANDBOX_TABS.length);
    setCursor(0);
  };
  const count = () => (tab() === 0 ? 3 : tab() === 2 ? 2 : 1);
  const applySelection = () => {
    const activeTab = tab();
    const activeCursor = cursor();
    if (activeTab !== 0 && activeTab !== 2) return;
    void task.run(async () => {
      try {
        if (activeTab === 0) await callClient(client, 'updateSandbox', SANDBOX_MODES[activeCursor]!.patch);
        else await callClient(client, 'updateSandbox', {allowUnsandboxedCommands: activeCursor === 0});
        setError('');
      } catch {
        setError('Could not save user sandbox settings.');
      }
    });
  };
  const optionSplit = () =>
    (tab() === 0 || tab() === 2) && canSplitMasterDetail(Math.max(20, size.width - 2), totalRows(), 88, 18);
  const wideDashboard = () => size.width >= 92 && totalRows() >= 18;
  const bodyWidth = () => Math.max(20, size.width - 2);
  const leftColWidth = () => Math.max(20, Math.floor((bodyWidth() - 3) / 2));
  const rightColWidth = () => Math.max(20, bodyWidth() - leftColWidth() - 3);
  const rightContentWidth = () => Math.max(16, rightColWidth() - 3);

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const activeTab = tab();
    if (activeTab === 0) {
      const mode = SANDBOX_MODES[cursor()];
      return mode
        ? [
            {
              id: 'apply',
              label: activeSandboxMode(sandbox()) === cursor() ? `${mode.label} (active)` : `Apply ${mode.label}`,
              tone: 'accent',
              hint: 'Enter',
              onTrigger: applySelection,
            },
          ]
        : [];
    }
    if (activeTab === 2) {
      return [
        {
          id: 'apply-override',
          label: cursor() === 0 ? 'Allow unsandboxed fallback' : 'Enforce strict sandbox mode',
          tone: 'accent',
          hint: 'Enter',
          onTrigger: applySelection,
        },
      ];
    }
    return [];
  });

  const focus = useMasterDetailFocus({
    enabled: optionSplit,
    actions: inspectorActions,
    isInputBusy: () => task.busy(),
  });

  useKeybindings(
    {
      Tabs: {
        'tabs:next': () => {
          moveTab(1);
        },
        'tabs:previous': () => {
          moveTab(-1);
        },
      },
    },
    {isActive: () => !task.busy() && !focus.detailFocused()},
  );
  useKeybindings(
    {
      Select: {
        'select:next': () => {
          setCursor(at => (at + 1) % count());
        },
        'select:previous': () => {
          setCursor(at => (at + count() - 1) % count());
        },
        'select:accept': () => {
          applySelection();
        },
      },
    },
    {isActive: () => !task.busy() && (tab() === 0 || tab() === 2) && !focus.detailFocused()},
  );

  const hasMissingDep = createMemo(() => {
    const report = depReport();
    return Boolean(report && report.items.some(item => !item.ok));
  });

  const studioTabs = createMemo<readonly StudioTabItem<(typeof SANDBOX_TABS)[number]>[]>(() => {
    const current = sandbox();
    return [
      {id: 'Mode', label: 'Mode', attention: !current.enabled},
      {
        id: 'Dependencies',
        label: 'Dependencies',
        compactLabel: 'Deps',
        attention: depStatus() === 'error' || hasMissingDep(),
      },
      {id: 'Overrides', label: 'Overrides'},
      {
        id: 'Config',
        label: 'Config',
        count: current.excludedCommands.length + current.allowedDomains.length,
      },
    ];
  });

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const current = sandbox();
    return [
      {
        label: `Auto-allow: ${current.autoAllowBashIfSandboxed ? 'on' : 'off'}`,
        tone: current.autoAllowBashIfSandboxed ? 'success' : 'foregroundMuted',
      },
      {label: `Excluded: ${current.excludedCommands.length}`, tone: 'info'},
      {label: `Domains: ${current.allowedDomains.length}`, tone: 'info'},
    ];
  });

  const configRows = createMemo(() => buildConfigRows(sandbox()));

  const dependencyLines = createMemo<readonly DependencyDisplayEntry[]>(() => {
    if (depStatus() === 'loading') return [{text: 'Checking sandbox dependencies…', tone: 'info'}];
    if (depStatus() === 'error' || !depReport())
      return [{text: 'Sandbox dependency report unavailable.', tone: 'error'}];
    return dependencyEntries(depReport()!);
  });

  const dependencyProblem = createMemo(() =>
    buildDependencyProblem(depStatus(), depReport(), hasMissingDep(), sandbox().enabled),
  );

  const narrow = () => size.width < 52;
  const scrollableTab = () => tab() === 1 || tab() === 3;
  const footerItems = createMemo<FooterActionItem[]>(() => {
    const busy = task.busy();
    if (optionSplit() && focus.detailFocused()) {
      return [
        {id: 'action', keys: '↑/↓', label: 'action'},
        {
          id: 'apply',
          keys: 'Enter',
          label: 'apply',
          disabled: busy || inspectorActions().length === 0,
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
      ];
    }
    const triggerNextTab = () => {
      focus.focusMaster();
      moveTab(1);
    };
    const triggerClose = () => {
      router.close();
    };
    if (scrollableTab()) {
      return narrow()
        ? [
            {id: 'tab', keys: 'Tab', label: 'switch', disabled: busy, onTrigger: triggerNextTab},
            {id: 'scroll', keys: '↑/↓', label: 'scroll'},
            {id: 'close', keys: 'Esc', label: 'close', onTrigger: triggerClose},
          ]
        : [
            {id: 'tab', keys: 'Tab', label: 'to switch', disabled: busy, onTrigger: triggerNextTab},
            {id: 'scroll', keys: '↑/↓/PgUp/PgDn', label: 'to scroll'},
            {id: 'close', keys: 'Esc', label: 'to close', onTrigger: triggerClose},
          ];
    }
    return narrow()
      ? [
          {id: 'tab', keys: 'Tab', label: 'switch', disabled: busy, onTrigger: triggerNextTab},
          {id: 'apply', keys: 'Enter', label: 'apply', disabled: busy, onTrigger: applySelection},
          {id: 'close', keys: 'Esc', label: 'close', onTrigger: triggerClose},
        ]
      : [
          {id: 'tab', keys: 'Tab', label: 'to switch', disabled: busy, onTrigger: triggerNextTab},
          {id: 'choose', keys: '↑/↓', label: 'to choose'},
          {id: 'apply', keys: 'Enter', label: 'to apply', disabled: busy, onTrigger: applySelection},
          {id: 'close', keys: 'Esc', label: 'to close', onTrigger: triggerClose},
        ];
  });

  const sandboxSummaryRows = createMemo(() => buildSandboxSummaryRows(sandbox()));
  const protectionMatrixRows = createMemo(() => buildProtectionMatrixRows(tab(), cursor()));

  const openModeTab = () => {
    if (task.busy()) return;
    focus.focusMaster();
    setTab(0);
    setCursor(activeSandboxMode(sandbox()));
  };

  const selectTabByName = (value: (typeof SANDBOX_TABS)[number]) => {
    if (task.busy()) return;
    const next = SANDBOX_TABS.indexOf(value);
    if (next >= 0) {
      focus.focusMaster();
      setTab(next);
      setCursor(next === 0 ? activeSandboxMode(sandbox()) : 0);
    }
  };

  return {
    router,
    size,
    totalRows,
    task,
    sandbox,
    tab,
    cursor,
    setCursor,
    error,
    wideDashboard,
    bodyWidth,
    leftColWidth,
    rightColWidth,
    rightContentWidth,
    inspectorActions,
    focus,
    studioTabs,
    overviewSegments,
    configRows,
    dependencyLines,
    dependencyProblem,
    narrow,
    scrollableTab,
    footerItems,
    sandboxSummaryRows,
    protectionMatrixRows,
    openModeTab,
    selectTabByName,
  };
}
