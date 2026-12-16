import {createSignal, onCleanup} from 'solid-js';
import type {
  PluginDoctorReport,
  PluginManagementAction,
  PluginManagementResult,
  PluginSnapshot,
} from '@cosmew/contracts';
import {formatPluginResult} from '../presentation';
import {useClient} from '../../../contexts/client';
import {useKeymap} from '../../../contexts/keymap';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {useDialogTask} from '../../../ui/dialog/picker-dialog';
import type {PluginDialogModal} from '../types';

export interface RunPluginActionOptions {
  busyText?: string;
  routeErrorToModal?: boolean;
  after?: (res: PluginManagementResult) => void;
}

export function usePluginActionRunner(deps: {
  getModalStack: () => readonly (PluginDialogModal | null)[];
  setLatestSnapshot: (snapshot: PluginSnapshot) => void;
  refresh: () => void;
}) {
  const client = useClient();
  const translate = useTranslateText();
  const {language} = useUiLanguage();
  const task = useDialogTask();

  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const [installingSpec, setInstallingSpec] = createSignal<string | null>(null);
  const [importingKey, setImportingKey] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<OpenDialogStatusNotice | undefined>(undefined);
  const [modalError, setModalError] = createSignal<string | undefined>(undefined);
  const [cancelling, setCancelling] = createSignal(false);
  const [doctorReports, setDoctorReports] = createSignal<Record<string, PluginDoctorReport>>({});

  const clearDoctorReportFor = (pluginId: string) => {
    setDoctorReports(prev => {
      if (!(pluginId in prev)) return prev;
      const next = {...prev};
      delete next[pluginId];
      return next;
    });
  };

  const runAction = (action: PluginManagementAction, opts?: RunPluginActionOptions) => {
    if (task.busy()) return;
    setCancelling(false);
    setModalError(undefined);
    if (opts?.busyText) {
      setNotice({text: opts.busyText, tone: 'info', busy: true});
    }
    let completedResult: PluginManagementResult | undefined;
    void task
      .run(async signal => {
        try {
          const res = await client.managePlugin(action, signal);
          if (!mounted) return;
          if (signal.aborted) {
            const msg = translate(
              'Cancelled. Check plugin state before retrying.',
              'Đã hủy. Kiểm tra trạng thái plugin trước khi thử lại.',
            );
            setNotice({text: msg, tone: 'warning'});
            if (opts?.routeErrorToModal) setModalError(msg);
            return;
          }
          if (res.snapshot) {
            deps.setLatestSnapshot(res.snapshot);
          }
          deps.refresh();
          if (
            action.type === 'trust' ||
            action.type === 'revoke' ||
            action.type === 'enable' ||
            action.type === 'disable' ||
            action.type === 'update' ||
            action.type === 'rollback' ||
            action.type === 'uninstall'
          ) {
            const keepActiveDoctor = deps
              .getModalStack()
              .some(step => step?.kind === 'doctor' && step.pluginId === action.id);
            if (action.id && !keepActiveDoctor) clearDoctorReportFor(action.id);
            else if (!action.id) setDoctorReports({});
          } else if (action.type === 'reload') {
            setDoctorReports({});
          }
          const message = formatPluginResult(action, res, language());
          if (!res.ok) {
            setNotice({text: message, tone: 'error'});
            if (opts?.routeErrorToModal) setModalError(message);
          } else {
            setNotice({text: message, tone: 'success'});
            setModalError(undefined);
          }
          completedResult = res;
        } catch (error) {
          if (!mounted) return;
          if (signal.aborted) {
            const msg = translate(
              'Cancelled. Check plugin state before retrying.',
              'Đã hủy. Kiểm tra trạng thái plugin trước khi thử lại.',
            );
            setNotice({text: msg, tone: 'warning'});
            if (opts?.routeErrorToModal) setModalError(msg);
            return;
          }
          const fallback = translate('Plugin action failed.', 'Thao tác với plugin thất bại.');
          const detail = error instanceof Error ? error.message : '';
          const msg = !detail ? fallback : language() === 'vi' ? `${fallback} ${detail}` : detail;
          setNotice({text: msg, tone: 'error'});
          if (opts?.routeErrorToModal) setModalError(msg);
        } finally {
          if (mounted) {
            setCancelling(false);
            setInstallingSpec(null);
            setImportingKey(null);
          }
        }
      })
      .then(() => {
        if (mounted && completedResult) {
          opts?.after?.(completedResult);
        }
      });
  };

  // Cho phép nhấn Esc để hủy mọi thao tác plugin bất đồng bộ chạy lâu (install/search/update/doctor).
  useKeymap(
    {
      close: () => {
        setCancelling(true);
        setNotice({text: translate('Cancelling…', 'Đang hủy…'), tone: 'warning', busy: true});
        task.cancel();
      },
    },
    {isActive: task.busy},
  );

  return {
    task,
    installingSpec,
    setInstallingSpec,
    importingKey,
    setImportingKey,
    notice,
    setNotice,
    modalError,
    setModalError,
    cancelling,
    doctorReports,
    setDoctorReports,
    runAction,
  };
}

export type PluginActionRunner = ReturnType<typeof usePluginActionRunner>;
