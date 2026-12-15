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
import {safeText} from '../../ui/primitives/text-layout';
import type {useClient} from '../../contexts/client';
import {describeDialogError, type useDialogTask} from '../../ui/dialog/picker-dialog';
import {type HookText} from './copy';
import {
  buildHookTestAction,
  formatMutationOutcomeMessage,
  progressTextForAction,
  type HooksMainTab,
  type HooksStackFrame,
  type HooksStudioTab,
  type HookTestTarget,
} from './types';
import {formatHookScope} from './views/configured-helpers';

export interface HooksActionsDeps {
  client: ReturnType<typeof useClient>;
  task: ReturnType<typeof useDialogTask>;
  t: HookText;
  initialTab: () => HooksStudioTab | undefined;
  activeTab: Accessor<HooksMainTab>;
  setActiveTab: Setter<HooksMainTab>;
  setDefaultBaseTab: Setter<HooksMainTab>;
  setSnapshot: Setter<HooksManagerSnapshot | undefined>;
  setUnsupported: Setter<boolean>;
  setLoadError: Setter<string>;
  initialLoading: Accessor<boolean>;
  setInitialLoading: Setter<boolean>;
  templatesLoaded: Accessor<boolean>;
  setTemplatesLoaded: Setter<boolean>;
  templatesLoading: Accessor<boolean>;
  setTemplatesLoading: Setter<boolean>;
  setTemplates: Setter<HookTemplate[]>;
  setImportSources: Setter<HookImportSource[]>;
  setImportLoading: Setter<boolean>;
  includeWorkspaceImport: Accessor<boolean>;
  setMessage: Setter<string>;
  setNoticeTone: Setter<'info' | 'success' | 'warning' | 'error'>;
  setProgress: Setter<string>;
  pushFrame: (frame: HooksStackFrame) => void;
}

