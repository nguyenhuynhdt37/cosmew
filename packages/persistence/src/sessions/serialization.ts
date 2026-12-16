import {
  FutrynError,
  inheritedContinuationSchema,
  messageSchema,
  type Message,
  type RecoveredConversation,
  type SessionRecord,
  type StoredMessage,
  type SubagentSessionRecord,
} from '@cosmew/contracts';
import type {StoredRow} from './types';

export function slugifyPlanTitle(title: string | undefined): string | undefined {
  if (!title) return undefined;
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug.length >= 2 ? slug : undefined;
}

export function cloneRecoveredConversation(recovered: RecoveredConversation): RecoveredConversation {
  return {
    messages: [...recovered.messages],
    ...(recovered.messageSources
      ? {
          messageSources: recovered.messageSources.map(source =>
            'seq' in source
              ? {index: source.index, seq: source.seq}
              : {index: source.index, inherited: structuredClone(source.inherited)},
          ),
        }
      : {}),
    turns: recovered.turns.map(turn => ({...turn, events: [...turn.events]})),
    ...(recovered.pendingInput ? {pendingInput: [...recovered.pendingInput]} : {}),
    ...(recovered.task ? {task: structuredClone(recovered.task)} : {}),
    ...(recovered.compaction
      ? {
          compaction: {
            ...recovered.compaction,
            retainedUserRequests: [...recovered.compaction.retainedUserRequests],
            ...(recovered.compaction.ledger ? {ledger: {...recovered.compaction.ledger}} : {}),
          },
        }
      : {}),
  };
}

export function cloneSessionRecord(record: SessionRecord): SessionRecord {
  return {
    ...record,
    selection: {...record.selection},
    messages: [...record.messages],
    ...(record.turns ? {turns: [...record.turns]} : {}),
    ...(record.additionalUsage ? {additionalUsage: {...record.additionalUsage}} : {}),
    ...(record.recovery ? {recovery: cloneRecoveredConversation(record.recovery)} : {}),
  };
}

export function cloneSubagentSessionRecord(record: SubagentSessionRecord): SubagentSessionRecord {
  return {
    ...record,
    ...(record.selection ? {selection: {...record.selection}} : {}),
  };
}

export function setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/** Các trường của tool nằm trong cột JSON `parts`; tin nhắn văn bản thuần lưu NULL. */
export function encodeParts(message: Message): string | null {
  const parts = {
    toolCalls: message.toolCalls,
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    reasoning: message.reasoning,
    providerReplay: message.providerReplay,
  };
  return message.toolCalls || message.toolCallId || message.reasoning || message.providerReplay
    ? JSON.stringify(parts)
    : null;
}

export function decodeRow(row: StoredRow): StoredMessage {
  if (
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    !['pending', 'committed', 'interrupted'].includes(row.state)
  )
    throw new FutrynError('STORAGE');
  const {inheritedContinuation: inherited, ...parts} = row.parts ? JSON.parse(row.parts) : {};
  const inheritedContinuation = inherited === undefined ? undefined : inheritedContinuationSchema.parse(inherited);
  if (
    Object.keys(parts).some(
      key => !['toolCalls', 'toolCallId', 'toolName', 'reasoning', 'providerReplay'].includes(key),
    )
  )
    throw new FutrynError('STORAGE');
  const message = messageSchema.parse({role: row.role, content: row.content, ...parts});
  return {
    ...message,
    revision: row.revision,
    state: row.state,
    ...(inheritedContinuation ? {inheritedContinuation} : {}),
  };
}

export function toMessage(stored: StoredMessage): Message {
  const {revision: _revision, state: _state, inheritedContinuation: _source, ...message} = stored;
  return message;
}
