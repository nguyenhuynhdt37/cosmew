import {ChatInput} from '../shared/input';
import {formatExecPermissionPrompt} from './format';
import type {ExecClient, ExecEmit} from './types';

export interface ExecApprovalBridgeParams {
  client: ExecClient;
  interactive: boolean;
  runSignal: AbortSignal;
  emit: ExecEmit;
  redact: (text: string) => string;
}

export interface ExecApprovalBridge {
  dispose: () => Promise<void>;
}

/** Nối các sự kiện tương tác SDK vào luồng headless và tuần tự hóa các hộp thoại xin quyền TTY tùy chọn. */
export function attachExecApprovalBridge(params: ExecApprovalBridgeParams): ExecApprovalBridge {
  const {client, interactive, runSignal, emit, redact} = params;
  let input: ChatInput | undefined;
  let approvals = Promise.resolve();

  const unsubscribe = client.onInteractionEvent(event => {
    emit(event);
    if (event.type !== 'permission.requested') return;
    const request = event.request;
    approvals = approvals.then(async () => {
      let decision: 'once' | 'deny' = 'deny';
      if (interactive && !runSignal.aborted) {
        input ??= new ChatInput(runSignal);
        try {
          const answer = await input.ask(formatExecPermissionPrompt(request, redact));
          if (/^y(?:es)?$/i.test(answer) && !runSignal.aborted) decision = 'once';
        } catch {
          // EOF hoặc thao tác hủy sẽ từ chối yêu cầu.
        }
      }
      try {
        client.resolvePermission(request.approvalId, request.scopeHash, decision);
      } catch {
        // Hủy hoặc hết hạn có thể đã xử lý xong yêu cầu trước đó.
      }
    });
  });

  return {
    dispose: async () => {
      unsubscribe();
      input?.close();
      await approvals;
    },
  };
}
