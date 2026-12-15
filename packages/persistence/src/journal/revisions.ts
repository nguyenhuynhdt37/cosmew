import {createHash} from 'node:crypto';
import type {Database} from 'bun:sqlite';
import type {RecoveredConversation, StoredMessage} from '@cosmew/contracts';

export const JOURNAL_OWNER = crypto.randomUUID();

export interface SharedDbRevisions {
  revisions: Map<string, number>;
  listRevision: number;
}

const sharedDbRevisions = new WeakMap<Database, SharedDbRevisions>();

export function getSharedDbRevisions(db: Database): SharedDbRevisions {
  let state = sharedDbRevisions.get(db);
  if (!state) {
    state = {revisions: new Map(), listRevision: 0};
    sharedDbRevisions.set(db, state);
  }
  return state;
}

export function bumpSharedRevision(shared: SharedDbRevisions, id: string): void {
  shared.revisions.set(id, (shared.revisions.get(id) ?? 0) + 1);
}

export function readDbVersion(db: Database, shared: SharedDbRevisions, id: string): string {
  const dataVersion = (db.query('PRAGMA data_version').get() as {data_version: number}).data_version;
  return `${dataVersion}:${shared.revisions.get(id) ?? 0}`;
}

export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as {code?: string}).code !== 'ESRCH';
  }
};

export function legacySignature(legacy: StoredMessage[]): string {
  if (!legacy.length) return '0';
  const hash = createHash('sha256');
  hash.update(String(legacy.length));
  for (const message of legacy) {
    hash.update('\0');
    hash.update(String(message.revision));
    hash.update('\x1f');
    hash.update(message.role);
    hash.update('\x1f');
    hash.update(message.state);
    hash.update('\x1f');
    hash.update(String(message.content.length));
    hash.update('\x1f');
    hash.update(message.content);
    if (message.toolCallId !== undefined) {
      hash.update('\x1ftcid=');
      hash.update(message.toolCallId);
    }
    if (message.toolName !== undefined) {
      hash.update('\x1ftn=');
      hash.update(message.toolName);
    }
    if (message.toolCalls?.length) {
      hash.update('\x1ftcs=');
      hash.update(String(message.toolCalls.length));
      hash.update(':');
      hash.update(JSON.stringify(message.toolCalls));
    }
    if (message.reasoning !== undefined) {
      hash.update('\x1frs=');
      hash.update(String(message.reasoning.length));
      hash.update(':');
      hash.update(message.reasoning);
    }
    if (message.providerReplay !== undefined) {
      hash.update('\x1fpr=');
      hash.update(String(message.providerReplay.parts.length));
      hash.update(':');
      hash.update(JSON.stringify(message.providerReplay));
    }
    if (message.attachments?.length) {
      hash.update('\x1fatt=');
      hash.update(String(message.attachments.length));
      hash.update(':');
      hash.update(JSON.stringify(message.attachments));
    }
    if (message.inheritedContinuation !== undefined) {
      hash.update('\x1fic=');
      hash.update(JSON.stringify(message.inheritedContinuation));
    }
  }
  const last = legacy[legacy.length - 1]!;
  return `${legacy.length}:${last.revision}:${last.state}:${hash.digest('hex').slice(0, 16)}`;
}

export function cloneRecovered(recovered: RecoveredConversation): RecoveredConversation {
  return {
    messages: [...recovered.messages],
    ...(recovered.messageSources ? {messageSources: structuredClone(recovered.messageSources)} : {}),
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
