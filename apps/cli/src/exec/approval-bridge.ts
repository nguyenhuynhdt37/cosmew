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

/** Bridges SDK interaction events into the headless stream and serializes optional TTY permission prompts. */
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
          // EOF/cancellation refuses the operation.
        }
      }
      try {
        client.resolvePermission(request.approvalId, request.scopeHash, decision);
      } catch {
        // Abort/expiry may already have settled it.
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
