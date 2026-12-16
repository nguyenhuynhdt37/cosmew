import {McpManagementError, type McpManagementAction, type McpManagerSnapshot} from '@cosmew/sdk';
import {safeText} from '../../../ui/primitives/text-layout';
import type {McpTranslate} from '../copy';
import {formatReviewAbortedOutcome, formatReviewSavedStatus, type ReviewOutcome} from './review-helpers';

export interface CandidateBatchSaveClient {
  manageMcp: (action: McpManagementAction, signal?: AbortSignal) => Promise<{snapshot: McpManagerSnapshot}>;
  mcpManager: () => Promise<McpManagerSnapshot>;
}

export interface CandidateBatchSaveResult {
  abortedByOwner: boolean;
  outcomes: ReviewOutcome[];
  latestSnapshot: McpManagerSnapshot | undefined;
}

export async function executeCandidateBatchSave(opts: {
  actions: readonly Extract<McpManagementAction, {type: 'add'}>[];
  client: CandidateBatchSaveClient;
  initialSnapshot: McpManagerSnapshot | undefined;
  connectImmediately: boolean;
  tr: McpTranslate;
  signal: AbortSignal;
  owner: AbortSignal;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
}): Promise<CandidateBatchSaveResult> {
  const {actions, client, connectImmediately, tr, signal, owner, onSnapshot} = opts;
  const outcomes: ReviewOutcome[] = [];
  let latestSnapshot = opts.initialSnapshot;

  for (const action of actions) {
    if (owner.aborted) return {abortedByOwner: true, outcomes, latestSnapshot};
    if (signal.aborted) {
      outcomes.push({name: action.name, error: tr('Skipped after cancellation.', 'Đã bỏ qua sau khi hủy.')});
      continue;
    }
    try {
      const result = await client.manageMcp(action, signal);
      if (owner.aborted) return {abortedByOwner: true, outcomes, latestSnapshot};
      latestSnapshot = result.snapshot;
      onSnapshot(latestSnapshot);
      const added = latestSnapshot.servers.find(server => server.name === action.name);
      outcomes.push({name: action.name, statusText: formatReviewSavedStatus(added, connectImmediately, tr)});
    } catch (error) {
      if (owner.aborted) return {abortedByOwner: true, outcomes, latestSnapshot};
      if (signal.aborted) {
        const current = await client.mcpManager().catch(() => undefined);
        if (owner.aborted) return {abortedByOwner: true, outcomes, latestSnapshot};
        if (current) {
          latestSnapshot = current;
          onSnapshot(current);
        }
        outcomes.push(
          formatReviewAbortedOutcome(
            action.name,
            Boolean(current?.servers.some(server => server.name === action.name)),
            tr,
          ),
        );
      } else {
        const fallback = tr('Could not add this MCP.', 'Không thêm được máy chủ MCP này.');
        outcomes.push({
          name: action.name,
          error: error instanceof McpManagementError ? safeText(error.message) : fallback,
        });
      }
    }
  }

  return {abortedByOwner: owner.aborted, outcomes, latestSnapshot};
}
