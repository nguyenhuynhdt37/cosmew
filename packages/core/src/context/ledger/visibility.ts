import {
  parseSyntheticSystemNotification,
  type ContextIntegrityCounts,
  type ContinuationCursor,
  type Message,
  type ToolCall,
} from '@cosmew/contracts';
import {estimateContextTokens} from '../builder';
import {checkItem, checkItems, matchRequirementsInMessages, requirementItem} from './render';
import {
  SUPERSEDED_HEADER,
  commandKey,
  commandText,
  evidenceDetailBudget,
  openCheck,
  type Check,
  type Ledger,
  type LedgerItem,
} from './types';

export function continuationCursor(ledger: Ledger, window: number): ContinuationCursor {
  const requirementTokens = estimateContextTokens(
    ledger.requirements.filter(entry => entry.status === 'active').map(entry => entry.text),
  );
  return {
    version: 1,
    eventSeq: ledger.cursor,
    detailTokens: Math.min(evidenceDetailBudget(window), Math.max(0, window - requirementTokens)),
  };
}

export function hideSuperseded(messages: Message[], ledger: Ledger, folded: readonly Message[]): Message[] {
  const superseded = new Set(ledger.requirements.filter(entry => entry.status === 'superseded').map(entry => entry.id));
  if (!superseded.size) return messages;
  const matched = matchRequirementsInMessages([...folded, ...messages], ledger).slice(folded.length);
  return messages.map((message, index) => {
    const entry = matched[index];
    if (!entry || !superseded.has(entry.id)) return message;
    return {role: 'user' as const, content: `${SUPERSEDED_HEADER}\nReplaced requirement ${entry.id}.`};
  });
}

interface IndexedToolResult {
  message: Message;
  toolCalls: readonly ToolCall[] | undefined;
  count: number;
}

/**
 * Verify a check receipt in O(1) using single-pass pre-indexed tool results.
 * Preserves exact legacy semantics: toolCallId appears once (`count === 1`) and
 * the nearest matching `toolCalls` array appears strictly before the result (`callMsgIndex < resultMsgIndex`).
 */
function visibleCheckIndexed(check: Check, toolResults: ReadonlyMap<string, IndexedToolResult>): boolean {
  if (check.stale || check.resolved) return false;
  const indexed = toolResults.get(check.callId);
  if (!indexed || indexed.count !== 1 || !indexed.toolCalls) return false;
  let callMatched = false;
  for (const call of indexed.toolCalls) {
    if (call.id !== check.callId) continue;
    if (commandKey(call) && commandText(call) === check.command) {
      callMatched = true;
      break;
    }
    if (
      call.name === 'write_stdin' &&
      check.sessionId !== undefined &&
      (call.input as {session_id?: unknown})?.session_id === check.sessionId
    ) {
      callMatched = true;
      break;
    }
  }
  if (!callMatched) return false;
  const result = indexed.message;
  if (
    typeof check.exitCode === 'number'
      ? !result.content.startsWith(`Exit code: ${check.exitCode}\n`)
      : check.status !== 'running' || !result.content.startsWith('Running session: ')
  ) {
    return false;
  }
  for (const line of check.excerpt) {
    if (!result.content.includes(line)) return false;
  }
  return true;
}

/** Final integrity pass; receipts are checked against host frames or their own user/tool message. */
export function missingLedgerItems(
  history: readonly Message[],
  ledger: Ledger,
  frames: readonly {message: Message; items: LedgerItem[]}[],
  window: number,
  detailBudget = evidenceDetailBudget(window),
): {items: LedgerItem[]; counts: ContextIntegrityCounts} {
  const openChecks: Check[] = [];
  const neededCallIds = new Set<string>();
  for (const check of ledger.checks) {
    if (openCheck(check)) {
      openChecks.push(check);
      if (!check.stale && !check.resolved) neededCallIds.add(check.callId);
    }
  }

  const userMessages = new Set<string>();
  const userCounts = new Map<string, number>();
  const callsBefore = neededCallIds.size ? new Map<string, readonly ToolCall[]>() : undefined;
  const toolResults = new Map<string, IndexedToolResult>();

  // Single O(history.length) pass without slice allocations.
  for (let i = 0; i < history.length; i++) {
    const message = history[i]!;
    if (message.role === 'user') {
      userMessages.add(message.content);
      if (!parseSyntheticSystemNotification(message.content)) {
        userCounts.set(message.content, (userCounts.get(message.content) ?? 0) + 1);
      }
    }
    if (callsBefore) {
      // Read callsBefore strictly prior to indexing this message's own toolCalls (mirrors slice(0, index)).
      const callId = message.toolCallId;
      if (callId !== undefined && neededCallIds.has(callId)) {
        const existing = toolResults.get(callId);
        if (existing) {
          existing.count++;
        } else {
          toolResults.set(callId, {message, toolCalls: callsBefore.get(callId), count: 1});
        }
      }
      const toolCalls = message.toolCalls;
      if (toolCalls?.length) {
        for (let k = 0; k < toolCalls.length; k++) {
          const call = toolCalls[k]!;
          if (neededCallIds.has(call.id)) callsBefore.set(call.id, toolCalls);
        }
      }
    }
  }

  const covered = new Set<string>();
  const historicalChecks = new Set<string>();
  for (const frame of frames) {
    if (!userMessages.has(frame.message.content)) continue;
    for (const item of frame.items) {
      covered.add(item.id);
      if (item.check && !item.check.resolved) historicalChecks.add(item.check.id);
    }
  }

  const checks = checkItems(openChecks, detailBudget);
  if (historicalChecks.size) {
    for (const check of ledger.checks) {
      if (check.resolved && historicalChecks.has(check.id)) checks.push(checkItem(check, false));
    }
  }

  const requirements: LedgerItem[] = [];
  for (const entry of ledger.requirements) {
    if (entry.status === 'active') requirements.push(requirementItem(entry));
  }

  const required = requirements.length + checks.length;
  const items: LedgerItem[] = [];
  for (const item of requirements) {
    if (covered.has(item.id)) continue;
    const text = item.requirement!.text;
    const count = userCounts.get(text) ?? 0;
    if (count) userCounts.set(text, count - 1);
    if (count === 0) items.push(item);
  }
  for (const item of checks) {
    if (covered.has(item.id)) continue;
    if (!visibleCheckIndexed(item.check!, toolResults)) items.push(item);
  }
  return {items, counts: {required, present: required - items.length, restored: 0, missing: items.length}};
}
