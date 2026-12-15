import {createSignal, onCleanup, onMount} from 'solid-js';
import {
  McpManagementError,
  type McpCatalogItem,
  type McpManagedServer,
  type McpManagementAction,
  type McpManagerSnapshot,
} from '@cosmew/sdk';
import {mcpManagerMessage} from '../copy';
import {safeText} from '../../../ui/primitives/text-layout';
import {useClient} from '../../../contexts/client';
import {useTranslateText} from '../../../contexts/ui-language';
import {mcpActionProgressText} from '../presentation-actions';

export function useMcpManagerActions(opts: {
  taskRun: (work: (signal: AbortSignal) => Promise<void>) => Promise<void>;
  acceptSnapshot: (snapshot: McpManagerSnapshot) => void;
  setSnapshot: (snapshot: McpManagerSnapshot) => void;
  setLoadError: (value: boolean) => void;
  setEntries: (entries: McpCatalogItem[]) => void;
  setNextCursor: (cursor: string | undefined) => void;
  setLastQuery: (query: string) => void;
  setMessage: (msg: string) => void;
  setNoticeTone: (tone: 'info' | 'success' | 'error') => void;
  onActionSettled?: (action: McpManagementAction, snapshot: McpManagerSnapshot, server?: McpManagedServer) => void;
}) {
  const tr = useTranslateText();
  const client = useClient();
  const [progress, setProgress] = createSignal('');
  const [pendingServers, setPendingServers] = createSignal<ReadonlySet<string>>(new Set());
  let controller: AbortController | null = null;
  let mounted = true;

  const markPending = (name: string | undefined, active: boolean) => {
    if (!name) return;
    setPendingServers(prev => {
      const next = new Set(prev);
      if (active) next.add(name);
      else next.delete(name);
      return next;
    });
  };

  onMount(() => {
    void client
      .mcpManager()
      .then(result => {
        if (mounted) opts.setSnapshot(result);
      })
      .catch(() => {
        if (mounted) opts.setLoadError(true);
      });
  });

  onCleanup(() => {
    mounted = false;
    controller?.abort();
  });

  const run = (action: McpManagementAction) => {
    if (controller) return;
    opts.setMessage('');
    if (action.type === 'search') opts.setLastQuery(action.query);
    if (action.type === 'recommended') opts.setLastQuery('');
    const targetName =
      action.type === 'add' || action.type === 'install' ? action.name : 'name' in action ? action.name : undefined;
    markPending(targetName, true);
    setProgress(mcpActionProgressText(action, tr));
    const operation = new AbortController();
    controller = operation;
    void opts.taskRun(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        const result = await client.manageMcp(action, operation.signal);
        if (!mounted) return;
        opts.acceptSnapshot(result.snapshot);
        if (operation.signal.aborted) {
          opts.setNoticeTone('info');
          opts.setMessage(
            tr(
              'Cancelled. Check current state before retrying.',
              'Đã hủy. Kiểm tra trạng thái hiện tại trước khi thử lại.',
            ),
          );
          return;
        }
        opts.setNoticeTone('success');
        opts.setMessage(
          result.message === undefined ? tr('Done.', 'Hoàn tất.') : mcpManagerMessage(result.message, tr),
        );
        if (result.entries) {
          opts.setEntries(result.entries);
          opts.setNextCursor(result.nextCursor);
        }
        if (result.logout) {
          opts.setMessage(
            result.logout.remoteRevoked
              ? tr('Signed out and revoked remote access.', 'Đã đăng xuất và thu hồi quyền truy cập từ xa.')
              : tr('Signed out locally on this device.', 'Đã đăng xuất trên thiết bị này.'),
          );
        }
        const targetServer = result.snapshot.servers.find(server => server.name === targetName);
        opts.onActionSettled?.(action, result.snapshot, targetServer);
      } catch (error) {
        if (action.type === 'login' && !operation.signal.aborted && mounted) {
          const latest = await client.mcpManager().catch(() => undefined);
          if (latest && mounted && !operation.signal.aborted) {
            opts.setSnapshot(latest);
          }
        }
        if (mounted) {
          opts.setNoticeTone('error');
          opts.setMessage(
            operation.signal.aborted
              ? tr(
                  'Cancelled. Check current state before retrying.',
                  'Đã hủy. Kiểm tra trạng thái hiện tại trước khi thử lại.',
                )
              : error instanceof McpManagementError
                ? tr(safeText(error.message), `Thao tác với MCP thất bại. ${safeText(error.message)}`)
                : tr(
                    'Action failed. Check details below and retry.',
                    'Thao tác thất bại. Xem chi tiết bên dưới rồi thử lại.',
                  ),
          );
        }
      } finally {
        signal.removeEventListener('abort', abort);
        controller = null;
        if (mounted) {
          markPending(targetName, false);
          setProgress('');
        }
      }
    });
  };

  const refresh = () => {
    if (controller) return;
    const operation = new AbortController();
    controller = operation;
    setProgress(tr('Refreshing status…', 'Đang làm mới trạng thái…'));
    opts.setMessage('');
    void opts.taskRun(async () => {
      try {
        const latest = await client.mcpManager();
        if (!mounted) return;
        opts.acceptSnapshot(latest);
        opts.setLoadError(false);
        opts.setNoticeTone('info');
        opts.setMessage(
          operation.signal.aborted
            ? tr(
                'Cancelled. Check current state before retrying.',
                'Đã hủy. Kiểm tra trạng thái hiện tại trước khi thử lại.',
              )
            : tr('Status refreshed.', 'Đã làm mới trạng thái.'),
        );
      } catch {
        if (mounted) {
          opts.setNoticeTone('error');
          opts.setMessage(tr('Could not refresh status. Try again.', 'Không làm mới được trạng thái. Hãy thử lại.'));
        }
      } finally {
        controller = null;
        if (mounted) setProgress('');
      }
    });
  };

  const cancelInFlight = (): boolean => {
    if (!controller) return false;
    controller.abort();
    setProgress(tr('Cancelling… waiting for cleanup', 'Đang hủy và chờ dọn dẹp…'));
    return true;
  };

  return {progress, pendingServers, run, refresh, cancelInFlight};
}
