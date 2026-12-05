import {createHash} from 'node:crypto';
import {
  FILE_CHANGE_TOOLS,
  FutrynError,
  auditTokenOptimization,
  compactCommandResultForModel,
  compactFileChangeReceiptForModel,
  compactModelVisibleHistory,
  compactSubagentResultForModel,
  compactTaskNotificationForModel,
  estimateAssistantInput,
  estimateMediaTokens,
  estimateTextTokens,
  estimateUtf8Tokens,
  isFileChangeTool,
  utf8Slice,
  type Message,
  type PromptReplayProfile,
} from '@cosmew/contracts';
export const contextHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * Durable message fingerprint for ContextSnapshot validation. User attachments are ephemeral and
 * `tool_attachments` may be evicted past `MAX_SESSION_ATTACHMENT_BYTES`, so neither can invalidate
 * a persisted snapshot.
 */
export function snapshotSourceHash(messages: readonly Message[]): string {
  return contextHash(messages.map(({attachments: _attachments, ...durable}) => durable));
}
/** Conservative UTF-8 estimate; provider metadata supplies the actual window and measured usage. */
/**
 * Conservative token estimate (about 3 bytes per token). Attachments (ADR 0041) are not counted by
 * their base64 size: an image is about 1 600 tokens (Anthropic's documented cap for a resized
 * image); a PDF about one token per 30 bytes, at least 1 600.
 */
export function contextSize(value: unknown, replay?: PromptReplayProfile): {bytes: number; media: number} {
  let media = 0;
  let opaqueBytes = 0;
  const text = JSON.stringify(value, function (this: unknown, key, item: unknown) {
    if (
      !replay &&
      (key === 'providerReplay' || key === 'reasoning') &&
      this &&
      typeof this === 'object' &&
      'role' in this &&
      (this as {role?: unknown}).role === 'assistant'
    ) {
      return undefined;
    }
    if (replay && item && typeof item === 'object' && 'role' in item && item.role === 'assistant')
      return estimateAssistantInput(item as Message, replay, bytes => {
        opaqueBytes += bytes;
      });
    if (item && typeof item === 'object' && 'mime' in item && 'data' in item && typeof item.data === 'string') {
      media += estimateMediaTokens(String(item.mime), item.data);
      return {mime: item.mime};
    }
    return item;
  });
  return {bytes: Buffer.byteLength(text ?? '') + opaqueBytes, media};
}

export const estimateContextTokens = (value: unknown, replay?: PromptReplayProfile) => {
  const {bytes, media} = contextSize(value, replay);
  return estimateUtf8Tokens(bytes) + media;
};

/** Exact byte/media delta when appending one message to an already-measured message array. */
export function appendMessageContextSize(
  base: {bytes: number; media: number},
  baseCount: number,
  appended: Message,
  replay?: PromptReplayProfile,
): {bytes: number; media: number} {
  const delta = contextSize([appended], replay);
  if (baseCount === 0) return delta;
  // JSON array layout: `[m0,...,mk]` + `,` + `appended` drops `[` and `]` around `appended` (-2) and adds `,` (+1).
  return {bytes: base.bytes + delta.bytes - 1, media: base.media + delta.media};
}

/** Repair only the protocol envelope, never execution. Missing results explicitly mean unknown. */
export function normalizeHistory(messages: readonly Message[], preserveIdentity?: ReadonlySet<Message>): Message[] {
  const out: Message[] = [];
  for (let start = 0; start < messages.length;) {
    let end = start + 1;
    while (end < messages.length && messages[end]!.role !== 'user') end++;
    const segment = messages.slice(start, end),
      results = new Map<string, Message>(),
      calls = new Set<string>();
    for (const message of segment)
      if (message.role === 'tool') {
        if (!message.toolCallId || results.has(message.toolCallId)) throw new FutrynError('PROTOCOL');
        results.set(message.toolCallId, message);
      }
    for (const message of segment)
      if (message.role !== 'tool') {
        out.push(preserveIdentity?.has(message) ? message : {...message});
        for (const call of message.toolCalls ?? []) {
          if (calls.has(call.id)) throw new FutrynError('PROTOCOL');
          calls.add(call.id);
          const result = results.get(call.id);
          if (result && result.toolName && result.toolName !== call.name) throw new FutrynError('PROTOCOL');
          out.push(
            result ?? {
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content:
                '[unknown: interrupted execution] No durable result confirms this call. It may not have run, or its effects may have occurred. Inspect current state before any new mutation; do not replay this call or reuse old approval.',
            },
          );
        }
      }
    if ([...results.keys()].some(id => !calls.has(id))) throw new FutrynError('PROTOCOL');
    start = end;
  }
  return out;
}

