import type {ToolCall} from '../core/primitives';
import type {Message} from '../models/messages';
import {
  EMPTY_TOKEN_OPTIMIZATION_AUDIT,
  type TokenOptimizationAudit,
  type TokenOptimizationVerdict,
} from '../telemetry/context-budget';
import {estimateTextTokens} from '../telemetry/prompt-estimate';
import {isFileChangeTool} from '../tools/tools';
import {
  changedPathsForMutation,
  extractReadLineRange,
  isElidedReadText,
  normalizeAuditPath,
  parseReceiptObject,
} from './audit-extractors';
import {compactModelVisibleHistory} from './receipt-compaction';

const PRUNED_OUTPUT_RE = /^\[pruned earlier [^\]]+? output \(~(\d+) tokens\);/;
const FOLDED_RENDERED_BYTES_RE = /\[… folded (\d+) rendered bytes/g;
const FOLDED_LINES_RE = /\[… folded (\d+) (?:repeated|routine|middle) lines[^\]]*?…\]/g;
const TOOL_ERROR_OR_DENIED_RE = /^\[(?:error|denied)\b/i;
const PARTIAL_READ_FOOTER_RE = /\n\n\[(?:Showing lines|Read truncated|\.\.\. truncated)/;

interface AuditCounters {
  grossSavedBytes: number;
  historyCompactionSavedTokens: number;
  readElisionSavedTokens: number;
  outputFoldingSavedTokens: number;
  prunedSavedTokens: number;
  truncationSavedTokens: number;
  compactedMessages: number;
  foldedOutputs: number;
  elidedReads: number;
  prunedOutputs: number;
  archiveRetrievals: number;
  archiveRetrievedTokens: number;
  rereadsAfterCompaction: number;
  rereadTokens: number;
}

interface ReadEpochState {
  epoch: number;
  elidedOrTruncated: boolean;
  seenRanges: Array<[number, number]>;
}

function collectFoldSavings(rawContent: string, visContent: string, counters: AuditCounters): void {
  const hasFoldMarker =
    visContent.includes('[Folding: ') ||
    visContent.includes('[… folded ') ||
    rawContent.includes('[Folding: ') ||
    rawContent.includes('[… folded ');
  if (!hasFoldMarker) return;

  counters.foldedOutputs++;
  const foldText = visContent.includes('[… folded ') ? visContent : rawContent;
  for (const match of foldText.matchAll(FOLDED_RENDERED_BYTES_RE)) {
    const foldedBytes = Number(match[1]);
    if (Number.isSafeInteger(foldedBytes) && foldedBytes > 0) {
      counters.grossSavedBytes += foldedBytes;
      counters.outputFoldingSavedTokens += Math.round(foldedBytes / 3);
    }
  }
  for (const match of foldText.matchAll(FOLDED_LINES_RE)) {
    const lineCount = Number(match[1]);
    if (!Number.isSafeInteger(lineCount) || lineCount <= 0) continue;
    const foldedBytes = Math.max(0, lineCount * 36 - Buffer.byteLength(match[0], 'utf8'));
    if (foldedBytes > 0) {
      counters.grossSavedBytes += foldedBytes;
      counters.outputFoldingSavedTokens += Math.round(foldedBytes / 3);
    }
  }
}

function isCompactableMessage(raw: Message, rawContent: string): boolean {
  if (raw.role === 'user') return rawContent.startsWith('<task-notification>\n');
  if (raw.role !== 'tool') return false;
  return (
    isFileChangeTool(raw.toolName ?? '') ||
    raw.toolName === 'agent' ||
    rawContent.startsWith('Subagent [') ||
    raw.toolName === 'exec_command' ||
    raw.toolName === 'write_stdin'
  );
}

function classifyMessageSavings(raw: Message, vis: Message, counters: AuditCounters): boolean {
  const rawContent = raw.content;
  const visContent = vis.content;
  const sameContent = rawContent === visContent;
  const savedBytes = sameContent
    ? 0
    : Math.max(0, Buffer.byteLength(rawContent, 'utf8') - Buffer.byteLength(visContent, 'utf8'));
  const savedTokens = sameContent ? 0 : Math.max(0, estimateTextTokens(rawContent) - estimateTextTokens(visContent));

  collectFoldSavings(rawContent, visContent, counters);

  const prunedMatch = PRUNED_OUTPUT_RE.exec(visContent);
  const isTruncated = visContent.includes('[Cosmew context truncation:');
  const isElided =
    raw.role === 'tool' && raw.toolName === 'read' && (isElidedReadText(rawContent) || isElidedReadText(visContent));

  if (prunedMatch) {
    counters.prunedOutputs++;
    if (savedBytes > 0) {
      counters.grossSavedBytes += savedBytes;
      counters.prunedSavedTokens += savedTokens;
    } else {
      const approxTokens = Number(prunedMatch[1]);
      if (Number.isFinite(approxTokens) && approxTokens > 0) {
        counters.prunedSavedTokens += Math.max(0, approxTokens - estimateTextTokens(visContent));
      }
    }
  } else if (isTruncated) {
    if (savedBytes > 0) {
      counters.grossSavedBytes += savedBytes;
      counters.truncationSavedTokens += savedTokens;
    }
  } else if (isElided) {
    counters.elidedReads++;
    if (savedBytes > 0) {
      counters.grossSavedBytes += savedBytes;
      counters.readElisionSavedTokens += savedTokens;
    }
  } else if (savedBytes > 0 && isCompactableMessage(raw, rawContent)) {
    counters.grossSavedBytes += savedBytes;
    counters.historyCompactionSavedTokens += savedTokens;
    counters.compactedMessages++;
  }
  return isElided;
}

function isArchiveRetrievalHit(rawContent: string): boolean {
  if (!rawContent.startsWith('{') || !rawContent.includes('"output_id":')) return false;
  const firstLine = rawContent.split('\n', 1)[0]!;
  try {
    const meta: unknown = JSON.parse(firstLine);
    if (meta && typeof meta === 'object' && !Array.isArray(meta) && (meta as {found?: unknown}).found === false) {
      return false;
    }
  } catch {
    const meta = parseReceiptObject(rawContent);
    if (meta && meta.found === false) return false;
  }
  return true;
}

function trackReadRefetch(
  call: ToolCall | undefined,
  rawContent: string,
  visContent: string,
  isElided: boolean,
  writeEpochs: ReadonlyMap<string, number>,
  readStates: Map<string, ReadEpochState>,
  counters: AuditCounters,
): void {
  const input =
    call?.input && typeof call.input === 'object' && !Array.isArray(call.input)
      ? (call.input as Record<string, unknown>)
      : undefined;
  if (typeof input?.cursor === 'string' || (typeof input?.column === 'number' && input.column > 1)) return;
  const rawPath = typeof input?.path === 'string' ? input.path : undefined;
  const path = rawPath ? normalizeAuditPath(rawPath) : undefined;
  if (!path) return;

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
    PARTIAL_READ_FOOTER_RE.test(rawContent);

  const previous = readStates.get(path);
  if (previous && previous.epoch === currentEpoch && previous.elidedOrTruncated && !isElided) {
    const overlapsSeen = previous.seenRanges.some(([prevStart, prevEnd]) => start <= prevEnd && end >= prevStart);
    if (force || overlapsSeen) {
      counters.rereadsAfterCompaction++;
      counters.rereadTokens += estimateTextTokens(rawContent);
    }
  }

  if (!previous || previous.epoch !== currentEpoch) {
    readStates.set(path, {epoch: currentEpoch, elidedOrTruncated: lostFullContext, seenRanges: [[start, end]]});
  } else {
    previous.elidedOrTruncated ||= lostFullContext;
    previous.seenRanges.push([start, end]);
  }
}

function computeAuditVerdict(
  counters: AuditCounters,
  grossSavedTokens: number,
  refetchTokens: number,
  netSavedTokens: number,
): {verdict: TokenOptimizationVerdict; reasons: string[]} {
  const refetches = counters.archiveRetrievals + counters.rereadsAfterCompaction;
  let verdict: TokenOptimizationVerdict = 'healthy';
  if (
    (refetches >= 2 &&
      refetchTokens > 0 &&
      (netSavedTokens < 0 || (grossSavedTokens > 0 && refetchTokens >= Math.ceil(grossSavedTokens * 0.6)))) ||
    (counters.rereadsAfterCompaction >= 2 &&
      (grossSavedTokens === 0 || refetchTokens >= Math.ceil(grossSavedTokens * 0.5)))
  ) {
    verdict = 'over-optimized';
  } else if (
    refetches >= 2 ||
    (refetchTokens > 0 && netSavedTokens < 0) ||
    (refetches >= 1 && grossSavedTokens > 0 && refetchTokens >= Math.ceil(grossSavedTokens * 0.25)) ||
    counters.rereadsAfterCompaction >= 1
  ) {
    verdict = 'watch';
  }

  const reasons: string[] = [];
  if (counters.rereadsAfterCompaction > 0) {
    reasons.push(
      `${counters.rereadsAfterCompaction} reread(s) after elision/compaction (~${counters.rereadTokens} tokens)`,
    );
  }
  if (counters.archiveRetrievals > 0) {
    reasons.push(
      `${counters.archiveRetrievals} tool_output archive retrieval(s) (~${counters.archiveRetrievedTokens} tokens)`,
    );
  }
  if (refetchTokens > 0 && netSavedTokens < 0) {
    reasons.push(`Refetch overhead (~${refetchTokens} tokens) exceeded gross savings (~${grossSavedTokens} tokens)`);
  } else if (grossSavedTokens > 0 && refetchTokens >= Math.ceil(grossSavedTokens * 0.25)) {
    const pct = Math.round((refetchTokens / grossSavedTokens) * 100);
    reasons.push(`Refetch consumed ${pct}% of gross optimization savings`);
  }

  return {verdict, reasons: reasons.slice(0, 8).map(reason => reason.slice(0, 300))};
}

/**
 * Kiểm toán lượng token tiết kiệm model thấy được so với tín hiệu phản tác dụng nạp lại
 * (truy xuất kho `tool_output` và đọc lại sau compaction/elision) trên lịch sử session.
 */
export function auditTokenOptimization(
  messages: readonly Message[],
  modelVisible?: readonly Message[],
): TokenOptimizationAudit {
  if (!messages.length) return {...EMPTY_TOKEN_OPTIMIZATION_AUDIT, reasons: []};
  const effectiveVisible = modelVisible ?? compactModelVisibleHistory(messages);

  const counters: AuditCounters = {
    grossSavedBytes: 0,
    historyCompactionSavedTokens: 0,
    readElisionSavedTokens: 0,
    outputFoldingSavedTokens: 0,
    prunedSavedTokens: 0,
    truncationSavedTokens: 0,
    compactedMessages: 0,
    foldedOutputs: 0,
    elidedReads: 0,
    prunedOutputs: 0,
    archiveRetrievals: 0,
    archiveRetrievedTokens: 0,
    rereadsAfterCompaction: 0,
    rereadTokens: 0,
  };

  const callsById = new Map<string, ToolCall>();
  const writeEpochs = new Map<string, number>();
  const readStates = new Map<string, ReadEpochState>();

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

    const isElided = classifyMessageSavings(raw, vis, counters);
    if (raw.role !== 'tool') continue;

    const call = raw.toolCallId ? callsById.get(raw.toolCallId) : undefined;
    const toolName = raw.toolName ?? call?.name ?? '';
    const failed = TOOL_ERROR_OR_DENIED_RE.test(raw.content);

    if (toolName === 'tool_output') {
      if (!failed && isArchiveRetrievalHit(raw.content)) {
        counters.archiveRetrievals++;
        counters.archiveRetrievedTokens += estimateTextTokens(raw.content);
      }
      continue;
    }

    const isPartialMutation = failed && /"status"\s*:\s*"partial"/.test(raw.content);
    if ((isFileChangeTool(toolName) || toolName === 'lsp_rename') && (!failed || isPartialMutation)) {
      for (const path of changedPathsForMutation(call, raw.content, raw)) {
        writeEpochs.set(path, (writeEpochs.get(path) ?? 0) + 1);
      }
      continue;
    }

    if (toolName === 'read' && !failed) {
      trackReadRefetch(call, raw.content, vis.content, isElided, writeEpochs, readStates, counters);
    }
  }

  const grossSavedTokens =
    counters.historyCompactionSavedTokens +
    counters.readElisionSavedTokens +
    counters.outputFoldingSavedTokens +
    counters.prunedSavedTokens +
    counters.truncationSavedTokens;
  const refetchTokens = counters.archiveRetrievedTokens + counters.rereadTokens;
  const netSavedTokens = grossSavedTokens - refetchTokens;

  const hasActivity =
    counters.compactedMessages > 0 ||
    counters.foldedOutputs > 0 ||
    counters.elidedReads > 0 ||
    counters.prunedOutputs > 0 ||
    grossSavedTokens > 0 ||
    counters.archiveRetrievals > 0 ||
    counters.rereadsAfterCompaction > 0;
  if (!hasActivity) {
    return {...EMPTY_TOKEN_OPTIMIZATION_AUDIT, reasons: []};
  }

  const {verdict, reasons} = computeAuditVerdict(counters, grossSavedTokens, refetchTokens, netSavedTokens);
  return {
    verdict,
    grossSavedTokens,
    ...counters,
    refetchTokens,
    netSavedTokens,
    reasons,
  };
}
