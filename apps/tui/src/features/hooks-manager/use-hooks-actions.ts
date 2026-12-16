import {onCleanup, type Accessor, type Setter} from 'solid-js';
import {
  CosmewError,
  type HookImportCandidate,
  type HookImportSource,
  type HookInput,
  type HookManagementAction,
  type HooksManagerSnapshot,
  type HookTemplate,
  type HookTestResult,
  type ManagedHookView,
} from '@cosmew/contracts';
import type {useClient} from '../../contexts/client';
import {safeText} from '../../ui/primitives/text-layout';
import {describeDialogError, type useDialogTask} from '../../ui/dialog/picker-dialog';
import {type HookText} from './copy';
import {buildHookTestAction, formatMutationOutcomeMessage, progressTextForAction} from './logic';
import type {HooksMainTab, HooksStackFrame, HooksStudioTab, HookTestTarget} from './types';
import {formatHookScope} from './configured-helpers';

export interface HooksActionsDeps {
  client: ReturnType<typeof useClient>;
  task: ReturnType<typeof useDialogTask>;
  t: HookText;
  navigation: {
    initialTab: () => HooksStudioTab | undefined;
    activeTab: Accessor<HooksMainTab>;
    setActiveTab: Setter<HooksMainTab>;
    setDefaultBaseTab: Setter<HooksMainTab>;
    pushFrame: (frame: HooksStackFrame) => void;
  };
  snapshotState: {
    setSnapshot: Setter<HooksManagerSnapshot | undefined>;
    setUnsupported: Setter<boolean>;
    setLoadError: Setter<string>;
    initialLoading: Accessor<boolean>;
    setInitialLoading: Setter<boolean>;
  };
  templatesState: {
    loaded: Accessor<boolean>;
    setLoaded: Setter<boolean>;
    loading: Accessor<boolean>;
    setLoading: Setter<boolean>;
    setTemplates: Setter<HookTemplate[]>;
  };
  importState: {
    setSources: Setter<HookImportSource[]>;
    setLoading: Setter<boolean>;
    includeWorkspace: Accessor<boolean>;
  };
  notice: {
    setMessage: Setter<string>;
    setTone: Setter<'info' | 'success' | 'warning' | 'error'>;
    setProgress: Setter<string>;
  };
}