const TOOL_OUTPUT_REFERENCE_RE =
  /\[tool_output output_id=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}); use tool_output to retrieve archived evidence\]/gi;

/** Actual bounded archive references only; never fabricate a handle from a digest or call id. */
export function toolOutputReferences(messages: readonly Message[], max = 32): string[] {
  const references = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'tool' && message.role !== 'user') continue;
    for (const match of message.content.matchAll(TOOL_OUTPUT_REFERENCE_RE)) {
      references.delete(match[0]);
      references.add(match[0]);
    }
  }
  return [...references].slice(-max);
}

export const PRUNE_PROTECTED_TOOL_TOKENS = 40_000;
export const PRUNE_MINIMUM_SAVINGS_TOKENS = 20_000;
export const PRUNE_MIN_MESSAGE_CHARS = 512;

const PROTECTED_PRUNE_TOOLS: ReadonlySet<string> = new Set([
  'skill',
  'update_plan',
  'enter_plan_mode',
  'write_plan',
  'memory',
  'request_user_input',
  'exit_plan_mode',
  'tool_search',
  ...FILE_CHANGE_TOOLS,
  'restore_checkpoint',
]);
export const canPruneToolOutput = (name: string): boolean => !PROTECTED_PRUNE_TOOLS.has(name);
const PRUNED_TOOL_OUTPUT_PREFIX = '[pruned earlier ';
const TOOL_TRUNCATION_MARKER = '\n[Cosmew context truncation: sha256 ';
const NESTED_INSTRUCTIONS_MARKER = '\n\n[Nested and path-scoped project instructions for files under these directories';

export interface PruneToolOutputsOptions {
  /** Recent tool-output tokens to keep verbatim (default 40,000). */
  protectTokens?: number;
  /** Minimum total token savings required to trigger a new prune pass (default 20,000). */
  minimumSavingsTokens?: number;
  /** Minimum character length of an individual tool output to be eligible for pruning (default 512). */
  minMessageChars?: number;
  /** Tool names that must never be pruned (defaults to stateful/guidance tools). */
  protectedTools?: ReadonlySet<string>;
  /** Adaptive pruning requires a session-bound, host-issued archive ID for this exact result. */
  archiveId?: (message: Message) => string | undefined;
  isPinned?: (message: Message) => boolean;
}

export interface PruneToolOutputsResult {
  messages: Message[];
  /** Entries newly pruned in this pass: index in `messages` -> replacement string. */
  pruned: Map<number, string>;
  savedTokens: number;
}

