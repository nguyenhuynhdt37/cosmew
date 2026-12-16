import {createEffect, createMemo, createSignal, onMount} from 'solid-js';
import {
  HOOK_EVENTS,
  type HookEventName,
  type HookHandlerDefinition,
  type HookImportSource,
  type HooksManagerSnapshot,
  type HookSettingsScope,
  type HookTemplate,
  type ManagedHookView,
} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTranslateText} from '../../contexts/ui-language';
import type {OpenDialogStatusNotice, OpenDialogTabItem} from '../../ui/dialog/open-dialog';
import {useDialogSize, useDialogTask, type DialogProps} from '../../ui/dialog/picker-dialog';
import {looksLikeHooksJson, toMainTab} from './logic';
import type {HookFormSavePayload, HooksMainTab, HooksStackFrame, HooksStudioTab} from './types';
import {useHooksActions} from './use-hooks-actions';
import {isHookReadOnly} from './configured-helpers';

export interface UseHooksManagerInput extends DialogProps {
  initialTab?: HooksStudioTab;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
}

export function useHooksManager(props: UseHooksManagerInput) {
  const t = useTranslateText();
  const client = useClient();
  const overlay = useOverlay();
  const task = useDialogTask();
  const size = useDialogSize(props);

  const [snapshot, setSnapshot] = createSignal<HooksManagerSnapshot | undefined>(undefined);
  const [unsupported, setUnsupported] = createSignal(false);
  const [loadError, setLoadError] = createSignal('');
  const [initialLoading, setInitialLoading] = createSignal(false);
  const [activeTab, setActiveTab] = createSignal<HooksMainTab>(toMainTab(props.initialTab));
  const [defaultBaseTab, setDefaultBaseTab] = createSignal<HooksMainTab>(toMainTab(props.initialTab));
  const [stack, setStack] = createSignal<readonly HooksStackFrame[]>(
    props.initialTab === 'Add' ? [{kind: 'builder', mode: 'add'}] : [],
  );

  const [templates, setTemplates] = createSignal<HookTemplate[]>([]);
  const [templatesLoaded, setTemplatesLoaded] = createSignal(false);
  const [templatesLoading, setTemplatesLoading] = createSignal(false);

  const [importSources, setImportSources] = createSignal<HookImportSource[]>([]);
  const [importLoading, setImportLoading] = createSignal(false);
  const [includeWorkspaceImport, setIncludeWorkspaceImport] = createSignal(false);

  const [queries, setQueries] = createSignal<Record<HooksMainTab, string>>({
    Configured: '',
    Templates: '',
    Import: '',
    Events: '',
  });
  const [highlightedHookId, setHighlightedHookId] = createSignal<string | undefined>(undefined);

  const [message, setMessage] = createSignal('');
  const [noticeTone, setNoticeTone] = createSignal<'info' | 'success' | 'warning' | 'error'>('info');
  const [progress, setProgress] = createSignal('');

  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const hasFallback = 'fallback' in props;
  const isFallback = () => unsupported() && hasFallback;
  const topFrame = () => stack()[stack().length - 1];
  const inSubflow = () => stack().length > 0;

  const pushFrame = (frame: HooksStackFrame) => {
    setMessage('');
    setStack(prev => [...prev, frame]);
  };

  const popFrame = () => {
    setMessage('');
    setStack(prev => (prev.length > 0 ? prev.slice(0, -1) : prev));
  };

  const popFrameKeepMessage = () => {
    setStack(prev => (prev.length > 0 ? prev.slice(0, -1) : prev));
  };

  const resetStack = () => {
    setStack([]);
  };

  const setTabQuery = (tab: HooksMainTab, value: string) => {
    setQueries(prev => (prev[tab] === value ? prev : {...prev, [tab]: value}));
  };

  const actions = useHooksActions({
    client,
    task,
    t,
    navigation: {
      initialTab: () => props.initialTab,
      activeTab,
      setActiveTab,
      setDefaultBaseTab,
      pushFrame,
    },
    snapshotState: {
      setSnapshot,
      setUnsupported,
      setLoadError,
      initialLoading,
      setInitialLoading,
    },
    templatesState: {
      loaded: templatesLoaded,
      setLoaded: setTemplatesLoaded,
      loading: templatesLoading,
      setLoading: setTemplatesLoading,
      setTemplates,
    },
    importState: {
      setSources: setImportSources,
      setLoading: setImportLoading,
      includeWorkspace: includeWorkspaceImport,
    },
    notice: {
      setMessage,
      setTone: setNoticeTone,
      setProgress,
    },
  });

  onMount(() => {
    actions.loadInitialSnapshot();
  });

  createEffect(() => {
    if (activeTab() === 'Templates' && snapshot()?.supported && !templatesLoaded() && !templatesLoading()) {
      actions.loadTemplates(false);
    }
  });

  const switchTab = (next: HooksMainTab) => {
    if (task.busy() || inSubflow()) return;
    setMessage('');
    setActiveTab(next);
    if (next === 'Templates') {
      actions.loadTemplates(false);
    } else if (next === 'Import') {
      actions.runBackgroundImportScan(includeWorkspaceImport());
    }
  };

  const dialogTabs = createMemo<readonly OpenDialogTabItem<HooksMainTab>[]>(() => {
    const snap = snapshot();
    const configuredCount = snap?.hooks.length ?? 0;
    const templateCount = templatesLoaded() ? templates().length : 14;
    const newImportCount = importSources().reduce(
      (sum, src) => sum + src.candidates.filter(c => !c.alreadyConfigured).length,
      0,
    );
    return [
      {id: 'Configured', label: t('Hooks', 'Hook'), compactLabel: t('Hooks', 'Hook'), count: configuredCount},
      {id: 'Templates', label: t('Templates', 'Mẫu'), compactLabel: t('Tmpl', 'Mẫu'), count: templateCount},
      {id: 'Import', label: t('Import', 'Nhập'), compactLabel: t('Import', 'Nhập'), count: newImportCount},
      {id: 'Events', label: t('Events', 'Sự kiện'), compactLabel: t('Events', 'Sự kiện'), count: HOOK_EVENTS.length},
    ];
  });

  const statusNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (progress()) return {text: progress(), tone: 'info', busy: true};
    if (message()) return {text: message(), tone: noticeTone()};
    return undefined;
  });

  // Chỉ báo container cha (như ExtensionsDialog) khi Hooks Manager hoạt động (trừ fallback).
  createEffect(() => {
    if (isFallback() || !snapshot()) return;
    const hasSearch = Boolean(queries()[activeTab()]?.trim());
    props.onSubflowChange?.(Boolean(inSubflow() || hasSearch || activeTab() !== defaultBaseTab()));
    props.onFullscreenChange?.(inSubflow());
  });

  // Cho phép phím Esc hủy gọn thao tác ghi bất đồng bộ đang chạy.
  useKeymap(
    {
      close: () => actions.cancelActiveMutation(),
    },
    {isActive: () => !isFallback() && Boolean(snapshot()) && task.busy()},
  );

  const handleRawPaste = (raw: string): boolean => {
    if (task.busy() || !looksLikeHooksJson(raw)) return false;
    pushFrame({kind: 'paste-json', initialText: raw, autoParse: true});
    return true;
  };

  const handleToggleEnable = (hook: ManagedHookView, popAfter = false) => {
    if (isHookReadOnly(hook)) return;
    actions.runMutation({type: hook.enabled ? 'disable' : 'enable', id: hook.id}, () => {
      if (popAfter) popFrameKeepMessage();
    });
  };

  const handleConfirmRemove = (id: string) => {
    actions.runMutation({type: 'remove', id}, () => {
      resetStack();
      setActiveTab('Configured');
    });
  };

  const handleSaveHook = (payload: HookFormSavePayload) => {
    const action =
      payload.mode === 'edit' && payload.id
        ? {
            type: 'edit' as const,
            id: payload.id,
            scope: payload.scope,
            event: payload.event,
            ...(payload.matcher ? {matcher: payload.matcher} : {}),
            definition: payload.definition,
          }
        : {
            type: 'add' as const,
            scope: payload.scope,
            event: payload.event,
            ...(payload.matcher ? {matcher: payload.matcher} : {}),
            definition: payload.definition,
          };
    actions.runMutation(action, () => {
      resetStack();
      setActiveTab('Configured');
    });
  };

  const handleInstallTemplate = (template: HookTemplate, scope: HookSettingsScope) => {
    actions.runMutation(
      {
        type: 'add',
        scope,
        event: template.event,
        ...(template.matcher ? {matcher: template.matcher} : {}),
        definition: template.definition,
      },
      () => {
        actions.loadTemplates(true);
        popFrameKeepMessage();
      },
    );
  };

  const handleImportItems = (
    scope: HookSettingsScope,
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => {
    if (!items.length) return;
    actions.runMutation({type: 'import', scope, items}, () => {
      resetStack();
      setActiveTab('Configured');
    });
  };

  const handleToggleWorkspaceImport = () => {
    const next = !includeWorkspaceImport();
    setIncludeWorkspaceImport(next);
    actions.runBackgroundImportScan(next);
  };

  const handleOpenPermissions = () => {
    if (props.onOpenPermissions) {
      props.onOpenPermissions();
    } else {
      setNoticeTone('warning');
      setMessage(
        t(
          'Run /permissions to review and approve repository settings SHA-256 trust.',
          'Dùng /permissions để xem và duyệt mã băm SHA-256 của cài đặt kho mã.',
        ),
      );
    }
  };

  const handleOpenPlugins = () => {
    if (props.onOpenPlugins) {
      props.onOpenPlugins();
    } else {
      setNoticeTone('info');
      setMessage(
        t(
          'Run /plugin to manage plugin hooks and SHA-256 trust.',
          'Dùng /plugin để quản lý hook của plugin và duyệt mã băm SHA-256.',
        ),
      );
    }
  };

  return {
    t,
    size,
    task,
    snapshot,
    unsupported,
    loadError,
    initialLoading,
    activeTab,
    templates,
    templatesLoading,
    importSources,
    importLoading,
    includeWorkspaceImport,
    queries,
    highlightedHookId,
    setHighlightedHookId,
    isFallback,
    topFrame,
    dialogTabs,
    statusNotice,
    closeDialog,
    pushFrame,
    popFrame,
    setTabQuery,
    switchTab,
    handleRawPaste,
    handleToggleEnable,
    handleConfirmRemove,
    handleSaveHook,
    handleInstallTemplate,
    handleImportItems,
    handleToggleWorkspaceImport,
    handleOpenPermissions,
    handleOpenPlugins,
    loadInitialSnapshot: actions.loadInitialSnapshot,
    refreshSnapshot: actions.refreshSnapshot,
    loadTemplates: actions.loadTemplates,
    rescanImports: () => actions.runBackgroundImportScan(includeWorkspaceImport()),
    runTestAction: actions.runTestAction,
    runValidateHook: actions.runValidateHook,
    runParseSnippet: actions.runParseSnippet,
  };
}

export type HooksManagerState = ReturnType<typeof useHooksManager>;
