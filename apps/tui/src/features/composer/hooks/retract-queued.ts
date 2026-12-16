import {isSyntheticSystemNotification} from '@cosmew/contracts';
import type {CosmewClient} from '../../../contexts/client';
import {callClient} from '../../../platform/client-call';
import {safeText} from '../../../ui/primitives/text-line';
import {createPasteState, insertPaste, replaceRange, type PasteState} from '../../paste/main';

export interface RetractQueuedDeps {
  client: CosmewClient;
  current: PasteState;
  waiting: readonly string[];
  isMounted: () => boolean;
  getDraft: () => PasteState;
  changeDraft: (next: PasteState, showMenu?: boolean) => void;
  report: (message: string) => void;
  rerender: () => void;
  tr: (en: string, vi: string) => string;
}

/**
 * Rút các bản ghi chưa xử lý trong hàng chờ đưa trở lại ô nhập liệu composer (mũi tên ↑).
 * Lệnh shell đơn lẻ chỉ được rút lại khi ô nhập hiện đang trống, giữ nguyên tiền tố `!`.
 */
export async function retractQueuedIntoDraft(deps: RetractQueuedDeps): Promise<void> {
  try {
    const entries = await callClient(deps.client, 'retractQueuedEntries', {
      includeShell: !deps.current.value,
      shellOnlyWhenAlone: true,
    });
    if (!deps.isMounted()) return;
    const reclaimedEntries = entries.map(e => e.content).filter(content => !isSyntheticSystemNotification(content));
    if (reclaimedEntries.length) {
      const latest = deps.getDraft();
      let nextState = createPasteState();
      for (const [index, entryContent] of reclaimedEntries.entries()) {
        if (index > 0) nextState = replaceRange(nextState, nextState.cursor, nextState.cursor, '\n');
        const normalized = safeText(entryContent.replace(/\r\n?/g, '\n'));
        if (!normalized.startsWith('!') && (normalized.length >= 1000 || normalized.split('\n').length >= 5)) {
          nextState = insertPaste(nextState, entryContent);
        } else {
          nextState = replaceRange(nextState, nextState.cursor, nextState.cursor, normalized);
        }
      }
      if (latest.value) {
        const prefix = nextState.value ? `${nextState.value}\n` : '';
        const shift = prefix.length;
        nextState = {
          value: `${prefix}${latest.value}`,
          cursor: shift + latest.value.length,
          pastes: [
            ...nextState.pastes,
            ...latest.pastes.map(paste => ({...paste, start: paste.start + shift, end: paste.end + shift})),
          ],
          nextPasteId: Math.max(nextState.nextPasteId, latest.nextPasteId),
        };
      }
      deps.changeDraft(nextState, false);
    } else {
      if (deps.waiting.some(text => text.startsWith('!'))) {
        deps.report(
          deps.tr(
            'Queued shell commands stay queued while other input is present.',
            'Lệnh shell vẫn nằm trong hàng chờ khi ô nhập có nội dung khác.',
          ),
        );
      }
      deps.rerender();
    }
  } catch {
    deps.report(
      deps.tr(
        'Queued input could not be retracted; draft kept.',
        'Không rút lại được nội dung đang chờ. Bản nháp vẫn được giữ.',
      ),
    );
  }
}
