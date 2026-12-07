import type {Message, ToolCall} from './models';
import {estimateTextTokens} from './prompt-estimate';
import {parseSyntheticSystemNotification} from './synthetic-notifications';
import {EMPTY_TOKEN_OPTIMIZATION_AUDIT, type TokenOptimizationAudit, type TokenOptimizationVerdict} from './telemetry';
import {isFileChangeTool} from './tools';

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

const PRUNED_OUTPUT_RE = /^\[pruned earlier [^\]]+? output \(~(\d+) tokens\);/;
const FOLDED_RENDERED_BYTES_RE = /\[… folded (\d+) rendered bytes/g;
const FOLDED_LINES_RE = /\[… folded (\d+) (?:repeated|routine|middle) lines[^\]]*?…\]/g;
const TOOL_ERROR_OR_DENIED_RE = /^\[(?:error|denied)\b/i;

const isElidedReadText = (text: string): boolean =>
  text.includes('[unchanged] Evidence already in context:') ||
  text.startsWith('[unchanged] This call returned exactly the same content') ||
  text.includes('already in context:');

function normalizeAuditPath(raw: string): string {
  const trimmed = raw.trim().replaceAll('\\', '/');
  if (!trimmed) return '';
  const isAbsolute = trimmed.startsWith('/');
  const parts: string[] = [];
  for (const segment of trimmed.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (parts.length > 0 && parts.at(-1) !== '..') parts.pop();
      else if (!isAbsolute) parts.push('..');
      continue;
    }
    parts.push(segment);
  }
  return isAbsolute ? `/${parts.join('/')}` : parts.join('/');
}

function parseReceiptObject(content: string): Record<string, unknown> | undefined {
  const candidates = [content];
  const suffixIndex = content.indexOf('\n\n[');
  if (suffixIndex > 0) candidates.push(content.slice(0, suffixIndex));
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* ignore non-JSON outputs */
    }
  }
  return undefined;
}

const mutationPathsCache = new WeakMap<Message, {callId: string | undefined; paths: Set<string>}>();

function changedPathsForMutation(call: ToolCall | undefined, rawContent: string, rawMessage?: Message): Set<string> {
  if (rawMessage) {
    const cached = mutationPathsCache.get(rawMessage);
    if (cached && cached.callId === call?.id) return cached.paths;
  }
  const paths = new Set<string>();
  const receipt = parseReceiptObject(rawContent);
  if (receipt) {
    const status = typeof receipt.status === 'string' ? receipt.status : undefined;
    if (status && status !== 'applied' && status !== 'partial') return paths;
  }
  const input =
    call?.input && typeof call.input === 'object' && !Array.isArray(call.input)
      ? (call.input as Record<string, unknown>)
      : undefined;
  if (typeof input?.path === 'string' && input.path.trim()) {
    const normalized = normalizeAuditPath(input.path);
    if (normalized) paths.add(normalized);
  }
  if (receipt && Array.isArray(receipt.changes)) {
    for (const item of receipt.changes) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const target = typeof entry.path === 'string' ? entry.path : typeof entry.file === 'string' ? entry.file : '';
      if (!target.trim()) continue;
      const normalized = normalizeAuditPath(target);
      if (normalized) paths.add(normalized);
    }
  }
  if (rawMessage) mutationPathsCache.set(rawMessage, {callId: call?.id, paths});
  return paths;
}