/** Replace older model-visible tool output only when the combined savings justify changing the prefix. */
export function pruneOldToolOutputs(
  messages: readonly Message[],
  {
    protectTokens = PRUNE_PROTECTED_TOOL_TOKENS,
    minimumSavingsTokens = PRUNE_MINIMUM_SAVINGS_TOKENS,
    minMessageChars = PRUNE_MIN_MESSAGE_CHARS,
    protectedTools = PROTECTED_PRUNE_TOOLS,
    archiveId,
    isPinned,
  }: PruneToolOutputsOptions = {},
): PruneToolOutputsResult {
  const latestUser = messages.findLastIndex(message => message.role === 'user');
  let pruneBefore = latestUser === -1 ? messages.length : latestUser;
  let rounds = 0;
  for (let index = messages.length - 1; index >= 0 && rounds < 2; index--) {
    const message = messages[index]!;
    if (message.role === 'assistant' && message.toolCalls?.length) {
      rounds++;
      // Older current-turn rounds become eligible once two newer rounds can stay verbatim.
      if (rounds === 2 || index < pruneBefore) pruneBefore = index;
    }
  }

  const pruned = new Map<number, string>();
  let protectedTokens = 0;
  let savedTokens = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== 'tool') continue;
    if (protectedTokens < protectTokens) {
      protectedTokens += estimateTextTokens(message.content);
      continue;
    }
    if (
      index >= pruneBefore ||
      message.content.length < minMessageChars ||
      message.attachments?.length ||
      protectedTools.has(message.toolName ?? '') ||
      isPinned?.(message) ||
      message.content.startsWith(PRUNED_TOOL_OUTPUT_PREFIX) ||
      message.content.includes(TOOL_TRUNCATION_MARKER)
    )
      continue;

    const archive = archiveId?.(message);
    if (archiveId && !archive) continue;
    const tokens = estimateTextTokens(message.content);
    const nestedIndex = message.content.indexOf(NESTED_INSTRUCTIONS_MARKER);
    const bodyContent = nestedIndex >= 0 ? message.content.slice(0, nestedIndex) : message.content;
    const nestedSuffix = nestedIndex >= 0 ? message.content.slice(nestedIndex) : '';
    const [reference, id] =
      [...bodyContent.matchAll(TOOL_OUTPUT_REFERENCE_RE)].at(-1) ??
      [...message.content.matchAll(TOOL_OUTPUT_REFERENCE_RE)].at(-1) ??
      [];
    const header = `${PRUNED_TOOL_OUTPUT_PREFIX}${message.toolName ?? 'tool'} output (~${tokens} tokens); `;
    const baseReplacement = archive
      ? `${header}call tool_output with {"output_id":"${archive}","offset":0}; follow next_offset for more evidence]\n${reference}`
      : reference
        ? `${header}full output archived under ref ${id} — call tool_output to retrieve if needed]\n${reference}`
        : `${header}re-read or re-run if still needed]`;
    const replacement = baseReplacement + nestedSuffix;
    const savings = tokens - estimateTextTokens(replacement);
    if (savings <= 0) continue;
    pruned.set(index, replacement);
    savedTokens += savings;
  }

  if (savedTokens < minimumSavingsTokens) return {messages: [...messages], pruned: new Map(), savedTokens: 0};
  return {
    messages: messages.map((message, index) => {
      const content = pruned.get(index);
      return content === undefined ? message : {...message, content};
    }),
    pruned,
    savedTokens,
  };
}

export {
  auditTokenOptimization,
  compactCommandResultForModel,
  compactFileChangeReceiptForModel,
  compactModelVisibleHistory,
  compactSubagentResultForModel,
  compactTaskNotificationForModel,
};

/** Shrink only model-visible read output. Durable receipts and the original transcript stay intact. */
export function truncateToolResults(
  messages: readonly Message[],
  maxBytes: number,
  canTruncate?: (message: Message) => boolean,
): Message[] {
  const limit = Math.max(256, maxBytes);
  return messages.map(message => {
    if (
      message.role !== 'tool' ||
      isFileChangeTool(message.toolName ?? '') ||
      Buffer.byteLength(message.content) <= limit ||
      (canTruncate !== undefined && !canTruncate(message))
    )
      return {...message};
    const content = message.content;
    const bytes = Buffer.from(content);
    const references = toolOutputReferences([message], 1);
    return {
      ...message,
      content:
        utf8Slice(bytes, 0, Math.floor(limit / 2)) +
        `${TOOL_TRUNCATION_MARKER}${contextHash(content)}; output omitted, not a complete read]\n` +
        utf8Slice(bytes, bytes.length - Math.floor(limit / 4), bytes.length) +
        (references.length ? `\n${references.join('\n')}` : ''),
    };
  });
}
