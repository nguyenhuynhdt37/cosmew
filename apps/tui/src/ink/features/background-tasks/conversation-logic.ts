import type {FutrynClient} from '@cosmew/sdk';
import type {SubagentSummaryView, ToolCall, ToolResult} from '@cosmew/contracts';
import {messagesToTranscript, type TranscriptItem as Item} from '../transcript/logic';

export interface AgentPresentation {
  detailed: boolean;
  expanded: Set<string>;
  focused?: string;
  top: number;
  following: boolean;
}

export interface AgentComposeState {
  draft: string;
  composing: boolean;
  delivery: string;
  pending: AbortController | null;
}

/** Prefer actual stored/recovered child messages; reading never resumes or selects that session. */
export function childConversation(
  client: Pick<FutrynClient, 'getSession'>,
  child: SubagentSummaryView,
): {items: Item[]; snapshot: boolean} {
  const record = client.getSession(child.id);
  const messages = record?.recovery?.messages ?? record?.messages ?? [];
  const items = messagesToTranscript(messages, `child-${child.id}`);
  const calls = new Map(items.flatMap(item => item.toolCalls?.map(call => [call.id, item] as const) ?? []));
  for (const [index, step] of child.steps.entries()) {
    if (step.kind === 'text') {
      if (step.text && !items.some(item => item.content.includes(step.text!)))
        items.push({id: `step-${index}`, role: 'assistant', content: step.text});
      continue;
    }
    const id = step.callId ?? `step-${index}`;
    const existing = calls.get(id);
    if (existing) {
      if (step.status && step.status !== 'running' && !existing.toolResults?.some(result => result.callId === id))
        (existing.toolResults ??= []).push({
          callId: id,
          name: step.toolName ?? 'Tool',
          status: step.status,
          content: step.output ?? '',
        });
      continue;
    }
    // The fallback exposes only the recorded target, never claims to reconstruct full tool arguments.
    const name = step.toolName ?? 'Tool';
    const key = name === 'exec_command' ? 'cmd' : name === 'web_fetch' ? 'url' : 'description';
    const call: ToolCall = {id, name, input: {[key]: step.target ?? ''}};
    const result: ToolResult | undefined =
      step.status && step.status !== 'running'
        ? {callId: id, name, status: step.status, content: step.output ?? ''}
        : undefined;
    items.push({
      id: `activity-${id}`,
      role: 'assistant',
      content: '',
      toolCalls: [call],
      ...(result ? {toolResults: [result]} : {}),
      streaming: child.status === 'running' && !result,
    });
  }
  if (child.summary && !items.some(item => item.content.includes(child.summary)))
    items.push({id: 'child-summary', role: 'assistant', content: child.summary});
  for (const item of items) {
    if (item.toolCalls?.some(call => !item.toolResults?.some(result => result.callId === call.id)))
      item.streaming = child.status === 'running';
  }
  return {items, snapshot: !messages.length};
}
