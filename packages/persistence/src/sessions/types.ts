import type {Database} from 'bun:sqlite';
import type {
  Message,
  RecoveredConversation,
  SessionRecord,
  StoredMessage,
  SubagentSessionRecord,
} from '@cosmew/contracts';
import type {ExecutionJournal} from '../journal/main';
import type {SharedDbRevisions} from '../journal/revisions';

/** Media kept per conversation (ADR 0041); older results lose their media first. */
export const MAX_SESSION_ATTACHMENT_BYTES = 64 * 1024 * 1024;
/** Nested AGENTS.md directories remembered per session (matches the workspace loader bound). */
export const MAX_SESSION_INSTRUCTION_DIRECTORIES = 64;
export const MAX_SESSION_CACHE_ENTRIES = 64;

export type StoredRow = {
  revision: number;
  role: Message['role'];
  content: string;
  state: StoredMessage['state'];
  parts: string | null;
};

export interface RecoverCacheEntry {
  dbVersion: string;
  hasLiveForeignOwner: boolean;
  value: RecoveredConversation;
}

export interface SessionCacheEntry {
  dbVersion: string;
  hasLiveForeignOwner: boolean;
  value: SessionRecord;
}

export interface SubagentSessionCacheEntry {
  dbVersion: string;
  value: SubagentSessionRecord | undefined;
}

export interface SubagentListCacheEntry {
  dbVersion: string;
  hasRunning: boolean;
  value: SubagentSessionRecord[];
}

export interface SessionStoreContext {
  readonly db: Database;
  readonly redact: (value: string) => string;
  readonly historyWorkspace?: string;
  readonly journal: ExecutionJournal;
  readonly shared: SharedDbRevisions;
  cachedMediaSession?: string;
  readonly recoverCache: Map<string, RecoverCacheEntry>;
  readonly sessionCache: Map<string, SessionCacheEntry>;
  readonly subagentSessionCache: Map<string, SubagentSessionCacheEntry>;
  readonly subagentListCache: Map<string, SubagentListCacheEntry>;
}

export function dbVersion(ctx: SessionStoreContext, id: string): string {
  const dataVersion = (ctx.db.query('PRAGMA data_version').get() as {data_version: number}).data_version;
  return `${dataVersion}:${ctx.shared.revisions.get(id) ?? 0}`;
}

export function subagentListVersion(ctx: SessionStoreContext): string {
  const dataVersion = (ctx.db.query('PRAGMA data_version').get() as {data_version: number}).data_version;
  return `${dataVersion}:${ctx.shared.listRevision}`;
}

export function invalidateSession(ctx: SessionStoreContext, id: string): void {
  ctx.shared.revisions.set(id, (ctx.shared.revisions.get(id) ?? 0) + 1);
  ctx.recoverCache.delete(id);
  ctx.sessionCache.delete(id);
  ctx.subagentSessionCache.delete(id);
  ctx.subagentListCache.delete(id);
}

export function retainMediaFor(ctx: SessionStoreContext, id: string): void {
  // A media-heavy conversation can use the full durable media allowance. Keep one such
  // conversation in the read caches and let older records reload their original bytes from SQLite.
  const previous = ctx.cachedMediaSession;
  if (previous !== undefined && previous !== id) {
    ctx.sessionCache.delete(previous);
    ctx.recoverCache.delete(previous);
  }
  ctx.cachedMediaSession = id;
}

export function cleanValue(ctx: SessionStoreContext, value: unknown): unknown {
  if (typeof value === 'string') return ctx.redact(value);
  if (Array.isArray(value)) return value.map(v => cleanValue(ctx, v));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, cleanValue(ctx, v)]));
  return value;
}
