import type {Message} from '../models/messages';
import {parseSyntheticSystemNotification} from '../notifications/synthetic-notifications';
import {isFileChangeTool} from '../tools/tools';

/** UTF-8 byte slice with complete code points at both boundaries. */
export function utf8Slice(bytes: Buffer, start: number, end: number): string {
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
const RECEIPT_DIAGNOSTIC_LIMIT = 32;
const RECEIPT_DIAGNOSTIC_BYTES = 1_024;
const POST_FORMAT_DIFF_MAX_BYTES = 4_096;
const POST_FORMAT_DIFF_TOTAL_MAX_BYTES = 8_192;
const POST_FORMAT_DIFF_TRUNCATED_SUFFIX = '\n[... diff truncated ...]';
const POST_FORMAT_DIFF_SUFFIX_BYTES = Buffer.byteLength(POST_FORMAT_DIFF_TRUNCATED_SUFFIX, 'utf8');

function boundPostFormatDiff(diff: string): {text: string; bytes: number; truncated: boolean} {
  const diffBytes = Buffer.byteLength(diff, 'utf8');
  if (diffBytes <= POST_FORMAT_DIFF_MAX_BYTES) {
    return {text: diff, bytes: diffBytes, truncated: false};
  }
  const source = diff.endsWith(POST_FORMAT_DIFF_TRUNCATED_SUFFIX)
    ? diff.slice(0, -POST_FORMAT_DIFF_TRUNCATED_SUFFIX.length)
    : diff;
  const budget = Math.max(0, POST_FORMAT_DIFF_MAX_BYTES - POST_FORMAT_DIFF_SUFFIX_BYTES);
  const sourceBytes = Buffer.from(source, 'utf8');
  const sliced = utf8Slice(sourceBytes, 0, Math.min(budget, sourceBytes.length));
  const text = sliced + POST_FORMAT_DIFF_TRUNCATED_SUFFIX;
  return {text, bytes: Buffer.byteLength(text, 'utf8'), truncated: true};
}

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
 * `additions`, `deletions`), bounded post-format diffs when a formatter ran, and bounded LSP
 * diagnostics. Plain-text refusals/errors are returned verbatim.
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

  const hasFormatter = typeof receipt.format === 'string' && receipt.format.trim().length > 0;
  let remainingFormatDiffBytes = POST_FORMAT_DIFF_TOTAL_MAX_BYTES;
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
    const hasAdditions = typeof change.additions === 'number' && Number.isFinite(change.additions);
    const hasDeletions = typeof change.deletions === 'number' && Number.isFinite(change.deletions);
    const diffCounts = hasDiff && (!hasAdditions || !hasDeletions) ? countDiffLines(change.diff as string) : undefined;
    if (hasAdditions) compactChange.additions = change.additions;
    else if (diffCounts) compactChange.additions = diffCounts.additions;
    if (hasDeletions) compactChange.deletions = change.deletions;
    else if (diffCounts) compactChange.deletions = diffCounts.deletions;

    if (hasDiff) {
      if (hasFormatter) {
        const diff = change.diff as string;
        if (diff.length > 0) {
          const bounded = boundPostFormatDiff(diff);
          if (bounded.bytes <= remainingFormatDiffBytes) {
            compactChange.diff = bounded.text;
            remainingFormatDiffBytes -= bounded.bytes;
            if (bounded.truncated) omittedDiff = true;
          } else {
            remainingFormatDiffBytes = 0;
            omittedDiff = true;
          }
        }
      } else {
        omittedDiff = true;
      }
    }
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

const CLEAN_COMMAND_HEADER_RE =
  /^Exit code: (-?\d+)\nWall time: [^\n]+\nLeader exit: exited\.\nDescendant termination: confirmed\.\nOutput capture: closed\.\nOutput:\n/;

/**
 * Strip the 4 clean lifecycle boilerplate lines from settled `exec_command`/`write_stdin`
 * results (`Exit code: <N>\nOutput:\n...`), keeping anomalies (sandboxDenied, omittedBytes,
 * cut-off/unconfirmed lifecycle, timeouts, cancellations, running sessions) verbatim.
 */
export function compactCommandResultForModel(content: string): string {
  const match = CLEAN_COMMAND_HEADER_RE.exec(content);
  if (!match) return content;
  return `Exit code: ${match[1]}\nOutput:\n${content.slice(match[0].length)}`;
}

const compactedMessageContentCache = new WeakMap<
  Message,
  {role: Message['role']; toolName: string | undefined; content: string; compacted: string}
>();

function cachedCompactContent(message: Message, compute: (content: string) => string): string {
  const cached = compactedMessageContentCache.get(message);
  if (
    cached &&
    cached.role === message.role &&
    cached.toolName === message.toolName &&
    cached.content === message.content
  ) {
    return cached.compacted;
  }
  const compacted = compute(message.content);
  compactedMessageContentCache.set(message, {
    role: message.role,
    toolName: message.toolName,
    content: message.content,
    compacted,
  });
  return compacted;
}

/**
 * Compact heavy tool receipts, clean command headers, foreground subagent activity logs, and
 * background shell task notifications in model-visible history without mutating durable messages,
 * TUI tool results, or journal records. Deterministic so prompt prefixes stay cache-identical.
 */
export function compactModelVisibleHistory(messages: readonly Message[]): Message[] {
  return messages.map(message => {
    if (message.role === 'tool') {
      if (isFileChangeTool(message.toolName ?? '')) {
        const content = cachedCompactContent(message, compactFileChangeReceiptForModel);
        return content === message.content ? {...message} : {...message, content};
      }
      if (message.toolName === 'agent' || message.content.startsWith('Subagent [')) {
        const content = cachedCompactContent(message, compactSubagentResultForModel);
        return content === message.content ? {...message} : {...message, content};
      }
      if (message.toolName === 'exec_command' || message.toolName === 'write_stdin') {
        const content = cachedCompactContent(message, compactCommandResultForModel);
        return content === message.content ? {...message} : {...message, content};
      }
      return {...message};
    }
    if (message.role === 'user' && message.content.startsWith('<task-notification>\n')) {
      const content = cachedCompactContent(message, compactTaskNotificationForModel);
      return content === message.content ? {...message} : {...message, content};
    }
    return {...message};
  });
}
