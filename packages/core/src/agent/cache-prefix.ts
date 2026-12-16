import type {ModelRequest} from '@cosmew/contracts';
import type {PruneTrigger} from '../context/cache-pruning';

export type CacheInvalidationReason =
  | 'initial'
  | 'stable_append'
  | 'tools_changed'
  | 'system_changed'
  | 'project_prefix_changed'
  | 'compacted'
  | 'pruned_history'
  | 'runtime_notice_drift'
  | 'history_mutated';

export interface CacheProjection {
  runtimeNotices?: ReadonlySet<number>;
  prunedHistory?: ReadonlySet<number>;
  pruning?: {trigger: PruneTrigger; savedTokens: number};
  replayTokens?: number;
}

export interface PlainMessageSnapshot {
  role: string;
  content: string;
  toolCallId: string | undefined;
  toolName: string | undefined;
  reasoning: string | undefined;
  json: string;
}

export interface PrefixSnapshot extends CacheProjection {
  toolsSerialized: string;
  instructions: string;
  projectPrefix: string;
  messagesSerialized: string;
  messageEnds: number[];
  plainCache?: (PlainMessageSnapshot | undefined)[];
  compactionRevision: number;
}

function isSortedKeys(keys: string[]): boolean {
  for (let i = 1; i < keys.length; i++) {
    if (keys[i - 1]! > keys[i]!) return false;
  }
  return true;
}

function canonicalReplacer(_key: string, item: unknown): unknown {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
  const obj = item as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length <= 1 || isSortedKeys(keys)) return item;
  keys.sort();
  const sorted: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    sorted[k] = obj[k];
  }
  return sorted;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, canonicalReplacer);
}

function isPlainStringMessage(message: unknown): message is {
  role: string;
  content: string;
  toolCallId?: string;
  toolName?: string;
  reasoning?: string;
} {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  if ('toJSON' in (message as Record<string, unknown>)) return false;
  const record = message as Record<string, unknown>;
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    const val = record[key];
    if (val === undefined) continue;
    if (typeof val !== 'string') return false;
    if (key !== 'role' && key !== 'content' && key !== 'toolCallId' && key !== 'toolName' && key !== 'reasoning') {
      return false;
    }
  }
  return typeof record.role === 'string' && typeof record.content === 'string';
}

function commonChars(left: string, right: string, limit = Math.min(left.length, right.length)): number {
  let index = 0;
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index++;
  return index;
}

const prefixHeader = (prefix: PrefixSnapshot) =>
  prefix.toolsSerialized + '\n' + JSON.stringify(prefix.instructions) + '\n';

// Dấu ngoặc đóng mảng chỉ là cú pháp nên không làm mất hiệu lực tiền tố tin nhắn đầy đủ khi nối thêm.
const messageChars = (prefix: PrefixSnapshot) => prefix.messagesSerialized.length - 1;

export function prefixTotalChars(prefix: PrefixSnapshot): number {
  return prefixHeader(prefix).length + messageChars(prefix);
}

export function buildPrefixSnapshot(
  request: Pick<ModelRequest, 'tools' | 'instructions' | 'messages'>,
  projectCount: number,
  compactionRevision: number,
  projection: CacheProjection,
  previous?: PrefixSnapshot,
): PrefixSnapshot {
  const prevPlain = previous?.plainCache;
  const messages = new Array<string>(request.messages.length);
  const plainCache = new Array<PlainMessageSnapshot | undefined>(request.messages.length);
  let end = 0;
  const messageEnds = new Array<number>(request.messages.length);
  for (let i = 0; i < request.messages.length; i++) {
    const m = request.messages[i]!;
    let serialized: string;
    if (isPlainStringMessage(m)) {
      const cached = prevPlain?.[i];
      if (
        cached &&
        cached.role === m.role &&
        cached.content === m.content &&
        cached.toolCallId === m.toolCallId &&
        cached.toolName === m.toolName &&
        cached.reasoning === m.reasoning
      ) {
        serialized = cached.json;
        plainCache[i] = cached;
      } else {
        serialized = canonicalJson(m);
        plainCache[i] = {
          role: m.role,
          content: m.content,
          toolCallId: m.toolCallId,
          toolName: m.toolName,
          reasoning: m.reasoning,
          json: serialized,
        };
      }
    } else {
      serialized = canonicalJson(m);
    }
    messages[i] = serialized;
    messageEnds[i] = end += serialized.length + 1;
  }

  const clampedProjectCount = Math.min(projectCount, messages.length);
  let projectPrefix = '[';
  for (let i = 0; i < clampedProjectCount; i++) {
    if (i > 0) projectPrefix += ',';
    projectPrefix += messages[i]!;
  }
  projectPrefix += ']';

  return {
    toolsSerialized: canonicalJson(request.tools),
    instructions: request.instructions ?? '',
    projectPrefix,
    messagesSerialized: '[' + messages.join(',') + ']',
    messageEnds,
    plainCache,
    compactionRevision,
    ...projection,
  };
}

export function diffPrefixSnapshots(previous: PrefixSnapshot, current: PrefixSnapshot) {
  const before = prefixHeader(previous);
  const after = prefixHeader(current);
  const sharedHeader = commonChars(before, after);
  const sharedMessages =
    before === after
      ? commonChars(
          previous.messagesSerialized,
          current.messagesSerialized,
          Math.min(messageChars(previous), messageChars(current)),
        )
      : 0;
  const lcpChars = sharedHeader + sharedMessages;
  const totalChars = before.length + messageChars(previous);
  const changedMessage = previous.messageEnds.findIndex(end => end > sharedMessages);
  let invalidationReason: CacheInvalidationReason;
  if (previous.toolsSerialized !== current.toolsSerialized) invalidationReason = 'tools_changed';
  else if (previous.instructions !== current.instructions) invalidationReason = 'system_changed';
  else if (previous.projectPrefix !== current.projectPrefix) invalidationReason = 'project_prefix_changed';
  else if (lcpChars === totalChars) invalidationReason = 'stable_append';
  else if (previous.compactionRevision !== current.compactionRevision) invalidationReason = 'compacted';
  else if (previous.prunedHistory?.has(changedMessage) || current.prunedHistory?.has(changedMessage))
    invalidationReason = 'pruned_history';
  else if (previous.runtimeNotices?.has(changedMessage) || current.runtimeNotices?.has(changedMessage))
    invalidationReason = 'runtime_notice_drift';
  else invalidationReason = 'history_mutated';
  return {
    lcpChars,
    totalChars,
    lcpRatio: lcpChars / totalChars,
    prefixChanged: invalidationReason !== 'stable_append',
    invalidationReason,
  };
}
