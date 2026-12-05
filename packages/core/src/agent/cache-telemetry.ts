import type {ModelRequest, SampledPromptEvent, Selection, SAMPLED_PROMPT, Usage} from '@cosmew/contracts';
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

type SampleMetadata = NonNullable<SampledPromptEvent[typeof SAMPLED_PROMPT]>;
type CacheReasonCounts = Readonly<
  Partial<Record<CacheInvalidationReason | 'cache_expired' | 'cache_key_changed', number>>
>;

export interface CacheRequestPrefix {
  readonly requestIndex: number;
  readonly round: number;
  readonly lcpChars: number;
  /** Size of the previous comparable prefix, or the current size for the initial request. */
  readonly totalChars: number;
  readonly lcpRatio: number;
  readonly prefixChanged: boolean;
  readonly invalidationReason: CacheInvalidationReason;
}

export interface CacheRequestTelemetry extends CacheRequestPrefix {
  readonly inputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly uncachedInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly estimatedCostUSD: number | null;
  readonly pruning?: {trigger: PruneTrigger; savedTokens: number};
  readonly verificationSchemas?: {appended: number; retained: number};
  readonly providerCache?: {ttlMs?: number; keyRouting?: true; expired?: true; keyChanged?: true};
  readonly replayTokens?: number;
  /** Counts over the current bounded window, attached to its latest enhanced entry. */
  readonly invalidationReasonCounts?: CacheReasonCounts;
}

export interface CacheProjection {
  runtimeNotices?: ReadonlySet<number>;
  prunedHistory?: ReadonlySet<number>;
  pruning?: CacheRequestTelemetry['pruning'];
  verificationSchemas?: CacheRequestTelemetry['verificationSchemas'];
  replayTokens?: number;
}

interface PlainMessageSnapshot {
  role: string;
  content: string;
  toolCallId: string | undefined;
  toolName: string | undefined;
  reasoning: string | undefined;
  json: string;
}

interface PrefixSnapshot extends CacheProjection {
  toolsSerialized: string;
  instructions: string;
  projectPrefix: string;
  messagesSerialized: string;
  messageEnds: number[];
  plainCache?: (PlainMessageSnapshot | undefined)[];
  compactionRevision: number;
}

const MAX_ENTRIES = 256;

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

