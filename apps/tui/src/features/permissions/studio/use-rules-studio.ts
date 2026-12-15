import {batch, createMemo, createSignal} from 'solid-js';
import type {PermissionMode, PermissionRuleEffect, PermissionSettingsScope} from '@cosmew/contracts';
import {callClient} from '../../../platform/client-call';
import {useClient as useFutrynClient, useClientState} from '../../../contexts/client';
import {createKeybindings as useKeybindings} from '../../../contexts/keymap';
import {useOverlay} from '../../../contexts/overlay';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText} from '../../../contexts/ui-language';
import {canSplitMasterDetail, useMasterDetailFocus} from '../../../ui/layout/master-detail';
import {useDialogFullScreen, useDialogRows} from '../../../ui/dialog/dialog-layout';
import {useDialogSize, useDialogTask} from '../../../ui/dialog/picker-dialog';
import type {AddingRuleStep, PendingRuleRemoval, PermissionRulesDialogProps, RuleFilter, RuleTab} from '../types';
import {
  buildFilterBarText,
  buildOverviewSegments,
  buildRuleStudioTabs,
  buildRulesStudioItems,
  buildUntrustedExplanation,
  computePickerRows,
  computeRuleCounts,
  defaultHighlightForTab,
  nextRuleFilter,
  nextRuleTab,
  parseRuleItemId,
} from './rules-list-model';
import {buildInspectorActions, buildStudioFooterItems} from './rules-studio-actions';

