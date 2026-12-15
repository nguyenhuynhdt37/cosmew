import {CosmewError} from '@cosmew/contracts';
import {isSlashCommandInput, type CosmewClient as SdkClient} from '@cosmew/sdk';
import {useTranslateText} from '../../../contexts/ui-language';
import {callClient} from '../../../platform/client-call';
import type {CosmewClient} from '../../../contexts/client';
import {expandPastes, type PasteState} from '../../paste/main';
import type {SubmitAcceptance} from '../types';

export type {SubmitAcceptance};

export interface ComposerSubmitOptions {
  client: CosmewClient;
  busy: () => boolean;
  setShellBusy: (busy: boolean) => void;
  workspaceAccess: () => boolean;
  isAttaching: () => boolean;
  isMounted: () => boolean;
  getDraft: () => PasteState;
  onSubmit: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onCommand?: (command: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onRemember?: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onShellStart?: (command: string) => string | void;
  onShellError?: (code: string) => void;
  onShellResult?: (result: Awaited<ReturnType<SdkClient['runShellCommand']>>) => void;
  onShellOutput?: NonNullable<Parameters<SdkClient['runShellCommand']>[1]>['onOutput'];
  onSendQueuedNow?: () => void;
  dismissMenu: () => void;
  clearSelectedImage?: () => void;
  report: (message: string) => void;
  setNotice: (message: string) => void;
  rerender: () => void;
  onAccepted: (snapshot: PasteState, content: string) => void;
}

export function useComposerSubmit(options: ComposerSubmitOptions) {
  const tr = useTranslateText();
  const {client} = options;
  let shellAbort: AbortController | null = null;
  let accepting = false;
  let acceptanceSequence = 0;
  let pendingInput: Promise<void> = Promise.resolve();

  const accepted = (snapshot: PasteState, content: string) => {
    if (!options.isMounted()) return;
    acceptanceSequence++;
    options.clearSelectedImage?.();
    options.onAccepted(snapshot, content);
  };

  const submitInternal = async (override?: string) => {
    const snapshot = options.getDraft();
    const expanded = override ?? expandPastes(snapshot);
    const content = expanded.trim();
    // The quick-note prefix must be visible in the draft, and the note must fit on one logical line.
    const rawDraft = override ?? snapshot.value;
    const quickMemory = rawDraft.trimStart().startsWith('#') && !/[\r\n]/.test(expanded);
    const bashCommand =
      content.startsWith('!') &&
      (override !== undefined ||
        (rawDraft.trimStart().startsWith('!') && !snapshot.pastes.some(paste => paste.start === 0)));
    if (options.isAttaching()) {
      options.report(
        tr('Image paste is still being prepared; draft kept.', 'Đang chuẩn bị ảnh đã dán. Bản nháp vẫn được giữ.'),
      );
      return;
    }
    if (!content && !client.imageAttachments().length) return;
    const slashCommand = isSlashCommandInput(content);
    if (client.imageAttachments().length && (options.busy() || bashCommand || slashCommand || quickMemory)) {
      options.report(
        tr(
          'Images need an idle chat message; draft kept.',
          'Hãy chờ lượt hiện tại kết thúc để gửi ảnh trong tin nhắn chat. Bản nháp vẫn được giữ.',
        ),
      );
      return;
    }
    if (slashCommand && !client.isSkillCommand(content)) {
      if (!options.onCommand) {
        options.report(
          tr(
            'Slash command routing is not connected; draft kept.',
            'Chưa thể xử lý lệnh dấu /. Bản nháp vẫn được giữ.',
          ),
        );
        return;
      }
      if (accepting) return;
      accepting = true;
      options.dismissMenu();
      try {
        if ((await options.onCommand(content)) !== false) accepted(snapshot, content);
      } catch {
        options.report(tr('Command failed; draft kept.', 'Lệnh không thành công. Bản nháp vẫn được giữ.'));
      } finally {
        accepting = false;
      }
      return;
    }
    if (options.busy()) {
      if (bashCommand || quickMemory) {
        options.report(
          tr(
            'Shell and memory input cannot steer; draft kept. Wait or press Esc.',
            'Không thể đổi hướng lượt đang chạy bằng lệnh shell hay ghi chú bộ nhớ. Hãy chờ hoặc nhấn Esc. Bản nháp vẫn được giữ.',
          ),
        );
        return;
      }
      try {
        if (accepting) return;
        accepting = true;
        const outcome = await callClient(client, 'submitWhileBusy', content);
        if (outcome.disposition === 'rejected') {
          options.report(
            tr(
              `Input not accepted (${outcome.reason}); draft kept.`,
              `Yêu cầu chưa được nhận (${outcome.reason}). Bản nháp vẫn được giữ.`,
            ),
          );
          return;
        }
        accepted(snapshot, content);
        options.rerender();
        options.report(
          outcome.disposition === 'steered'
            ? tr('Steering accepted.', 'Đã gửi yêu cầu đổi hướng.')
            : tr(`Queued for next turn (${outcome.position}).`, `Đã xếp vào lượt sau (vị trí ${outcome.position}).`),
        );
      } catch {
        options.report(
          tr('Steering was not accepted; draft kept.', 'Yêu cầu đổi hướng chưa được nhận. Bản nháp vẫn được giữ.'),
        );
      } finally {
        accepting = false;
      }
      return;
    }
    if (accepting) return;
    accepting = true;
    try {
      if (bashCommand) {
        const command = content.slice(1).trim();
        if (!command) {
          options.report(tr('Shell mode: type a command after !.', 'Chế độ shell: nhập lệnh sau dấu !.'));
          return;
        }
        if (!options.workspaceAccess() || !client.toolsEnabled()) {
          options.report(
            tr(
              'Shell mode needs folder consent and workspace tools; draft kept.',
              'Chế độ shell cần quyền truy cập thư mục và công cụ dự án. Bản nháp vẫn được giữ.',
            ),
          );
          return;
        }
        const abort = new AbortController();
        shellAbort = abort;
        options.setShellBusy(true);
        const callId = options.onShellStart?.(command);
        const result = await client.runShellCommand(command, {
          signal: abort.signal,
          onOutput: options.onShellOutput,
          callId: callId || undefined,
        });
        // A denied/failed command remains visible and is never reported as successful.
        if (options.isMounted()) options.onShellResult?.(result);
        if (result.status === 'ok') accepted(snapshot, content);
        options.setNotice(
          result.status === 'ok' && options.onShellResult
            ? ''
            : `Shell ${result.status}${result.code ? ` [${result.code}]` : ''}${result.sessionId ? tr(` · running session ${result.sessionId}`, ` · phiên đang chạy ${result.sessionId}`) : ''}.`,
        );
      } else if (quickMemory) {
        const memory = content.slice(1).trim();
        if (!memory) {
          options.report(tr('Memory mode: type a note after #.', 'Chế độ bộ nhớ: nhập ghi chú sau dấu #.'));
          return;
        }
        if (!options.onRemember) {
          options.report(
            tr(
              'Quick memory: Not implemented by the public SDK (write API missing); draft kept.',
              'SDK công khai chưa hỗ trợ ghi chú nhanh vào bộ nhớ. Bản nháp vẫn được giữ.',
            ),
          );
          return;
        }
        if ((await options.onRemember(memory)) !== false) accepted(snapshot, content);
      } else if ((await options.onSubmit(content)) !== false) accepted(snapshot, content);
    } catch (error) {
      const code = error instanceof CosmewError ? error.code : 'ERROR';
      if (bashCommand) options.onShellError?.(code);
      options.report(
        tr(`Input failed [${code}]; draft kept.`, `Không xử lý được nội dung nhập [${code}]. Bản nháp vẫn được giữ.`),
      );
    } finally {
      accepting = false;
      shellAbort = null;
      if (options.isMounted()) options.setShellBusy(false);
    }
  };

  const submit = (override?: string) => {
    const task = submitInternal(override);
    pendingInput = task;
    return task;
  };

  const shutdown = async () => {
    shellAbort?.abort();
    await pendingInput;
  };

  /** Ctrl+Enter / Ctrl+X Ctrl+S: send what is queued plus the draft now (the turn is interrupted by the host). */
  const sendNow = () => {
    const current = options.getDraft();
    const hasDraft = !!current.value.trim() || client.imageAttachments().length > 0;
    if (!options.busy() && hasDraft) {
      void submit();
      return;
    }
    if (!options.onSendQueuedNow) {
      options.report(
        tr(
          'Not implemented: sending queued messages now needs a host bridge.',
          'Máy chủ chưa hỗ trợ gửi ngay các tin nhắn đang chờ.',
        ),
      );
      return;
    }
    if (hasDraft) {
      const before = acceptanceSequence;
      void submit().then(() => {
        if (acceptanceSequence > before) options.onSendQueuedNow?.();
      });
    } else options.onSendQueuedNow();
  };

  return {
    abortShell: () => {
      if (!shellAbort) return false;
      shellAbort.abort();
      return true;
    },
    submit,
    shutdown,
    sendNow,
  };
}