function canonicalJson(value: unknown): string {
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

const header = (prefix: PrefixSnapshot) => prefix.toolsSerialized + '\n' + JSON.stringify(prefix.instructions) + '\n';

// An array's closing bracket is syntax, so it doesn't invalidate a complete message prefix on append.
const messageChars = (prefix: PrefixSnapshot) => prefix.messagesSerialized.length - 1;

function diff(previous: PrefixSnapshot, current: PrefixSnapshot) {
  const before = header(previous);
  const after = header(current);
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

/** Live diagnostics. Only the last canonical request is retained for comparison. */
export class CacheTelemetry {
  private previous?: PrefixSnapshot;
  private requestIndex = 0;
  private compactionRevision = 0;
  private readonly completed: CacheRequestTelemetry[] = [];
  private latestSample?: SampleMetadata & {cacheKey: string; sampledAt: number; inputTokens: number};

  lastSample(selection: Selection, cacheKey: string) {
    const sample = this.latestSample;
    if (
      sample?.cacheKey === cacheKey &&
      sample.replay.accountId === selection.accountId &&
      sample.replay.modelId === selection.modelId
    )
      return sample;
  }

  noteAttempt(selection: Selection, cacheKey: string, requestedAt: number): number | undefined {
    const sample = this.lastSample(selection, cacheKey);
    if (!sample) return;
    const previous = sample.sampledAt;
    // An interrupted attempt can still have warmed the cache at the provider.
    sample.sampledAt = requestedAt;
    return previous;
  }

  markCompacted(): void {
    this.compactionRevision++;
  }

  begin(
    request: Pick<ModelRequest, 'tools' | 'instructions' | 'messages'>,
    round: number,
    projectCount: number,
    projection: CacheProjection = {},
  ): CacheRequestPrefix | undefined {
    const requestIndex = this.requestIndex++;
    try {
      const previous = this.previous;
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
      const current: PrefixSnapshot = {
        toolsSerialized: canonicalJson(request.tools),
        instructions: request.instructions ?? '',
        projectPrefix,
        messagesSerialized: '[' + messages.join(',') + ']',
        messageEnds,
        plainCache,
        compactionRevision: this.compactionRevision,
        ...projection,
      };
      this.previous = current;
      if (previous) return {requestIndex, round, ...diff(previous, current)};
      return {
        requestIndex,
        round,
        lcpChars: 0,
        totalChars: header(current).length + messageChars(current),
        lcpRatio: 0,
        prefixChanged: false,
        invalidationReason: 'initial',
      };
    } catch {
      // Diagnostics can be unavailable for an unserializable request. The model still handles it.
      this.previous = undefined;
      return undefined;
    }
  }

  finish(
    prefix: CacheRequestPrefix | undefined,
    usage: Usage,
    observation?: {
      metadata: SampleMetadata | undefined;
      cacheKey: string;
      estimate: number;
      requestedAt: number;
      previousSampleAt?: number;
      projection: CacheProjection;
      providerCache: boolean;
    },
  ): void {
    const old = this.latestSample;
    const {metadata, cacheKey, estimate, requestedAt, previousSampleAt, providerCache, projection} = observation ?? {};
    const sampledAt = Date.now();
    this.latestSample =
      metadata && cacheKey && estimate !== undefined
        ? {...metadata, cacheKey, sampledAt, inputTokens: usage.inputTokens ?? estimate}
        : undefined;
    if (!prefix) return;
    const {inputTokens, outputTokens, costUSD} = usage;
    const cacheReadTokens = usage.cacheReadTokens ?? null;
    const ttl = metadata?.cache?.ttlMs;
    const sameBinding =
      old?.replay.binding?.endpointHash === metadata?.replay.binding?.endpointHash &&
      old?.replay.accountId === metadata?.replay.accountId &&
      old?.replay.modelId === metadata?.replay.modelId;
    const expired =
      sameBinding &&
      old?.cacheKey === cacheKey &&
      old?.cache?.ttlMs !== undefined &&
      previousSampleAt !== undefined &&
      (requestedAt ?? sampledAt) - previousSampleAt >= old.cache.ttlMs;
    const keyChanged = sameBinding && old?.keyRouting && old.cacheKey !== cacheKey;
    const diagnostic =
      providerCache && (ttl !== undefined || metadata?.keyRouting)
        ? {
            ...(ttl !== undefined ? {ttlMs: ttl} : {}),
            ...(metadata?.keyRouting ? {keyRouting: true as const} : {}),
            ...(expired ? {expired: true as const} : {}),
            ...(keyChanged ? {keyChanged: true as const} : {}),
          }
        : undefined;
    this.completed.push(
      Object.freeze({
        ...prefix,
        inputTokens,
        cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens ?? null,
        uncachedInputTokens: inputTokens === null ? null : Math.max(0, inputTokens - (cacheReadTokens ?? 0)),
        outputTokens,
        reasoningTokens: usage.reasoningTokens ?? null,
        estimatedCostUSD: usage.costEstimated === false ? null : costUSD,
        ...(projection?.pruning ? {pruning: projection.pruning} : {}),
        ...(projection?.verificationSchemas ? {verificationSchemas: projection.verificationSchemas} : {}),
        ...(projection?.replayTokens ? {replayTokens: projection.replayTokens} : {}),
        ...(diagnostic ? {providerCache: diagnostic} : {}),
      }),
    );
    if (this.completed.length > MAX_ENTRIES) this.completed.shift();
  }

  entries(): readonly CacheRequestTelemetry[] {
    const entries = this.completed.slice();
    const latest = entries.at(-1);
    if (latest && (latest.providerCache || latest.verificationSchemas || latest.pruning || latest.replayTokens))
      entries[entries.length - 1] = Object.freeze({
        ...latest,
        invalidationReasonCounts: this.invalidationReasonCounts(),
      });
    return entries;
  }

  invalidationReasonCounts(): CacheReasonCounts {
    const counts: Partial<Record<keyof CacheReasonCounts, number>> = {};
    for (const {invalidationReason: reason, providerCache} of this.completed) {
      counts[reason] = (counts[reason] ?? 0) + 1;
      if (providerCache?.expired) counts.cache_expired = (counts.cache_expired ?? 0) + 1;
      if (providerCache?.keyChanged) counts.cache_key_changed = (counts.cache_key_changed ?? 0) + 1;
    }
    return Object.freeze(counts);
  }
}
