import {createHash} from 'node:crypto';
import {
  FILE_CHANGE_TOOLS,
  FutrynError,
  estimateAssistantInput,
  estimateMediaTokens,
  estimateTextTokens,
  estimateUtf8Tokens,
  isFileChangeTool,
  parseSyntheticSystemNotification,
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

/** UTF-8 byte slice with complete code points at both boundaries. */
function utf8Slice(bytes: Buffer, start: number, end: number): string {
  while (start < end && (bytes[start]! & 0xc0) === 0x80) start++;
  while (end < bytes.length && end > start && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(start, end).toString('utf8');
}

const COMPACT_RECEIPT_KEYS = new Set([
  'status',
  'failureCode',
  'changes',
  'createdDirectories',
  'remaining',
  'diffsOmitted',
  'format',
  'diagnostics',
  'diagnosticsOmitted',
]);
const RECEIPT_DIAGNOSTIC_LIMIT = 24;
const RECEIPT_DIAGNOSTIC_BYTES = 768;

function countDiffLines(diff: string): {additions: number; deletions: number} {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return {additions, deletions};
}

/**
 * Compact a file-change tool receipt for model requests. Strips large unified diffs and file
 * hash/mode metadata while keeping deterministic per-file summary stats (`path`, `action`,
 * `additions`, `deletions`) and bounded LSP diagnostics. Plain-text refusals/errors are returned verbatim.
 */
export function compactFileChangeReceiptForModel(content: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return content;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return content;
  const receipt = parsed as Record<string, unknown>;
  if (!Array.isArray(receipt.changes)) return content;

  if (receipt.changes.length === 0 && receipt.diagnostics === undefined && receipt.diagnosticsOmitted === undefined) {
    const hasRedundantKeys =
      Object.keys(receipt).some(key => !COMPACT_RECEIPT_KEYS.has(key)) ||
      (Array.isArray(receipt.createdDirectories) && receipt.createdDirectories.length === 0) ||
      (Array.isArray(receipt.remaining) && receipt.remaining.length === 0) ||
      receipt.diffsOmitted === false;
    if (!hasRedundantKeys) return content;
  }

  let omittedDiff = false;
  const changes = receipt.changes.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const change = item as Record<string, unknown>;
    const compactChange: Record<string, unknown> = {};
    if (change.path !== undefined) compactChange.path = change.path;
    else if (change.file !== undefined) compactChange.file = change.file;
    if (change.action !== undefined) compactChange.action = change.action;
    if (change.kind !== undefined) compactChange.kind = change.kind;
    if (change.status !== undefined) compactChange.status = change.status;

    const hasDiff = typeof change.diff === 'string';
    if (hasDiff) omittedDiff = true;
    const hasAdditions = typeof change.additions === 'number' && Number.isFinite(change.additions);
    const hasDeletions = typeof change.deletions === 'number' && Number.isFinite(change.deletions);
    const diffCounts = hasDiff && (!hasAdditions || !hasDeletions) ? countDiffLines(change.diff as string) : undefined;
    if (hasAdditions) compactChange.additions = change.additions;
    else if (diffCounts) compactChange.additions = diffCounts.additions;
    if (hasDeletions) compactChange.deletions = change.deletions;
    else if (diffCounts) compactChange.deletions = diffCounts.deletions;
    return compactChange;
  });

  const compact: Record<string, unknown> = {};
  if (receipt.status !== undefined) compact.status = receipt.status;
  if (receipt.failureCode !== undefined) compact.failureCode = receipt.failureCode;
  compact.changes = changes;
  if (typeof receipt.format === 'string') compact.format = receipt.format;
  if (Array.isArray(receipt.createdDirectories) && receipt.createdDirectories.length > 0) {
    compact.createdDirectories = receipt.createdDirectories;
  }
  if (Array.isArray(receipt.remaining) && receipt.remaining.length > 0) {
    compact.remaining = receipt.remaining;
  }
  if (omittedDiff || receipt.diffsOmitted === true) {
    compact.diffsOmitted = true;
  }
  const diagnostics: string[] = [];
  let omitted = Number.isSafeInteger(receipt.diagnosticsOmitted)
    ? Math.max(0, receipt.diagnosticsOmitted as number)
    : 0;
  if (Array.isArray(receipt.diagnostics)) {
    for (const line of receipt.diagnostics) {
      if (typeof line !== 'string' || !line) continue;
      if (diagnostics.length >= RECEIPT_DIAGNOSTIC_LIMIT) {
        omitted++;
        continue;
      }
      const shortened = Buffer.from(line.slice(0, RECEIPT_DIAGNOSTIC_BYTES + 1));
      diagnostics.push(
        shortened.length <= RECEIPT_DIAGNOSTIC_BYTES
          ? line
          : utf8Slice(shortened, 0, RECEIPT_DIAGNOSTIC_BYTES - 3) + '…',
      );
    }
  }
  if (diagnostics.length > 0) compact.diagnostics = diagnostics;
  if (omitted > 0) compact.diagnosticsOmitted = Math.min(omitted, Number.MAX_SAFE_INTEGER);
  return JSON.stringify(compact);
}

