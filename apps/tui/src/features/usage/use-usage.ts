import {createEffect, createSignal} from 'solid-js';
import {useClient, useStatus} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useUiLanguage} from '../../contexts/ui-language';
import {useWorkspaceReportClient} from '../../contexts/workspace-report';
import {isRemoteClient} from '../../platform/client-call';
import {reportRows} from './logic';
import type {UsageState, UseUsageOptions} from './types';

export function useUsage(options: UseUsageOptions): UsageState {
  const client = useClient();
  const reportClient = useWorkspaceReportClient();
  const {language} = useUiLanguage();
  const status = useStatus();
  const kind = () => options.kind ?? 'usage';
  const draft = () => options.draft ?? '';
  const [details, setDetails] = createSignal(false);
  const [offset, setOffset] = createSignal(0);

  createEffect(() => {
    const currentKind = kind();
    setOffset(0);
    setDetails(false);
    if (currentKind === 'status' && client.toolsEnabled()) void client.refreshWorkspaceDiff().catch(() => {});
  });

  // Settings quản lý phím của Status/Usage; ở đây chỉ xử lý cuộn cho /context.
  const own = () => (options.isActive ?? true) && kind() === 'context';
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
  const currentRows = () => {
    status();
    return reportRows(safeReportClient, kind(), draft(), details(), language());
  };
  const maxRowOffset = () => Math.max(0, currentRows().length - 1);

  useKeymap(
    {
      previous: () => {
        setOffset(n => Math.max(0, n - 1));
      },
      next: () => {
        setOffset(n => Math.min(maxRowOffset(), n + 1));
      },
      submit: () => {
        options.onClose();
      },
    },
    {isActive: own},
  );
  createKeybindings(
    {
      Select: {
        'select:pageUp': () => {
          setOffset(n => Math.max(0, n - 8));
        },
        'select:pageDown': () => {
          setOffset(n => Math.min(maxRowOffset(), n + 8));
        },
        'select:first': () => {
          setOffset(0);
        },
        'select:last': () => {
          setOffset(maxRowOffset());
        },
      },
    },
    {
      isActive: own,
      onKey: (input, key) => {
        if (key.ctrl || key.meta || key.eventType === 'release') return;
        if (input.toLowerCase() === 'd' || (kind() === 'status' && (key.tab || key.leftArrow || key.rightArrow))) {
          setDetails(v => !v);
          setOffset(0);
          return true;
        }
        if (key.pageDown) {
          setOffset(n => Math.min(maxRowOffset(), n + 8));
          return true;
        }
        if (key.pageUp) {
          setOffset(n => Math.max(0, n - 8));
          return true;
        }
      },
    },
  );

  return {
    get kind() {
      return kind();
    },
    /** Các dòng báo cáo thuần (cho caller headless, test); tính theo nhu cầu vì các panel tự vẽ giao diện riêng. */
    get rows() {
      return currentRows();
    },
    get details() {
      return details();
    },
    get offset() {
      return offset();
    },
  };
}