function extractReadLineRange(
  input: Record<string, unknown> | undefined,
  rawContent: string,
  visContent: string,
): {start: number; end: number} {
  const offset =
    typeof input?.offset === 'number' && Number.isFinite(input.offset) ? Math.trunc(input.offset) : undefined;
  const limit =
    typeof input?.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0
      ? Math.trunc(input.limit)
      : undefined;
  const inspectText =
    !rawContent.startsWith('[pruned earlier ') && !isElidedReadText(rawContent) ? rawContent : visContent;
  const LINE_PREFIX = /^\s*(\d+)\t/;
  let firstLine: number | undefined;
  let pos = 0;
  while (pos <= inspectText.length) {
    const nl = inspectText.indexOf('\n', pos);
    const line = nl === -1 ? inspectText.slice(pos) : inspectText.slice(pos, nl);
    const match = LINE_PREFIX.exec(line);
    if (match) {
      firstLine = Number(match[1]);
      break;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  let lastLine: number | undefined;
  if (firstLine !== undefined) {
    let end = inspectText.length;
    while (end >= 0) {
      const nl = end === 0 ? -1 : inspectText.lastIndexOf('\n', end - 1);
      const start = nl === -1 ? 0 : nl + 1;
      const line = inspectText.slice(start, end);
      const match = LINE_PREFIX.exec(line);
      if (match) {
        lastLine = Number(match[1]);
        break;
      }
      if (nl === -1) break;
      end = nl;
    }
  }
  if (firstLine !== undefined && lastLine !== undefined) {
    return {start: firstLine, end: Math.max(firstLine, lastLine)};
  }
  const contextRange =
    /(?:^\[unchanged\] Evidence already in context:|^\[[^\]]+ lines \d+[^\]]*: already in context:)[^\n]*lines (\d+)(?:[–-](\d+))?/m.exec(
      inspectText,
    );
  if (contextRange) {
    const start = Number(contextRange[1]);
    const end = contextRange[2] ? Number(contextRange[2]) : start;
    return {start, end: Math.max(start, end)};
  }
  const dirMatch = /^Directory .*: entries (\d+)-(\d+) of \d+/m.exec(inspectText);
  if (dirMatch) {
    const start = Number(dirMatch[1]);
    const end = Number(dirMatch[2]);
    return {start, end: Math.max(start, end)};
  }
  if (offset !== undefined && offset < 0) {
    return {start: offset, end: -1};
  }
  const start = offset !== undefined && offset > 0 ? offset : 1;
  const end = limit !== undefined ? start + limit - 1 : Number.MAX_SAFE_INTEGER;
  return {start, end};
}

/**
 * Audit model-visible token savings against refetch backfire signals (`tool_output` archive
 * retrievals and post-compaction/post-elision rereads) on a session history.
 */
export function auditTokenOptimization(
  messages: readonly Message[],
  modelVisible?: readonly Message[],
): TokenOptimizationAudit {
  if (!messages.length) return {...EMPTY_TOKEN_OPTIMIZATION_AUDIT, reasons: []};
  const effectiveVisible = modelVisible ?? compactModelVisibleHistory(messages);

  let grossSavedBytes = 0;
  let historyCompactionSavedTokens = 0;
  let readElisionSavedTokens = 0;
  let outputFoldingSavedTokens = 0;
  let prunedSavedTokens = 0;
  let truncationSavedTokens = 0;
  let compactedMessages = 0;
  let foldedOutputs = 0;
  let elidedReads = 0;
  let prunedOutputs = 0;
  let archiveRetrievals = 0;
  let archiveRetrievedTokens = 0;
  let rereadsAfterCompaction = 0;
  let rereadTokens = 0;

  const callsById = new Map<string, ToolCall>();
  const writeEpochs = new Map<string, number>();
  const readStates = new Map<
    string,
    {epoch: number; elidedOrTruncated: boolean; seenRanges: Array<[number, number]>}
  >();

  for (let i = 0; i < messages.length; i++) {
    const raw = messages[i]!;
    if (raw.role === 'assistant' && raw.toolCalls?.length) {
      for (const call of raw.toolCalls) callsById.set(call.id, call);
    }

    const vis =
      i < effectiveVisible.length &&
      effectiveVisible[i]?.role === raw.role &&
      effectiveVisible[i]?.toolCallId === raw.toolCallId
        ? effectiveVisible[i]!
        : raw;

    const rawContent = raw.content;
    const visContent = vis.content;
    const sameContent = rawContent === visContent;
    const savedBytes = sameContent
      ? 0
      : Math.max(0, Buffer.byteLength(rawContent, 'utf8') - Buffer.byteLength(visContent, 'utf8'));
    const savedTokens = sameContent ? 0 : Math.max(0, estimateTextTokens(rawContent) - estimateTextTokens(visContent));

    const hasFoldMarker =
      visContent.includes('[Folding: ') ||
      visContent.includes('[… folded ') ||
      rawContent.includes('[Folding: ') ||
      rawContent.includes('[… folded ');
    if (hasFoldMarker) {
      foldedOutputs++;
      const foldText = visContent.includes('[… folded ') ? visContent : rawContent;
      for (const match of foldText.matchAll(FOLDED_RENDERED_BYTES_RE)) {
        const foldedBytes = Number(match[1]);
        if (Number.isSafeInteger(foldedBytes) && foldedBytes > 0) {
          grossSavedBytes += foldedBytes;
          outputFoldingSavedTokens += Math.round(foldedBytes / 3);
        }
      }
      for (const match of foldText.matchAll(FOLDED_LINES_RE)) {
        const lineCount = Number(match[1]);
        if (!Number.isSafeInteger(lineCount) || lineCount <= 0) continue;
        const foldedBytes = Math.max(0, lineCount * 36 - Buffer.byteLength(match[0], 'utf8'));
        if (foldedBytes > 0) {
          grossSavedBytes += foldedBytes;
          outputFoldingSavedTokens += Math.round(foldedBytes / 3);
        }
      }
    }

    const prunedMatch = PRUNED_OUTPUT_RE.exec(visContent);
    const isTruncated = visContent.includes('[Cosmew context truncation:');
    const isElided =
      raw.role === 'tool' && raw.toolName === 'read' && (isElidedReadText(rawContent) || isElidedReadText(visContent));

    if (prunedMatch) {
      prunedOutputs++;
      if (savedBytes > 0) {
        grossSavedBytes += savedBytes;
        prunedSavedTokens += savedTokens;
      } else {
        const approxTokens = Number(prunedMatch[1]);
        if (Number.isFinite(approxTokens) && approxTokens > 0) {
          prunedSavedTokens += Math.max(0, approxTokens - estimateTextTokens(visContent));
        }
      }
    } else if (isTruncated) {
      if (savedBytes > 0) {
        grossSavedBytes += savedBytes;
        truncationSavedTokens += savedTokens;
      }
    } else if (isElided) {
      elidedReads++;
      if (savedBytes > 0) {
        grossSavedBytes += savedBytes;
        readElisionSavedTokens += savedTokens;
      }
    } else if (savedBytes > 0) {
      const isCompactableTool =
        raw.role === 'tool' &&
        (isFileChangeTool(raw.toolName ?? '') ||
          raw.toolName === 'agent' ||
          rawContent.startsWith('Subagent [') ||
          raw.toolName === 'exec_command' ||
          raw.toolName === 'write_stdin');
      const isCompactableNotification = raw.role === 'user' && rawContent.startsWith('<task-notification>\n');
      if (isCompactableTool || isCompactableNotification) {
        grossSavedBytes += savedBytes;
        historyCompactionSavedTokens += savedTokens;
        compactedMessages++;
      }
    }

    if (raw.role !== 'tool') continue;
    const call = raw.toolCallId ? callsById.get(raw.toolCallId) : undefined;
    const toolName = raw.toolName ?? call?.name ?? '';
    const failed = TOOL_ERROR_OR_DENIED_RE.test(rawContent);

    if (toolName === 'tool_output') {
      if (!failed && rawContent.startsWith('{') && rawContent.includes('"output_id":')) {
        const firstLine = rawContent.split('\n', 1)[0]!;
        let isMiss = false;
        try {
          const meta: unknown = JSON.parse(firstLine);
          if (meta && typeof meta === 'object' && !Array.isArray(meta) && (meta as {found?: unknown}).found === false) {
            isMiss = true;
          }
        } catch {
          const meta = parseReceiptObject(rawContent);
          if (meta && meta.found === false) isMiss = true;
        }
        if (!isMiss) {
          archiveRetrievals++;
          archiveRetrievedTokens += estimateTextTokens(rawContent);
        }
      }
      continue;
    }

    const isPartialMutation = failed && /"status"\s*:\s*"partial"/.test(rawContent);
    if ((isFileChangeTool(toolName) || toolName === 'lsp_rename') && (!failed || isPartialMutation)) {
      for (const path of changedPathsForMutation(call, rawContent, raw)) {
        writeEpochs.set(path, (writeEpochs.get(path) ?? 0) + 1);
      }
      continue;
    }

    if (toolName === 'read' && !failed) {
      const input =
        call?.input && typeof call.input === 'object' && !Array.isArray(call.input)
          ? (call.input as Record<string, unknown>)
          : undefined;
      if (typeof input?.cursor === 'string' || (typeof input?.column === 'number' && input.column > 1)) continue;
      const rawPath = typeof input?.path === 'string' ? input.path : undefined;
      if (!rawPath) continue;
      const path = normalizeAuditPath(rawPath);
      if (!path) continue;

      const force = input?.force === true;
      const currentEpoch = writeEpochs.get(path) ?? 0;
      const {start, end} = extractReadLineRange(input, rawContent, visContent);
      const lostFullContext =
        isElided ||
        rawContent.startsWith('[pruned earlier ') ||
        visContent.startsWith('[pruned earlier ') ||
        rawContent.includes('[Cosmew context truncation:') ||
        visContent.includes('[Cosmew context truncation:') ||
        rawContent.includes('[… folded ') ||
        visContent.includes('[… folded ') ||
        /\n\n\[(?:Showing lines|Read truncated|\.\.\. truncated)/.test(rawContent);

      const previous = readStates.get(path);
      if (previous && previous.epoch === currentEpoch && previous.elidedOrTruncated && !isElided) {
        const overlapsSeen = previous.seenRanges.some(([prevStart, prevEnd]) => start <= prevEnd && end >= prevStart);
        if (force || overlapsSeen) {
          rereadsAfterCompaction++;
          rereadTokens += estimateTextTokens(rawContent);
        }
      }

      if (!previous || previous.epoch !== currentEpoch) {
        readStates.set(path, {epoch: currentEpoch, elidedOrTruncated: lostFullContext, seenRanges: [[start, end]]});
      } else {
        previous.elidedOrTruncated ||= lostFullContext;
        previous.seenRanges.push([start, end]);
      }
    }
  }

  const grossSavedTokens =
    historyCompactionSavedTokens +
    readElisionSavedTokens +
    outputFoldingSavedTokens +
    prunedSavedTokens +
    truncationSavedTokens;
  const refetchTokens = archiveRetrievedTokens + rereadTokens;
  const netSavedTokens = grossSavedTokens - refetchTokens;

  const hasActivity =
    compactedMessages > 0 ||
    foldedOutputs > 0 ||
    elidedReads > 0 ||
    prunedOutputs > 0 ||
    grossSavedTokens > 0 ||
    archiveRetrievals > 0 ||
    rereadsAfterCompaction > 0;
  if (!hasActivity) {
    return {...EMPTY_TOKEN_OPTIMIZATION_AUDIT, reasons: []};
  }

  const refetches = archiveRetrievals + rereadsAfterCompaction;
  let verdict: TokenOptimizationVerdict = 'healthy';
  if (
    (refetches >= 2 &&
      refetchTokens > 0 &&
      (netSavedTokens < 0 || (grossSavedTokens > 0 && refetchTokens >= Math.ceil(grossSavedTokens * 0.6)))) ||
    (rereadsAfterCompaction >= 2 && (grossSavedTokens === 0 || refetchTokens >= Math.ceil(grossSavedTokens * 0.5)))
  ) {
    verdict = 'over-optimized';
  } else if (
    refetches >= 2 ||
    (refetchTokens > 0 && netSavedTokens < 0) ||
    (refetches >= 1 && grossSavedTokens > 0 && refetchTokens >= Math.ceil(grossSavedTokens * 0.25)) ||
    rereadsAfterCompaction >= 1
  ) {
    verdict = 'watch';
  }

  const reasons: string[] = [];
  if (rereadsAfterCompaction > 0) {
    reasons.push(`${rereadsAfterCompaction} reread(s) after elision/compaction (~${rereadTokens} tokens)`);
  }
  if (archiveRetrievals > 0) {
    reasons.push(`${archiveRetrievals} tool_output archive retrieval(s) (~${archiveRetrievedTokens} tokens)`);
  }
  if (refetchTokens > 0 && netSavedTokens < 0) {
    reasons.push(`Refetch overhead (~${refetchTokens} tokens) exceeded gross savings (~${grossSavedTokens} tokens)`);
  } else if (grossSavedTokens > 0 && refetchTokens >= Math.ceil(grossSavedTokens * 0.25)) {
    const pct = Math.round((refetchTokens / grossSavedTokens) * 100);
    reasons.push(`Refetch consumed ${pct}% of gross optimization savings`);
  }

  return {
    verdict,
    grossSavedTokens,
    grossSavedBytes,
    historyCompactionSavedTokens,
    readElisionSavedTokens,
    outputFoldingSavedTokens,
    prunedSavedTokens,
    truncationSavedTokens,
    compactedMessages,
    foldedOutputs,
    elidedReads,
    prunedOutputs,
    archiveRetrievals,
    archiveRetrievedTokens,
    rereadsAfterCompaction,
    rereadTokens,
    refetchTokens,
    netSavedTokens,
    reasons: reasons.slice(0, 8).map(reason => reason.slice(0, 300)),
  };
}