const SUBAGENT_RESULT_HEADER_RE = /^Subagent \[[^\]]+\] "[^\n]*" \(agent_id: [^\n]+\)$/;
const SUBAGENT_RESULT_MAX_CHARS = 12_000;
const SUBAGENT_RESULT_HEAD_CHARS = 9_500;
const SUBAGENT_RESULT_TAIL_CHARS = 2_000;
const SUBAGENT_RESULT_TRUNCATION_MARKER = '\n\n[... subagent result truncated for model context ...]\n\n';
const SUBAGENT_OUTPUT_REFERENCE_RE = /\[tool_output output_id=[^\s;\]]+(?:;[^\]\r\n]*)?\]/g;
const TASK_NOTIFICATION_OUTPUT_TAIL_MAX_CHARS = 4_000;

/**
 * Compact a foreground subagent tool result for model requests. Strips the noisy `Activity:`
 * step list (already visible in TUI/SQLite) and bounds huge `Result:` payloads while keeping
 * header and plain-text errors verbatim.
 */
export function compactSubagentResultForModel(content: string): string {
  const firstBreak = content.indexOf('\n\n');
  if (firstBreak < 0) return content;
  const header = content.slice(0, firstBreak);
  if (!SUBAGENT_RESULT_HEADER_RE.test(header)) return content;

  const resultMarker = '\n\nResult:\n';
  const activityMarker = '\n\nActivity:\n';
  let resultIndex = -1;
  let hadActivity = false;

  if (content.startsWith(resultMarker, firstBreak)) {
    resultIndex = firstBreak;
  } else if (content.startsWith(activityMarker, firstBreak)) {
    resultIndex = content.indexOf(resultMarker, firstBreak + activityMarker.length);
    hadActivity = true;
  }
  if (resultIndex < 0) return content;

  const resultBody = content.slice(resultIndex + resultMarker.length);
  const needsTruncation = resultBody.length > SUBAGENT_RESULT_MAX_CHARS;
  if (!hadActivity && !needsTruncation) return content;

  if (!needsTruncation) return header + resultMarker + resultBody;
  const references = new Set<string>();
  const prose = resultBody.replace(SUBAGENT_OUTPUT_REFERENCE_RE, reference => {
    references.add(reference);
    return '';
  });
  const archive = references.size ? '\n\n' + [...references].join('\n') : '';
  const proseBudget = Math.max(
    0,
    SUBAGENT_RESULT_MAX_CHARS - SUBAGENT_RESULT_TRUNCATION_MARKER.length - archive.length,
  );
  const tail = Math.min(SUBAGENT_RESULT_TAIL_CHARS, Math.floor(proseBudget / 2));
  const head = Math.min(SUBAGENT_RESULT_HEAD_CHARS, proseBudget - tail, Math.max(0, prose.length - tail));
  const compactedBody =
    prose.slice(0, head) +
    SUBAGENT_RESULT_TRUNCATION_MARKER +
    prose.slice(Math.max(head, prose.length - tail)) +
    archive;
  return header + resultMarker + compactedBody;
}

