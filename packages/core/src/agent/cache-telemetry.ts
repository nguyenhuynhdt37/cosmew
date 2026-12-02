import type {ModelRequest, Usage} from '@cosmew/contracts';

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
}

export interface CacheProjection {
  runtimeNotices?: ReadonlySet<number>;
  prunedHistory?: ReadonlySet<number>;
}

interface PrefixSnapshot extends CacheProjection {
  toolsSerialized: string;
  instructions: string;
  projectPrefix: string;
  messagesSerialized: string;
  messageEnds: number[];
  compactionRevision: number;
}

const MAX_ENTRIES = 256;

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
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
      const messages = request.messages.map(canonicalJson);
      let end = 0;
      const current: PrefixSnapshot = {
        toolsSerialized: canonicalJson(request.tools),
        instructions: request.instructions ?? '',
        projectPrefix: '[' + messages.slice(0, projectCount).join(',') + ']',
        messagesSerialized: '[' + messages.join(',') + ']',
        messageEnds: messages.map(message => (end += message.length + 1)),
        compactionRevision: this.compactionRevision,
        ...projection,
      };
      const previous = this.previous;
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

  finish(prefix: CacheRequestPrefix | undefined, usage: Usage): void {
    if (!prefix) return;
    const {inputTokens, outputTokens, costUSD} = usage;
    const cacheReadTokens = usage.cacheReadTokens ?? null;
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
      }),
    );
    if (this.completed.length > MAX_ENTRIES) this.completed.shift();
  }

  entries(): readonly CacheRequestTelemetry[] {
    return this.completed.slice();
  }
}