export function useRulesStudio(props: PermissionRulesDialogProps) {
  const client = useFutrynClient();
  const tr = useTranslateText();
  const state = useClientState();
  const router = useOverlay();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const terminal = useTerminalSize();

  const [tab, setTab] = createSignal<RuleTab>('Rules');
  const [ruleFilter, setRuleFilter] = createSignal<RuleFilter>('all');
  const [highlight, setHighlight] = createSignal('add');
  const [adding, setAdding] = createSignal<AddingRuleStep>(false);
  const [addingEffect, setAddingEffect] = createSignal<PermissionRuleEffect>('allow');
  const [remove, setRemove] = createSignal<PendingRuleRemoval | null>(null);

  const narrow = () => size.width < 64;
  const innerWidth = () => Math.max(20, size.width - 4);
  const effectiveRows = () => dialogRows() ?? terminal().rows ?? 24;
  const compactRows = () => effectiveRows() <= 16;
  const canMainSplit = () => !adding() && !remove() && canSplitMasterDetail(innerWidth(), effectiveRows(), 92, 18);

  const snapshot = createMemo(() => {
    state.revision();
    return client.permissionSettings();
  });
  const permissionMode = createMemo(() => {
    state.revision();
    return client.permissionMode();
  });
  const blocked = createMemo(() => {
    state.revision();
    return client
      .listPermissions()
      .filter(request => request.status !== 'pending' && !request.status.startsWith('approved'))
      .slice(0, 30);
  });
  const statusInfo = createMemo(() => {
    state.revision();
    return client.status();
  });
  const sessionGrantCount = createMemo(() => {
    state.revision();
    return client.listToolGrants().length;
  });
  const ruleCounts = createMemo(() => computeRuleCounts(snapshot()));
  const totalRuleCount = createMemo(() => {
    const c = ruleCounts();
    return c.allow + c.ask + c.deny;
  });

  const cycleRuleFilter = () => setRuleFilter(cur => nextRuleFilter(cur));

  const startAddFlow = () => {
    const active = ruleFilter();
    if (active === 'all') {
      setAdding('effect');
    } else {
      setAddingEffect(active);
      setAdding('scope');
    }
  };

  const selectItemById = (id: string) => {
    if (!id) return;
    void task.run(async () => {
      if (tab() === 'Rules') {
        if (id === 'add') startAddFlow();
        else {
          const parsed = parseRuleItemId(id);
          if (parsed) setRemove(parsed);
        }
      } else if (id.startsWith('mode:')) {
        await callClient(client, 'setPermissionMode', id.slice(5) as PermissionMode);
      } else if (id.startsWith('trust-')) {
        const persist = id.startsWith('trust-always:');
        await callClient(client, 'approvePendingSettings', id.slice(id.indexOf(':') + 1), persist);
      }
    });
  };

  const submitAddRule = (rule: string) => {
    const scope = adding() as PermissionSettingsScope;
    const effect = addingEffect();
    void task.run(async () => {
      await callClient(client, 'addPermissionRule', effect, rule, scope);
      setAdding(false);
    });
  };

  const confirmRemoveRule = (pending: PendingRuleRemoval, shouldRemove: boolean) => {
    void task.run(async () => {
      if (shouldRemove) {
        await callClient(client, 'removePermissionRule', pending.effect, pending.rule, pending.scope);
      }
      setRemove(null);
    });
  };

  const mainInspectorActions = createMemo(() =>
    buildInspectorActions({
      activeTab: tab(),
      highlight: highlight(),
      ruleFilter: ruleFilter(),
      permissionMode: permissionMode(),
      tr,
      onStartAddWithEffect: effect => {
        setAddingEffect(effect);
        setAdding('scope');
      },
      onCycleFilter: cycleRuleFilter,
      onRequestRemove: setRemove,
      onApplyMode: mode => {
        void task.run(async () => {
          await callClient(client, 'setPermissionMode', mode);
        });
      },
      onApproveTrust: (path, persist) => {
        void task.run(() => callClient(client, 'approvePendingSettings', path, persist));
      },
    }),
  );

  const focus = useMasterDetailFocus({
    enabled: canMainSplit,
    actions: mainInspectorActions,
    isInputBusy: () => task.busy(),
  });

  const selectTab = (next: RuleTab) => {
    batch(() => {
      focus.focusMaster();
      setTab(next);
      setHighlight(defaultHighlightForTab(next));
    });
  };

  const turnTab = (step: 1 | -1) => selectTab(nextRuleTab(tab(), step));

  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release') return;
        if (key.ctrl && input === 'x') {
          void task.run(async () => {
            await callClient(client, 'revokeToolGrants');
          });
          return;
        }
      },
    },
  );
  useKeybindings(
    {
      Select: {
        'select:cancel': () => {
          if (remove()) setRemove(null);
          else if (adding()) setAdding(false);
        },
      },
    },
    {isActive: () => Boolean(adding() || remove())},
  );
  useKeybindings(
    {
      Tabs: {
        'tabs:next': () => turnTab(1),
        'tabs:previous': () => turnTab(-1),
      },
    },
    {isActive: () => !adding() && !remove() && !focus.detailFocused()},
  );

  const studioTabs = createMemo(() =>
    buildRuleStudioTabs({
      snapshot: snapshot(),
      totalRuleCount: totalRuleCount(),
      blockedCount: blocked().length,
      permissionMode: permissionMode(),
      tr,
    }),
  );

  const overviewSegments = createMemo(() =>
    buildOverviewSegments({snapshot: snapshot(), totalRuleCount: totalRuleCount(), tr}),
  );

  const untrustedExplanation = createMemo(() => buildUntrustedExplanation(snapshot().pendingTrust, tr));
  const filterBar = createMemo(() => buildFilterBarText(ruleFilter(), ruleCounts(), narrow(), tr));

  const buildItems = createMemo(() =>
    buildRulesStudioItems({
      snapshot: snapshot(),
      activeTab: tab(),
      isSplit: canMainSplit(),
      permissionMode: permissionMode(),
      bypassAvailable: statusInfo().bypassAvailable,
      workspace: statusInfo().workspace,
      blocked: blocked(),
      ruleFilter: ruleFilter(),
      tr,
    }),
  );

  const footerItems = createMemo(() =>
    buildStudioFooterItems({
      busy: task.busy(),
      detailFocusedSplit: canMainSplit() && focus.detailFocused(),
      inspectorActionCount: mainInspectorActions().length,
      activeTab: tab(),
      highlight: highlight(),
      narrow: narrow(),
      tr,
      onApplyInspectorAction: () => focus.invokeAction(focus.actionCursor()),
      onFocusMaster: () => focus.focusMaster(),
      onNextTab: () => turnTab(1),
      onClose: () => router.close(),
      onSelectItem: selectItemById,
      onCycleFilter: cycleRuleFilter,
      onStartAddFlow: startAddFlow,
    }),
  );

  const pickerRows = () =>
    computePickerRows({
      compactRows: compactRows(),
      fullScreen: fullScreen(),
      activeTab: tab(),
      narrow: narrow(),
      permissionMode: permissionMode(),
      diagnosticsCount: snapshot().diagnostics.length,
      effectiveRows: effectiveRows(),
      hasTaskMessage: Boolean(task.message()),
      sizeVisibleRows: size.visibleRows,
      explicitVisibleRows: props.visibleRows,
    });

  return {
    tr,
    router,
    task,
    size,
    narrow,
    innerWidth,
    effectiveRows,
    compactRows,
    tab,
    highlight,
    setHighlight,
    adding,
    setAdding,
    addingEffect,
    setAddingEffect,
    remove,
    setRemove,
    snapshot,
    permissionMode,
    blocked,
    statusInfo,
    sessionGrantCount,
    ruleCounts,
    studioTabs,
    overviewSegments,
    untrustedExplanation,
    filterBar,
    buildItems,
    footerItems,
    pickerRows,
    mainInspectorActions,
    focus,
    selectTab,
    cycleRuleFilter,
    startAddFlow,
    selectItemById,
    submitAddRule,
    confirmRemoveRule,
  };
}