/**
 * Compact a background shell `<task-notification>` for model requests by replacing its
 * double-escaped `JSON.stringify(task)` payload with a plain metadata + bounded `output_tail`
 * block. Non-matching or non-JSON notifications stay verbatim.
 */
export function compactTaskNotificationForModel(content: string): string {
  const parsed = parseSyntheticSystemNotification(content);
  if (!parsed || parsed.kind !== 'task-notification') return content;

  const body = parsed.body.endsWith('\n') ? parsed.body.slice(0, -1) : parsed.body;
  const lastNewline = body.lastIndexOf('\n');
  const prefix = lastNewline >= 0 ? body.slice(0, lastNewline) : '';
  // Guard idempotency: an already-compacted notification with `output_tail:` must not re-parse a JSON tail line.
  if (prefix === 'output_tail:' || prefix.startsWith('output_tail:\n') || prefix.includes('\noutput_tail:')) {
    return content;
  }

  const jsonLine = (lastNewline >= 0 ? body.slice(lastNewline + 1) : body).trim();
  if (!jsonLine.startsWith('{') || !jsonLine.endsWith('}')) return content;

  let taskValue: unknown;
  try {
    taskValue = JSON.parse(jsonLine);
  } catch {
    return content;
  }
  if (!taskValue || typeof taskValue !== 'object' || Array.isArray(taskValue)) return content;

  const task = taskValue as Record<string, unknown>;
  const id = typeof task.id === 'string' && task.id.length > 0 ? task.id : undefined;
  const status = typeof task.status === 'string' && task.status.length > 0 ? task.status : undefined;
  const exitCode = typeof task.exitCode === 'number' && Number.isFinite(task.exitCode) ? task.exitCode : undefined;
  const outputTail = typeof task.outputTail === 'string' ? task.outputTail : undefined;

  if (id === undefined && status === undefined && outputTail === undefined) return content;

  const metaParts: string[] = [];
  if (id !== undefined) metaParts.push(`task_id: ${id}`);
  if (status !== undefined) metaParts.push(`status: ${status}`);
  if (exitCode !== undefined) metaParts.push(`exit_code: ${exitCode}`);

  const lines: string[] = ['<task-notification>', parsed.summary];
  if (prefix) lines.push(prefix);
  if (metaParts.length > 0) lines.push(metaParts.join(' · '));
  if (typeof task.description === 'string' && parsed.summary.startsWith('Background command ')) {
    const description = JSON.stringify(task.description.slice(0, 1024));
    if (!parsed.summary.startsWith(`Background command ${description} `)) lines.push(`command: ${description}`);
  }
  if (outputTail) {
    const boundedTail =
      outputTail.length > TASK_NOTIFICATION_OUTPUT_TAIL_MAX_CHARS
        ? `[... truncated ...]\n${outputTail.slice(-TASK_NOTIFICATION_OUTPUT_TAIL_MAX_CHARS)}`
        : outputTail;
    lines.push(`output_tail:\n${boundedTail}`);
  }
  lines.push('</task-notification>');
  return lines.join('\n');
}

/**
 * Compact heavy tool receipts, foreground subagent activity logs, and background shell task
 * notifications in model-visible history without mutating durable messages, TUI tool results,
 * or journal records. Deterministic so prompt prefixes stay cache-identical.
 */
export function compactModelVisibleHistory(messages: readonly Message[]): Message[] {
  return messages.map(message => {
    if (message.role === 'tool') {
      if (isFileChangeTool(message.toolName ?? '')) {
        const content = compactFileChangeReceiptForModel(message.content);
        return content === message.content ? {...message} : {...message, content};
      }
      if (message.toolName === 'agent' || message.content.startsWith('Subagent [')) {
        const content = compactSubagentResultForModel(message.content);
        return content === message.content ? {...message} : {...message, content};
      }
      return {...message};
    }
    if (message.role === 'user' && message.content.startsWith('<task-notification>\n')) {
      const content = compactTaskNotificationForModel(message.content);
      return content === message.content ? {...message} : {...message, content};
    }
    return {...message};
  });
}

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