export function useHooksActions(deps: HooksActionsDeps) {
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
      deps.setProgress(deps.t('Cancelling…', 'Đang hủy…'));
    }
  };

  const runManagedOp = async <T>(
    progressText: string | undefined,
    work: (operation: AbortController) => Promise<T>,
    onError: (error: unknown, aborted: boolean) => T | void,
  ): Promise<T | undefined> => {
    if (progressText !== undefined) deps.setProgress(progressText);
    const operation = new AbortController();
    activeMutationController = operation;
    let out: T | undefined;
    await deps.task.run(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        out = await work(operation);
      } catch (error) {
        out = onError(error, operation.signal.aborted) ?? undefined;
      } finally {
        signal.removeEventListener('abort', abort);
        if (activeMutationController === operation) activeMutationController = undefined;
        if (mounted && progressText !== undefined) deps.setProgress('');
      }
    });
    return out;
  };

  const runBackgroundImportScan = (includeWorkspace: boolean) => {
    if (typeof deps.client.manageHooks !== 'function') return;
    scanController?.abort();
    const controller = new AbortController();
    scanController = controller;
    deps.setImportLoading(true);
    void deps.client
      .manageHooks({type: 'import-scan', includeWorkspace}, controller.signal)
      .then(res => {
        if (!mounted || controller.signal.aborted) return;
        if (res.importSources) deps.setImportSources(res.importSources);
        if (res.snapshot?.supported) deps.setSnapshot(res.snapshot);
      })
      .catch(() => undefined)
      .finally(() => {
        if (mounted && scanController === controller) deps.setImportLoading(false);
      });
  };

  const loadTemplates = (force = false) => {
    if (typeof deps.client.manageHooks !== 'function') return;
    if (!force && (deps.templatesLoaded() || deps.templatesLoading())) return;
    templatesController?.abort();
    const controller = new AbortController();
    templatesController = controller;
    deps.setTemplatesLoading(true);
    void deps.client
      .manageHooks({type: 'templates'}, controller.signal)
      .then(res => {
        if (!mounted || controller.signal.aborted) return;
        if (res.templates) deps.setTemplates(res.templates);
        if (res.snapshot?.supported) deps.setSnapshot(res.snapshot);
        deps.setTemplatesLoaded(true);
      })
      .catch(error => {
        if (!mounted || controller.signal.aborted) return;
        deps.setNoticeTone('error');
        deps.setMessage(describeDialogError(error));
      })
      .finally(() => {
        if (mounted && templatesController === controller) deps.setTemplatesLoading(false);
      });
  };

  const loadInitialSnapshot = () => {
    if (typeof deps.client.hooksManager !== 'function') {
      deps.setUnsupported(true);
      return;
    }
    if (deps.initialLoading()) return;
    deps.setLoadError('');
    deps.setInitialLoading(true);
    void deps.client
      .hooksManager()
      .then(snap => {
        if (!mounted) return;
        if (!snap || !snap.supported) {
          deps.setUnsupported(true);
          return;
        }
        deps.setUnsupported(false);
        deps.setLoadError('');
        deps.setSnapshot(snap);

        // Smart Default View: when initialTab is omitted and no hooks are configured, land straight in Templates.
        if (!appliedSmartDefault) {
          appliedSmartDefault = true;
          if (deps.initialTab() === undefined && snap.hooks.length === 0) {
            deps.setActiveTab('Templates');
            deps.setDefaultBaseTab('Templates');
            loadTemplates(false);
          } else if (deps.activeTab() === 'Templates') {
            loadTemplates(false);
          }
        }
        runBackgroundImportScan(false);
      })
      .catch(error => {
        if (!mounted) return;
        if (error instanceof CosmewError && error.code === 'UNSUPPORTED') {
          deps.setUnsupported(true);
          return;
        }
        deps.setLoadError(describeDialogError(error));
      })
      .finally(() => {
        if (mounted) deps.setInitialLoading(false);
      });
  };

  const refreshSnapshot = () => {
    if (deps.task.busy() || typeof deps.client.hooksManager !== 'function') return;
    deps.setMessage('');
    deps.setProgress(deps.t('Refreshing hooks…', 'Đang làm mới hook…'));
    void deps.task.run(async () => {
      try {
        const latest = await deps.client.hooksManager();
        if (!mounted) return;
        if (latest.supported) {
          deps.setSnapshot(latest);
          deps.setNoticeTone('info');
          deps.setMessage(deps.t('Hooks refreshed.', 'Đã làm mới hook.'));
        }
      } catch (error) {
        if (mounted) {
          deps.setNoticeTone('error');
          deps.setMessage(describeDialogError(error));
        }
      } finally {
        if (mounted) deps.setProgress('');
      }
    });
  };

  const reportError = (error: unknown, aborted: boolean) => {
    if (!mounted) return;
    deps.setNoticeTone('error');
    deps.setMessage(aborted ? deps.t('Cancelled.', 'Đã hủy.') : describeDialogError(error));
  };

  const runMutation = (
    action: HookManagementAction,
    onSuccess?: (result: Awaited<ReturnType<typeof deps.client.manageHooks>>) => void,
  ) => {
    if (deps.task.busy() || typeof deps.client.manageHooks !== 'function') return;
    deps.setMessage('');
    void runManagedOp(
      progressTextForAction(action, deps.t),
      async operation => {
        const result = await deps.client.manageHooks(action, operation.signal);
        if (!mounted) return;
        if (operation.signal.aborted) {
          deps.setNoticeTone('info');
          deps.setMessage(deps.t('Cancelled.', 'Đã hủy.'));
          return;
        }
        if (result.snapshot?.supported) deps.setSnapshot(result.snapshot);
        deps.setNoticeTone(result.ok ? 'success' : 'error');
        deps.setMessage(formatMutationOutcomeMessage(action, result.ok, result.message, result.problems, deps.t));
        if (result.ok) {
          deps.setTemplatesLoaded(false);
          runBackgroundImportScan(deps.includeWorkspaceImport());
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
    if (deps.task.busy() || typeof deps.client.manageHooks !== 'function') return undefined;
    deps.setMessage('');
    const action = buildHookTestAction(target, opts);
    return runManagedOp(
      undefined,
      async operation => {
        const result = await deps.client.manageHooks(action, operation.signal);
        if (!mounted || operation.signal.aborted) return undefined;
        if (result.snapshot?.supported) deps.setSnapshot(result.snapshot);
        if (!result.ok && result.message && !result.testResult) {
          deps.setNoticeTone('error');
          deps.setMessage(safeText(result.message));
        }
        return result.testResult;
      },
      reportError,
    );
  };

  const runValidateHook = (hook: ManagedHookView) => {
    if (deps.task.busy() || typeof deps.client.manageHooks !== 'function') return;
    deps.setMessage('');
    void runManagedOp(
      deps.t('Validating hook…', 'Đang kiểm tra hook…'),
      async operation => {
        const res = await deps.client.manageHooks({type: 'validate', id: hook.id}, operation.signal);
        if (!mounted || operation.signal.aborted) return;
        if (res.snapshot?.supported) deps.setSnapshot(res.snapshot);
        deps.pushFrame({
          kind: 'validate',
          title: deps.t(
            `Validate · ${hook.event}${hook.matcher ? ` · ${safeText(hook.matcher)}` : ''}`,
            `Kiểm tra · ${hook.event}${hook.matcher ? ` · ${safeText(hook.matcher)}` : ''}`,
          ),
          subtitle: formatHookScope(hook, deps.t),
          ok: res.ok,
          message: res.message,
          issues: res.issues ?? [],
        });
      },
      reportError,
    );
  };

  const runParseSnippet = async (text: string): Promise<{candidates: HookImportCandidate[]; problems: string[]}> => {
    if (typeof deps.client.manageHooks !== 'function') {
      return {
        candidates: [],
        problems: [
          deps.t('Hook management is not supported on this backend.', 'Backend này không hỗ trợ quản lý hook.'),
        ],
      };
    }
    const parsed = await runManagedOp(
      undefined,
      async operation => {
        const result = await deps.client.manageHooks({type: 'parse-snippet', text}, operation.signal);
        if (!mounted || operation.signal.aborted) return {candidates: [], problems: []};
        if (result.snapshot?.supported) deps.setSnapshot(result.snapshot);
        return {
          candidates: result.candidates ?? [],
          problems:
            result.problems ??
            (result.ok
              ? []
              : [result.message ?? deps.t('Could not parse snippet.', 'Không phân tích được đoạn JSON.')]),
        };
      },
      (error, aborted) => ({
        candidates: [],
        problems: [aborted ? deps.t('Cancelled.', 'Đã hủy.') : describeDialogError(error)],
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