export function useHooksActions(deps: HooksActionsDeps) {
  const {client, task, t, navigation, snapshotState, templatesState, importState, notice} = deps;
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

  const cancelActiveMutation = () => {
    if (activeMutationController) {
      activeMutationController.abort();
      notice.setProgress(t('Cancelling…', 'Đang hủy…'));
    }
  };

  const runManagedOp = async <T>(
    progressText: string | undefined,
    work: (operation: AbortController) => Promise<T>,
    onError: (error: unknown, aborted: boolean) => T | void,
  ): Promise<T | undefined> => {
    if (progressText !== undefined) notice.setProgress(progressText);
    const operation = new AbortController();
    activeMutationController = operation;
    let out: T | undefined;
    await task.run(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        out = await work(operation);
      } catch (error) {
        out = onError(error, operation.signal.aborted) ?? undefined;
      } finally {
        signal.removeEventListener('abort', abort);
        if (activeMutationController === operation) activeMutationController = undefined;
        if (mounted && progressText !== undefined) notice.setProgress('');
      }
    });
    return out;
  };

  const runBackgroundImportScan = (includeWorkspace: boolean) => {
    if (typeof client.manageHooks !== 'function') return;
    scanController?.abort();
    const controller = new AbortController();
    scanController = controller;
    importState.setLoading(true);
    void client
      .manageHooks({type: 'import-scan', includeWorkspace}, controller.signal)
      .then(res => {
        if (!mounted || controller.signal.aborted) return;
        if (res.importSources) importState.setSources(res.importSources);
        if (res.snapshot?.supported) snapshotState.setSnapshot(res.snapshot);
      })
      .catch(() => undefined)
      .finally(() => {
        if (mounted && scanController === controller) importState.setLoading(false);
      });
  };

  const loadTemplates = (force = false) => {
    if (typeof client.manageHooks !== 'function') return;
    if (!force && (templatesState.loaded() || templatesState.loading())) return;
    templatesController?.abort();
    const controller = new AbortController();
    templatesController = controller;
    templatesState.setLoading(true);
    void client
      .manageHooks({type: 'templates'}, controller.signal)
      .then(res => {
        if (!mounted || controller.signal.aborted) return;
        if (res.templates) templatesState.setTemplates(res.templates);
        if (res.snapshot?.supported) snapshotState.setSnapshot(res.snapshot);
        templatesState.setLoaded(true);
      })
      .catch(error => {
        if (!mounted || controller.signal.aborted) return;
        notice.setTone('error');
        notice.setMessage(describeDialogError(error));
      })
      .finally(() => {
        if (mounted && templatesController === controller) templatesState.setLoading(false);
      });
  };

  const loadInitialSnapshot = () => {
    if (typeof client.hooksManager !== 'function') {
      snapshotState.setUnsupported(true);
      return;
    }
    if (snapshotState.initialLoading()) return;
    snapshotState.setLoadError('');
    snapshotState.setInitialLoading(true);
    void client
      .hooksManager()
      .then(snap => {
        if (!mounted) return;
        if (!snap || !snap.supported) {
          snapshotState.setUnsupported(true);
          return;
        }
        snapshotState.setUnsupported(false);
        snapshotState.setLoadError('');
        snapshotState.setSnapshot(snap);

        // Mặc định thông minh: bỏ qua initialTab và chưa có hook nào thì mở thẳng tab Templates.
        if (!appliedSmartDefault) {
          appliedSmartDefault = true;
          if (navigation.initialTab() === undefined && snap.hooks.length === 0) {
            navigation.setActiveTab('Templates');
            navigation.setDefaultBaseTab('Templates');
            loadTemplates(false);
          } else if (navigation.activeTab() === 'Templates') {
            loadTemplates(false);
          }
        }
        runBackgroundImportScan(false);
      })
      .catch(error => {
        if (!mounted) return;
        if (error instanceof CosmewError && error.code === 'UNSUPPORTED') {
          snapshotState.setUnsupported(true);
          return;
        }
        snapshotState.setLoadError(describeDialogError(error));
      })
      .finally(() => {
        if (mounted) snapshotState.setInitialLoading(false);
      });
  };

  const refreshSnapshot = () => {
    if (task.busy() || typeof client.hooksManager !== 'function') return;
    notice.setMessage('');
    notice.setProgress(t('Refreshing hooks…', 'Đang làm mới hook…'));
    void task.run(async () => {
      try {
        const latest = await client.hooksManager();
        if (!mounted) return;
        if (latest.supported) {
          snapshotState.setSnapshot(latest);
          notice.setTone('info');
          notice.setMessage(t('Hooks refreshed.', 'Đã làm mới hook.'));
        }
      } catch (error) {
        if (mounted) {
          notice.setTone('error');
          notice.setMessage(describeDialogError(error));
        }
      } finally {
        if (mounted) notice.setProgress('');
      }
    });
  };

  const reportError = (error: unknown, aborted: boolean) => {
    if (!mounted) return;
    notice.setTone('error');
    notice.setMessage(aborted ? t('Cancelled.', 'Đã hủy.') : describeDialogError(error));
  };

  const runMutation = (
    action: HookManagementAction,
    onSuccess?: (result: Awaited<ReturnType<typeof client.manageHooks>>) => void,
  ) => {
    if (task.busy() || typeof client.manageHooks !== 'function') return;
    notice.setMessage('');
    void runManagedOp(
      progressTextForAction(action, t),
      async operation => {
        const result = await client.manageHooks(action, operation.signal);
        if (!mounted) return;
        if (operation.signal.aborted) {
          notice.setTone('info');
          notice.setMessage(t('Cancelled.', 'Đã hủy.'));
          return;
        }
        if (result.snapshot?.supported) snapshotState.setSnapshot(result.snapshot);
        notice.setTone(result.ok ? 'success' : 'error');
        notice.setMessage(formatMutationOutcomeMessage(action, result.ok, result.message, result.problems, t));
        if (result.ok) {
          templatesState.setLoaded(false);
          runBackgroundImportScan(importState.includeWorkspace());
          onSuccess?.(result);
        }
      },
      reportError,
    );
  };

  const runTestAction = async (
    target: HookTestTarget,
    opts: {live: boolean; sampleInput?: Partial<HookInput>},
  ): Promise<HookTestResult | undefined> => {
    if (task.busy() || typeof client.manageHooks !== 'function') return undefined;
    notice.setMessage('');
    const action = buildHookTestAction(target, opts);
    return runManagedOp(
      undefined,
      async operation => {
        const result = await client.manageHooks(action, operation.signal);
        if (!mounted || operation.signal.aborted) return undefined;
        if (result.snapshot?.supported) snapshotState.setSnapshot(result.snapshot);
        if (!result.ok && result.message && !result.testResult) {
          notice.setTone('error');
          notice.setMessage(safeText(result.message));
        }
        return result.testResult;
      },
      reportError,
    );
  };

  const runValidateHook = (hook: ManagedHookView) => {
    if (task.busy() || typeof client.manageHooks !== 'function') return;
    notice.setMessage('');
    void runManagedOp(
      t('Validating hook…', 'Đang kiểm tra hook…'),
      async operation => {
        const res = await client.manageHooks({type: 'validate', id: hook.id}, operation.signal);
        if (!mounted || operation.signal.aborted) return;
        if (res.snapshot?.supported) snapshotState.setSnapshot(res.snapshot);
        navigation.pushFrame({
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
      },
      reportError,
    );
  };

  const runParseSnippet = async (text: string): Promise<{candidates: HookImportCandidate[]; problems: string[]}> => {
    if (typeof client.manageHooks !== 'function') {
      return {
        candidates: [],
        problems: [t('Hook management is not supported on this backend.', 'Backend này không hỗ trợ quản lý hook.')],
      };
    }
    const parsed = await runManagedOp(
      undefined,
      async operation => {
        const result = await client.manageHooks({type: 'parse-snippet', text}, operation.signal);
        if (!mounted || operation.signal.aborted) return {candidates: [], problems: []};
        if (result.snapshot?.supported) snapshotState.setSnapshot(result.snapshot);
        return {
          candidates: result.candidates ?? [],
          problems:
            result.problems ??
            (result.ok ? [] : [result.message ?? t('Could not parse snippet.', 'Không phân tích được đoạn JSON.')]),
        };
      },
      (error, aborted) => ({
        candidates: [],
        problems: [aborted ? t('Cancelled.', 'Đã hủy.') : describeDialogError(error)],
      }),
    );
    return parsed ?? {candidates: [], problems: []};
  };

  return {
    cancelActiveMutation,
    runBackgroundImportScan,
    loadTemplates,
    loadInitialSnapshot,
    refreshSnapshot,
    runMutation,
    runTestAction,
    runValidateHook,
    runParseSnippet,
  };
}
