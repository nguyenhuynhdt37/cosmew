/** @jsxImportSource @opentui/solid */
import {englishHookText, hookManagerMessage, type HookText, hookScopeLabel, hookTemplateCopy} from './copy';
import {useTranslateText} from '../../contexts/ui-language';
import {createEffect, createMemo, createSignal, Match, onCleanup, onMount, Show, Switch} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {
  CosmewError,
  HOOK_EVENTS,
  type HookEventName,
  type HookHandlerDefinition,
  type HookImportCandidate,
  type HookImportSource,
  type HookInput,
  type HookManagementAction,
  type HookSettingsScope,
  type HooksManagerSnapshot,
  type HookTemplate,
  type HookTestResult,
  type HookValidationIssue,
  type ManagedHookView,
} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {
  OpenDialogConfirm,
  OpenDialogSelect,
  safeText,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
} from '../../ui';
import {describeDialogError, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {ConfiguredHooksView, formatHookScope, HookActionsView, isHookReadOnly} from './configured-view';
import {EventsCatalogView} from './events-view';
import {
  AddHookChoiceView,
  HookFormView,
  PasteJsonHookView,
  type HookFormDraftPreset,
  type HookFormSavePayload,
} from './hook-form';
import {ImportCandidatePicker, ImportHooksView, type ImportCandidateRow} from './import-view';
import {TemplateInstallPicker, TemplatesBrowserView} from './templates-view';
import {HookTestView, HookValidateView, type HookTestTarget} from './test-view';

export const HOOKS_STUDIO_TABS = ['Configured', 'Templates', 'Add', 'Import', 'Events'] as const;
export type HooksStudioTab = (typeof HOOKS_STUDIO_TABS)[number];

type HooksMainTab = 'Configured' | 'Templates' | 'Import' | 'Events';

export interface HooksManagerDialogProps extends DialogProps {
  fallback?: JSX.Element;
  initialTab?: HooksStudioTab;
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
}

type HooksStackFrame =
  | {kind: 'hook-actions'; hookId: string}
  | {kind: 'confirm-remove'; hook: ManagedHookView}
  | {kind: 'test'; target: HookTestTarget; initialMode: 'dry-run' | 'live'}
  | {
      kind: 'validate';
      title: string;
      subtitle?: string;
      ok: boolean;
      message?: string;
      issues: readonly HookValidationIssue[];
    }
  | {kind: 'template-install'; template: HookTemplate}
  | {kind: 'import-pick'; row: ImportCandidateRow}
  | {kind: 'add-choice'}
  | {kind: 'paste-json'; initialText?: string; autoParse?: boolean}
  | {kind: 'builder'; mode: 'add'; preset?: HookFormDraftPreset}
  | {kind: 'builder'; mode: 'edit'; hook: ManagedHookView};

function toMainTab(tab?: HooksStudioTab): HooksMainTab {
  if (tab === 'Templates' || tab === 'Import' || tab === 'Events' || tab === 'Configured') return tab;
  return 'Configured';
}

function progressTextForAction(action: HookManagementAction, t: HookText = englishHookText): string {
  switch (action.type) {
    case 'add':
      return t(
        `Saving ${action.event} hook to ${action.scope}…`,
        `Đang lưu hook ${action.event} vào cài đặt ${hookScopeLabel(action.scope, t)}…`,
      );
    case 'edit':
      return t(`Updating ${action.event} hook…`, `Đang cập nhật hook ${action.event}…`);
    case 'remove':
      return t('Removing hook…', 'Đang xóa hook…');
    case 'enable':
      return t('Enabling hook…', 'Đang bật hook…');
    case 'disable':
      return t('Disabling hook…', 'Đang tắt hook…');
    case 'import':
      return t(
        `Importing ${action.items.length} ${action.items.length === 1 ? 'hook' : 'hooks'} to ${action.scope}…`,
        `Đang nhập ${action.items.length} hook vào cài đặt ${hookScopeLabel(action.scope, t)}…`,
      );
    case 'test':
      return action.live
        ? t('Running sandboxed live test…', 'Đang chạy thử trong sandbox…')
        : t('Running dry-run test…', 'Đang chạy thử mô phỏng…');
    case 'templates':
      return t('Loading hook templates…', 'Đang tải các mẫu hook…');
    case 'parse-snippet':
      return t('Parsing JSON snippet…', 'Đang phân tích JSON…');
    case 'import-scan':
      return t('Scanning hook sources…', 'Đang quét nguồn hook…');
    case 'validate':
      return t('Validating hook…', 'Đang kiểm tra hook…');
    case 'snapshot':
      return t('Refreshing hooks…', 'Đang làm mới hook…');
  }
}

function looksLikeHooksJson(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 10 || !trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  if (trimmed.includes('"hooks"')) return true;
  return HOOK_EVENTS.some(ev => trimmed.includes(`"${ev}"`));
}

/**
 * Full-viewport 1-column OpenCode-style Hooks Manager (ADR 0184).
 * Zero MasterDetailPane / focus traps: always-on fuzzy search, smart Templates default when empty,
 * Space toggle, Enter action/install pickers, Ctrl+A Add Sheet (Builder / Paste JSON), and Esc back-stack.
 */
export function HooksManagerDialog(props: HooksManagerDialogProps) {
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

  let mounted = true;
  let appliedSmartDefault = false;
  let scanController: AbortController | undefined;
  let templatesController: AbortController | undefined;
  let activeMutationController: AbortController | undefined;

  onCleanup(() => {
    mounted = false;
    scanController?.abort();
    templatesController?.abort();
    activeMutationController?.abort();
  });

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

  const runBackgroundImportScan = (includeWorkspace: boolean) => {
    if (typeof client.manageHooks !== 'function') return;
    scanController?.abort();
    const controller = new AbortController();
    scanController = controller;
    setImportLoading(true);
    void client
      .manageHooks({type: 'import-scan', includeWorkspace}, controller.signal)
      .then(res => {
        if (!mounted || controller.signal.aborted) return;
        if (res.importSources) setImportSources(res.importSources);
        if (res.snapshot?.supported) setSnapshot(res.snapshot);
      })
      .catch(() => undefined)
      .finally(() => {
        if (mounted && scanController === controller) {
          setImportLoading(false);
        }
      });
  };

  const loadTemplates = (force = false) => {
    if (typeof client.manageHooks !== 'function') return;
    if (!force && (templatesLoaded() || templatesLoading())) return;
    templatesController?.abort();
    const controller = new AbortController();
    templatesController = controller;
    setTemplatesLoading(true);
    void client
      .manageHooks({type: 'templates'}, controller.signal)
      .then(res => {
        if (!mounted || controller.signal.aborted) return;
        if (res.templates) setTemplates(res.templates);
        if (res.snapshot?.supported) setSnapshot(res.snapshot);
        setTemplatesLoaded(true);
      })
      .catch(error => {
        if (!mounted || controller.signal.aborted) return;
        setNoticeTone('error');
        setMessage(describeDialogError(error));
      })
      .finally(() => {
        if (mounted && templatesController === controller) {
          setTemplatesLoading(false);
        }
      });
  };

  const loadInitialSnapshot = () => {
    if (typeof client.hooksManager !== 'function') {
      setUnsupported(true);
      return;
    }
    if (initialLoading()) return;
    setLoadError('');
    setInitialLoading(true);
    void client
      .hooksManager()
      .then(snap => {
        if (!mounted) return;
        if (!snap || !snap.supported) {
          setUnsupported(true);
          return;
        }
        setUnsupported(false);
        setLoadError('');
        setSnapshot(snap);

        // Smart Default View: when initialTab is omitted and no hooks are configured, land straight in Templates.
        if (!appliedSmartDefault) {
          appliedSmartDefault = true;
          if (props.initialTab === undefined && snap.hooks.length === 0) {
            setActiveTab('Templates');
            setDefaultBaseTab('Templates');
            loadTemplates(false);
          } else if (activeTab() === 'Templates') {
            loadTemplates(false);
          }
        }

        runBackgroundImportScan(false);
      })
      .catch(error => {
        if (!mounted) return;
        if (error instanceof CosmewError && error.code === 'UNSUPPORTED') {
          setUnsupported(true);
          return;
        }
        setLoadError(describeDialogError(error));
      })
      .finally(() => {
        if (mounted) setInitialLoading(false);
      });
  };

  onMount(() => {
    loadInitialSnapshot();
  });

  createEffect(() => {
    if (activeTab() === 'Templates' && snapshot()?.supported && !templatesLoaded() && !templatesLoading()) {
      loadTemplates(false);
    }
  });

  const refreshSnapshot = () => {
    if (task.busy() || typeof client.hooksManager !== 'function') return;
    setMessage('');
    setProgress(t('Refreshing hooks…', 'Đang làm mới hook…'));
    void task.run(async () => {
      try {
        const latest = await client.hooksManager();
        if (!mounted) return;
        if (latest.supported) {
          setSnapshot(latest);
          setNoticeTone('info');
          setMessage(t('Hooks refreshed.', 'Đã làm mới hook.'));
        }
      } catch (error) {
        if (mounted) {
          setNoticeTone('error');
          setMessage(describeDialogError(error));
        }
      } finally {
        if (mounted) setProgress('');
      }
    });
  };

  const runMutation = (
    action: HookManagementAction,
    onSuccess?: (result: Awaited<ReturnType<typeof client.manageHooks>>) => void,
  ) => {
    if (task.busy() || typeof client.manageHooks !== 'function') return;
    setMessage('');
    setProgress(progressTextForAction(action, t));
    const operation = new AbortController();
    activeMutationController = operation;
    void task.run(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        const result = await client.manageHooks(action, operation.signal);
        if (!mounted) return;
        if (operation.signal.aborted) {
          setNoticeTone('info');
          setMessage(t('Cancelled.', 'Đã hủy.'));
          return;
        }
        if (result.snapshot?.supported) setSnapshot(result.snapshot);
        if (result.ok) {
          setNoticeTone('success');
          const message = hookManagerMessage(result.message ?? t('Saved.', 'Đã lưu.'), t);
          const scopeNotice =
            (action.type === 'add' || action.type === 'import' || action.type === 'edit') &&
            (action.scope === 'local' || action.scope === 'project')
              ? t(
                  ' Approve its SHA-256 hash in /permissions to activate.',
                  message.includes('/permissions') ? '' : ' Duyệt mã băm SHA-256 trong /permissions để kích hoạt.',
                )
              : '';
          setMessage(`${safeText(message)}${scopeNotice}`);
          setTemplatesLoaded(false);
          runBackgroundImportScan(includeWorkspaceImport());
          onSuccess?.(result);
        } else {
          setNoticeTone('error');
          setMessage(
            safeText(
              hookManagerMessage(
                result.message ?? result.problems?.[0] ?? t('Hook update failed.', 'Không cập nhật được hook.'),
                t,
              ),
            ),
          );
        }
      } catch (error) {
        if (mounted) {
          setNoticeTone('error');
          setMessage(operation.signal.aborted ? t('Cancelled.', 'Đã hủy.') : describeDialogError(error));
        }
      } finally {
        signal.removeEventListener('abort', abort);
        if (activeMutationController === operation) activeMutationController = undefined;
        if (mounted) setProgress('');
      }
    });
  };

  const runTestAction = async (
    target: HookTestTarget,
    opts: {live: boolean; sampleInput?: Partial<HookInput>},
  ): Promise<HookTestResult | undefined> => {
    if (task.busy() || typeof client.manageHooks !== 'function') return undefined;
    setMessage('');
    const action: HookManagementAction =
      target.kind === 'saved'
        ? {
            type: 'test',
            id: target.hook.id,
            live: opts.live,
            ...(opts.sampleInput ? {sampleInput: opts.sampleInput} : {}),
          }
        : {
            type: 'test',
            ...(target.id ? {id: target.id} : {}),
            event: target.event,
            ...(target.matcher ? {matcher: target.matcher} : {}),
            definition: target.definition,
            live: opts.live,
            ...(opts.sampleInput ? {sampleInput: opts.sampleInput} : {}),
          };
    let testResult: HookTestResult | undefined;
    const operation = new AbortController();
    activeMutationController = operation;
    await task.run(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        const result = await client.manageHooks(action, operation.signal);
        if (!mounted || operation.signal.aborted) return;
        if (result.snapshot?.supported) setSnapshot(result.snapshot);
        if (!result.ok && result.message && !result.testResult) {
          setNoticeTone('error');
          setMessage(safeText(result.message));
        }
        testResult = result.testResult;
      } catch (error) {
        if (mounted) {
          setNoticeTone('error');
          setMessage(operation.signal.aborted ? t('Cancelled.', 'Đã hủy.') : describeDialogError(error));
        }
      } finally {
        signal.removeEventListener('abort', abort);
        if (activeMutationController === operation) activeMutationController = undefined;
      }
    });
    return testResult;
  };

  const runValidateHook = (hook: ManagedHookView) => {
    if (task.busy() || typeof client.manageHooks !== 'function') return;
    setMessage('');
    setProgress(t('Validating hook…', 'Đang kiểm tra hook…'));
    const operation = new AbortController();
    activeMutationController = operation;
    void task.run(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        const res = await client.manageHooks({type: 'validate', id: hook.id}, operation.signal);
        if (!mounted || operation.signal.aborted) return;
        if (res.snapshot?.supported) setSnapshot(res.snapshot);
        pushFrame({
          kind: 'validate',
          title: t(
            `Validate · ${hook.event}${hook.matcher ? ` · ${safeText(hook.matcher)}` : ''}`,
            `Kiểm tra · ${hook.event}${hook.matcher ? ` · ${safeText(hook.matcher)}` : ''}`,
          ),
          subtitle: formatHookScope(hook, t),
          ok: res.ok,
          message: res.message,
          issues: res.issues ?? [],
        });
      } catch (error) {
        if (mounted) {
          setNoticeTone('error');
          setMessage(operation.signal.aborted ? t('Cancelled.', 'Đã hủy.') : describeDialogError(error));
        }
      } finally {
        signal.removeEventListener('abort', abort);
        if (activeMutationController === operation) activeMutationController = undefined;
        if (mounted) setProgress('');
      }
    });
  };

  const runParseSnippet = async (text: string): Promise<{candidates: HookImportCandidate[]; problems: string[]}> => {
    if (typeof client.manageHooks !== 'function') {
      return {
        candidates: [],
        problems: [t('Hook management is not supported on this backend.', 'Backend này không hỗ trợ quản lý hook.')],
      };
    }
    let parsed: {candidates: HookImportCandidate[]; problems: string[]} = {candidates: [], problems: []};
    const operation = new AbortController();
    activeMutationController = operation;
    await task.run(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        const result = await client.manageHooks({type: 'parse-snippet', text}, operation.signal);
        if (!mounted || operation.signal.aborted) return;
        if (result.snapshot?.supported) setSnapshot(result.snapshot);
        parsed = {
          candidates: result.candidates ?? [],
          problems:
            result.problems ??
            (result.ok ? [] : [result.message ?? t('Could not parse snippet.', 'Không phân tích được đoạn JSON.')]),
        };
      } catch (error) {
        parsed = {
          candidates: [],
          problems: [operation.signal.aborted ? t('Cancelled.', 'Đã hủy.') : describeDialogError(error)],
        };
      } finally {
        signal.removeEventListener('abort', abort);
        if (activeMutationController === operation) activeMutationController = undefined;
      }
    });
    return parsed;
  };

  const switchTab = (next: HooksMainTab) => {
    if (task.busy() || inSubflow()) return;
    setMessage('');
    setActiveTab(next);
    if (next === 'Templates') {
      loadTemplates(false);
    } else if (next === 'Import') {
      runBackgroundImportScan(includeWorkspaceImport());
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

  // Notify parent container (e.g. ExtensionsDialog) only when Hooks Manager is active (never in fallback).
  createEffect(() => {
    if (isFallback() || !snapshot()) return;
    const hasSearch = Boolean(queries()[activeTab()]?.trim());
    props.onSubflowChange?.(Boolean(inSubflow() || hasSearch || activeTab() !== defaultBaseTab()));
    props.onFullscreenChange?.(inSubflow());
  });

  // Allow Esc to cancel an in-flight async mutation cleanly.
  useKeymap(
    {
      close: () => {
        if (activeMutationController) {
          activeMutationController.abort();
          setProgress(t('Cancelling…', 'Đang hủy…'));
        }
      },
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
    runMutation({type: hook.enabled ? 'disable' : 'enable', id: hook.id}, () => {
      if (popAfter) popFrameKeepMessage();
    });
  };

  const handleSaveHook = (payload: HookFormSavePayload) => {
    if (payload.mode === 'edit' && payload.id) {
      runMutation(
        {
          type: 'edit',
          id: payload.id,
          scope: payload.scope,
          event: payload.event,
          ...(payload.matcher ? {matcher: payload.matcher} : {}),
          definition: payload.definition,
        },
        () => {
          resetStack();
          setActiveTab('Configured');
        },
      );
      return;
    }
    runMutation(
      {
        type: 'add',
        scope: payload.scope,
        event: payload.event,
        ...(payload.matcher ? {matcher: payload.matcher} : {}),
        definition: payload.definition,
      },
      () => {
        resetStack();
        setActiveTab('Configured');
      },
    );
  };

  const handleInstallTemplate = (template: HookTemplate, scope: HookSettingsScope) => {
    runMutation(
      {
        type: 'add',
        scope,
        event: template.event,
        ...(template.matcher ? {matcher: template.matcher} : {}),
        definition: template.definition,
      },
      () => {
        loadTemplates(true);
        popFrameKeepMessage();
      },
    );
  };

  const handleImportItems = (
    scope: HookSettingsScope,
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => {
    if (!items.length) return;
    runMutation({type: 'import', scope, items}, () => {
      resetStack();
      setActiveTab('Configured');
    });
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

  const renderSubflow = (frame: HooksStackFrame, getSnap: () => HooksManagerSnapshot) => {
    switch (frame.kind) {
      case 'hook-actions': {
        const liveHook = () => getSnap().hooks.find(h => h.id === frame.hookId);
        return (
          <Show when={liveHook()}>
            {hook => (
              <HookActionsView
                hook={hook()}
                snapshot={getSnap()}
                width={size.width}
                embedded={props.embedded}
                busy={task.busy()}
                isActive={!task.busy()}
                notice={statusNotice()}
                onDryRun={h => pushFrame({kind: 'test', target: {kind: 'saved', hook: h}, initialMode: 'dry-run'})}
                onLiveTest={h => pushFrame({kind: 'test', target: {kind: 'saved', hook: h}, initialMode: 'live'})}
                onValidate={runValidateHook}
                onEdit={h => {
                  if (!isHookReadOnly(h)) pushFrame({kind: 'builder', mode: 'edit', hook: h});
                }}
                onToggleEnable={h => handleToggleEnable(h, true)}
                onRequestRemove={h => {
                  if (!isHookReadOnly(h)) pushFrame({kind: 'confirm-remove', hook: h});
                }}
                onOpenPermissions={handleOpenPermissions}
                onOpenPlugins={handleOpenPlugins}
                onBack={popFrame}
              />
            )}
          </Show>
        );
      }

      case 'confirm-remove':
        return (
          <OpenDialogConfirm
            title={t('Remove Hook', 'Xóa hook')}
            subtitle={formatHookScope(frame.hook, t)}
            message={t(
              `Remove ${frame.hook.event}${frame.hook.matcher ? ` (${safeText(frame.hook.matcher)})` : ''} from ${frame.hook.scope} settings?`,
              `Xóa hook ${frame.hook.event}${frame.hook.matcher ? ` (${safeText(frame.hook.matcher)})` : ''} khỏi cài đặt ${hookScopeLabel(frame.hook.scope, t)}?`,
            )}
            details={[
              t(`Command: ${safeText(frame.hook.command)}`, `Lệnh: ${safeText(frame.hook.command)}`),
              t(`Scope: ${formatHookScope(frame.hook, t)}`, `Phạm vi: ${formatHookScope(frame.hook, t)}`),
            ]}
            confirmLabel={t('Remove', 'Xóa')}
            cancelLabel={t('Cancel', 'Hủy')}
            confirmTone="error"
            defaultFocus="cancel"
            busy={task.busy()}
            busyText={t('Removing hook…', 'Đang xóa hook…')}
            width={size.width}
            embedded={props.embedded}
            isActive={!task.busy()}
            onConfirm={() => {
              const id = frame.hook.id;
              runMutation({type: 'remove', id}, () => {
                resetStack();
                setActiveTab('Configured');
              });
            }}
            onCancel={popFrame}
          />
        );

      case 'test':
        return (
          <HookTestView
            target={frame.target}
            snapshot={getSnap()}
            initialMode={frame.initialMode}
            width={size.width}
            embedded={props.embedded}
            busy={task.busy()}
            isActive={!task.busy()}
            onRunTest={opts => runTestAction(frame.target, opts)}
            onBack={popFrame}
          />
        );

      case 'validate':
        return (
          <HookValidateView
            title={frame.title}
            subtitle={frame.subtitle}
            ok={frame.ok}
            message={frame.message}
            issues={frame.issues}
            width={size.width}
            embedded={props.embedded}
            isActive={!task.busy()}
            onClose={popFrame}
          />
        );

      case 'template-install':
        return (
          <TemplateInstallPicker
            template={frame.template}
            width={size.width}
            embedded={props.embedded}
            busy={task.busy()}
            isActive={!task.busy()}
            notice={statusNotice()}
            onInstall={handleInstallTemplate}
            onCustomize={tpl => {
              popFrame();
              pushFrame({
                kind: 'builder',
                mode: 'add',
                preset: {
                  scope: 'user',
                  event: tpl.event,
                  matcher: tpl.matcher,
                  definition: tpl.definition,
                  sourceLabel: t(`template "${tpl.name}"`, `mẫu "${hookTemplateCopy(tpl, t).name}"`),
                },
              });
            }}
            onDryRun={draft => pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})}
            onBack={popFrame}
          />
        );

      case 'import-pick':
        return (
          <ImportCandidatePicker
            row={frame.row}
            width={size.width}
            embedded={props.embedded}
            busy={task.busy()}
            isActive={!task.busy()}
            notice={statusNotice()}
            onImport={handleImportItems}
            onCustomize={row => {
              popFrame();
              pushFrame({
                kind: 'builder',
                mode: 'add',
                preset: {
                  scope: row.candidate.untrustedWorkspace || row.source.untrustedWorkspace ? 'local' : 'user',
                  event: row.candidate.event,
                  matcher: row.candidate.matcher,
                  definition: row.candidate.definition,
                  sourceLabel: row.source.label,
                },
              });
            }}
            onDryRun={draft => pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})}
            onBack={popFrame}
          />
        );

      case 'add-choice':
        return (
          <AddHookChoiceView
            width={size.width}
            embedded={props.embedded}
            busy={task.busy()}
            isActive={!task.busy()}
            onChoose={choice => {
              if (choice === 'builder') pushFrame({kind: 'builder', mode: 'add'});
              else pushFrame({kind: 'paste-json'});
            }}
            onBack={popFrame}
          />
        );

      case 'paste-json':
        return (
          <PasteJsonHookView
            initialText={frame.initialText}
            autoParse={frame.autoParse}
            width={size.width}
            embedded={props.embedded}
            busy={task.busy()}
            isActive={!task.busy()}
            onParseSnippet={runParseSnippet}
            onImportParsed={handleImportItems}
            onBack={popFrame}
          />
        );

      case 'builder':
        return (
          <HookFormView
            mode={frame.mode}
            editingHook={frame.mode === 'edit' ? frame.hook : undefined}
            preset={frame.mode === 'add' ? frame.preset : undefined}
            width={size.width}
            embedded={props.embedded}
            busy={task.busy()}
            isActive={!task.busy()}
            notice={statusNotice()}
            onSave={handleSaveHook}
            onTestDraft={draft => pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})}
            onOpenPasteJson={
              frame.mode === 'add'
                ? () => {
                    popFrame();
                    pushFrame({kind: 'paste-json'});
                  }
                : undefined
            }
            onCancel={popFrame}
          />
        );
    }
  };

  return (
    <Show when={!isFallback()} fallback={props.fallback}>
      <Show
        when={snapshot()}
        fallback={
          <Show
            when={loadError()}
            fallback={
              <OpenDialogSelect
                title={t('Hooks', 'Hook')}
                options={[]}
                loading={!unsupported()}
                loadingText={t('Loading hooks…', 'Đang tải hook…')}
                emptyText={t(
                  'Hook management is not supported by this backend.',
                  'Backend này không hỗ trợ quản lý hook.',
                )}
                filterable={false}
                width={size.width}
                embedded={props.embedded}
                onClose={closeDialog}
              />
            }
          >
            {err => (
              <OpenDialogSelect
                title={t('Hooks', 'Hook')}
                options={[
                  {
                    id: 'retry',
                    value: 'retry',
                    title: t('Retry loading hooks', 'Thử tải hook lại'),
                    description: t(
                      'Re-fetch lifecycle hooks snapshot from backend',
                      'Tải lại trạng thái hook vòng đời từ backend',
                    ),
                    footer: t('Retry', 'Thử lại'),
                    footerTone: 'accent',
                  },
                ]}
                loading={initialLoading()}
                loadingText={t('Loading hooks…', 'Đang tải hook…')}
                notice={{text: err(), tone: 'error'}}
                filterable={false}
                selectLabel={t('retry', 'thử lại')}
                keybinds={[
                  {
                    id: 'retry',
                    chord: 'ctrl+r',
                    title: t('retry', 'thử lại'),
                    onTrigger: () => loadInitialSnapshot(),
                  },
                ]}
                onSelect={() => loadInitialSnapshot()}
                width={size.width}
                embedded={props.embedded}
                onClose={closeDialog}
              />
            )}
          </Show>
        }
      >
        {currentSnap => (
          <Show
            when={topFrame()}
            keyed
            fallback={
              <Switch>
                <Match when={activeTab() === 'Configured'}>
                  <ConfiguredHooksView
                    snapshot={currentSnap()}
                    tabs={dialogTabs()}
                    selectedTab={activeTab()}
                    onSelectTab={switchTab}
                    width={size.width}
                    embedded={props.embedded}
                    busy={task.busy()}
                    isActive={!task.busy()}
                    currentHookId={highlightedHookId()}
                    onHighlightHook={setHighlightedHookId}
                    query={queries().Configured}
                    onQueryChange={q => setTabQuery('Configured', q)}
                    notice={statusNotice()}
                    onRawPaste={handleRawPaste}
                    onToggleEnable={hook => handleToggleEnable(hook, false)}
                    onOpenActions={hook => pushFrame({kind: 'hook-actions', hookId: hook.id})}
                    onQuickTest={hook =>
                      pushFrame({kind: 'test', target: {kind: 'saved', hook}, initialMode: 'dry-run'})
                    }
                    onOpenAdd={() => pushFrame({kind: 'add-choice'})}
                    onRefresh={refreshSnapshot}
                    onClose={closeDialog}
                  />
                </Match>

                <Match when={activeTab() === 'Templates'}>
                  <TemplatesBrowserView
                    templates={templates()}
                    loading={templatesLoading()}
                    tabs={dialogTabs()}
                    selectedTab={activeTab()}
                    onSelectTab={switchTab}
                    width={size.width}
                    embedded={props.embedded}
                    busy={task.busy()}
                    isActive={!task.busy()}
                    query={queries().Templates}
                    onQueryChange={q => setTabQuery('Templates', q)}
                    notice={statusNotice()}
                    onRawPaste={handleRawPaste}
                    onPickTemplate={tpl => pushFrame({kind: 'template-install', template: tpl})}
                    onQuickTest={draft =>
                      pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
                    }
                    onOpenAdd={() => pushFrame({kind: 'add-choice'})}
                    onReload={() => loadTemplates(true)}
                    onClose={closeDialog}
                  />
                </Match>

                <Match when={activeTab() === 'Import'}>
                  <ImportHooksView
                    sources={importSources()}
                    loading={importLoading()}
                    includeWorkspace={includeWorkspaceImport()}
                    tabs={dialogTabs()}
                    selectedTab={activeTab()}
                    onSelectTab={switchTab}
                    width={size.width}
                    embedded={props.embedded}
                    busy={task.busy()}
                    isActive={!task.busy()}
                    query={queries().Import}
                    onQueryChange={q => setTabQuery('Import', q)}
                    notice={statusNotice()}
                    onRawPaste={handleRawPaste}
                    onPickCandidate={row => pushFrame({kind: 'import-pick', row})}
                    onImportAllTrusted={items => handleImportItems('user', items)}
                    onQuickTest={draft =>
                      pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
                    }
                    onToggleWorkspace={() => {
                      const next = !includeWorkspaceImport();
                      setIncludeWorkspaceImport(next);
                      runBackgroundImportScan(next);
                    }}
                    onOpenAdd={() => pushFrame({kind: 'add-choice'})}
                    onRescan={() => runBackgroundImportScan(includeWorkspaceImport())}
                    onClose={closeDialog}
                  />
                </Match>

                <Match when={activeTab() === 'Events'}>
                  <EventsCatalogView
                    snapshot={currentSnap()}
                    tabs={dialogTabs()}
                    selectedTab={activeTab()}
                    onSelectTab={switchTab}
                    width={size.width}
                    embedded={props.embedded}
                    busy={task.busy()}
                    isActive={!task.busy()}
                    query={queries().Events}
                    onQueryChange={q => setTabQuery('Events', q)}
                    notice={statusNotice()}
                    onRawPaste={handleRawPaste}
                    onAddHookForEvent={ev =>
                      pushFrame({
                        kind: 'builder',
                        mode: 'add',
                        preset: {scope: 'user', event: ev, sourceLabel: t(`event ${ev}`, `sự kiện ${ev}`)},
                      })
                    }
                    onOpenAdd={() => pushFrame({kind: 'add-choice'})}
                    onRefresh={refreshSnapshot}
                    onClose={closeDialog}
                  />
                </Match>
              </Switch>
            }
          >
            {frame => renderSubflow(frame, currentSnap)}
          </Show>
        )}
      </Show>
    </Show>
  );
}
