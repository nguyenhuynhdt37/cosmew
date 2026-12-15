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
