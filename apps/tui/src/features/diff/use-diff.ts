import {createEffect, createSignal, onCleanup, onMount, untrack, type Accessor} from 'solid-js';
import type {WorkspaceDiffBase, WorkspaceDiffReport} from '@cosmew/sdk';
import {useClient, useEvents} from '../../contexts/client';
import {useTranslateText} from '../../contexts/ui-language';
import {isRemoteClient} from '../../platform/client-call';

export function useDiff(open: boolean | Accessor<boolean> = false, initialBase: WorkspaceDiffBase = 'uncommitted') {
  const tr = useTranslateText();
  const client = useClient();
  let base: WorkspaceDiffBase = initialBase;
  let toolsEnabled = client.toolsEnabled();
  let generation = 0;
  let pending = false;
  let session = client.activeSession()?.id;
  let remoteReport: WorkspaceDiffReport | undefined;
  const read = (): WorkspaceDiffReport => {
    try {
      if (!isRemoteClient(client)) return client.getWorkspaceDiff({base: base});
      if (remoteReport) return remoteReport;
      throw new Error(tr('Loading diff…', 'Đang tải thay đổi…'));
    } catch {
      return {
        workspace: '',
        gitAvailable: false,
        state: 'error',
        message: tr('Workspace diff unavailable', 'Không thể xem thay đổi trong thư mục'),
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    }
  };
  const [report, setReport] = createSignal(read());
  const [error, setError] = createSignal<string>();
  const refresh = async (nextBase: WorkspaceDiffBase = base) => {
    base = nextBase;
    const request = ++generation;
    const sessionId = client.activeSession()?.id;
    pending = true;
    // Giữ nguyên nguồn/khả năng đang kiểm tra cho tới khi bản thay thế sẵn sàng.
    setReport(previous =>
      previous.files.length ? previous : {...previous, message: tr('Loading diff…', 'Đang tải thay đổi…')},
    );
    try {
      const next = await client.refreshWorkspaceDiff({base: nextBase});
      if (request !== generation || client.activeSession()?.id !== sessionId) return;
      remoteReport = next;
      setReport(next);
      setError(undefined);
    } catch (cause) {
      if (request !== generation || client.activeSession()?.id !== sessionId) return;
      const message =
        cause instanceof Error ? cause.message : tr('Workspace diff refresh failed', 'Không làm mới được thay đổi');
      setError(message);
      setReport({...read(), state: 'error', message, files: [], totalAdditions: 0, totalDeletions: 0});
    } finally {
      if (request === generation) pending = false;
    }
  };
  const reconcile = () => {
    const current = client.activeSession()?.id;
    const enabled = client.toolsEnabled();
    const consentChanged = toolsEnabled !== enabled;
    const changed = session !== current || consentChanged;
    if (session !== current) base = initialBase;
    session = current;
    toolsEnabled = enabled;
    // Thay đổi trạng thái cấp quyền làm mất hiệu lực cả lần làm mới đã nhận báo cáo từ chối từ SDK.
    if (changed) {
      remoteReport = undefined;
      generation++;
      pending = false;
    }
    if (!pending) setReport(read());
    if (changed) {
      setError(undefined);
      // Khung đang ẩn không được tranh chấp với lượt làm mới /review đang chạy khi đổi session.
      // Thay đổi quyền đồng ý vẫn làm mới để thay thế kết quả từ chối đã cache.
      if (enabled && ((typeof open === 'function' ? open() : open) || consentChanged)) void refresh();
    }
  };
  useEvents({reactive: reconcile});
  onMount(reconcile);
  onCleanup(() => {
    generation++;
  });
  createEffect(() => {
    if (typeof open === 'function' ? open() : open) untrack(() => void refresh());
  });
  return {report, error, refresh};
}
