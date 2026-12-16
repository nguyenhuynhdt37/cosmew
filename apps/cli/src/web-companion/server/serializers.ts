import type {
  PermissionPromptRequest,
  UserAnswers,
  WorkspaceDiffBase,
  WorkspaceDiffFile,
  WorkspaceDiffReport,
} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';
import {
  MAX_DIFF_CHARS,
  MAX_DIFF_FILES,
  MAX_DIFF_PREVIEW_CHARS,
  MAX_REASONING_SUMMARY_CHARS,
  MAX_SESSION_MESSAGES_BYTES,
  MAX_TOOL_SUMMARY_CHARS,
  type SerializedSessionMessage,
} from './types';

export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + '\n[truncated]';
}

export function serializePermission(req: PermissionPromptRequest) {
  const decisions = req.decisions.filter((d): d is 'once' | 'session' => d === 'once' || d === 'session');
  return {
    approvalId: req.approvalId,
    capability: req.capability,
    action: req.action,
    target: req.target,
    riskLevel: req.riskLevel,
    reason: req.reason.split(' "Always" saves ', 1)[0],
    commandSandbox: req.commandSandbox,
    review: req.review,
    createdAt: req.createdAt,
    expiresAt: req.expiresAt,
    ...(req.diffPreview ? {diffPreview: truncateText(req.diffPreview, MAX_DIFF_PREVIEW_CHARS)} : {}),
    ...(req.subagent ? {subagent: req.subagent} : {}),
    decisions,
    status: req.status,
  };
}

export function boundDiffReport(report: WorkspaceDiffReport): WorkspaceDiffReport {
  const files: WorkspaceDiffFile[] = [];
  let chars = 0;
  let truncated = Boolean(report.truncated);
  for (const file of report.files) {
    if (files.length >= MAX_DIFF_FILES || chars >= MAX_DIFF_CHARS) {
      truncated = true;
      break;
    }
    const keptLines: WorkspaceDiffFile['lines'] = [];
    let fileTruncated = Boolean(file.truncated);
    for (const line of file.lines) {
      if (chars + line.content.length > MAX_DIFF_CHARS) {
        fileTruncated = true;
        truncated = true;
        break;
      }
      chars += line.content.length;
      keptLines.push(line);
    }
    files.push({
      ...file,
      lines: keptLines,
      ...(fileTruncated ? {truncated: true} : {}),
    });
  }
  return {
    ...report,
    ...(truncated ? {truncated: true} : {}),
    files,
  };
}

export function summarizeToolInput(input: unknown): string {
  if (input === undefined || input === null) return '';
  try {
    return truncateText(JSON.stringify(input), 512);
  } catch {
    return '';
  }
}

export async function loadWorkspaceDiff(
  client: FutrynClient,
  requestedBase?: WorkspaceDiffBase,
): Promise<WorkspaceDiffReport> {
  if (requestedBase) return client.refreshWorkspaceDiff({base: requestedBase});
  const primary = await client.refreshWorkspaceDiff({base: 'uncommitted'});
  if (primary.state === 'not-repository' || primary.state === 'git-unavailable') {
    const fallback = await client.refreshWorkspaceDiff({base: 'session'});
    if (fallback.state === 'ready') return fallback;
  }
  return primary;
}

export function normalizeUserAnswers(raw: unknown): UserAnswers | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: UserAnswers = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      const strs = value.filter((item): item is string => typeof item === 'string');
      out[key] = {answers: strs};
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const inner = (value as Record<string, unknown>).answers;
      if (!Array.isArray(inner)) return null;
      const strs = inner.filter((item): item is string => typeof item === 'string');
      out[key] = {answers: strs};
    } else {
      return null;
    }
  }
  return out;
}

export function sanitizeTitle(raw: string, redact: (text: string) => string): string {
  return [
    ...redact(raw)
      .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\s]+/gu, ' ')
      .trim(),
  ]
    .slice(0, 200)
    .join('');
}

export function buildTasksPayload(client: FutrynClient) {
  const sessionId = client.activeSession()?.id ?? null;
  const backgroundTasks = client.backgroundTasks(sessionId ?? undefined);
  const subagents = client.subagents(sessionId ?? undefined).map(agent => ({
    id: agent.id,
    agentType: agent.agentType,
    description: agent.description,
    status: agent.status,
    background: agent.background,
    toolCount: agent.toolCount,
    createdAt: agent.createdAt,
    finishedAt: agent.finishedAt,
    ...(agent.errorCode ? {errorCode: agent.errorCode} : {}),
    summary: truncateText(agent.summary || '', MAX_TOOL_SUMMARY_CHARS),
  }));
  return {sessionId, backgroundTasks, subagents};
}

type SessionRecord = NonNullable<ReturnType<FutrynClient['getSession']>>;
type StoredSourceMessage =
  SessionRecord['messages'][number] | NonNullable<SessionRecord['recovery']>['messages'][number];

function extractMessageMeta(msg: StoredSourceMessage): Pick<SerializedSessionMessage, 'state' | 'revision'> {
  const state: SerializedSessionMessage['state'] =
    'state' in msg && (msg.state === 'pending' || msg.state === 'committed' || msg.state === 'interrupted')
      ? msg.state
      : undefined;
  const revision = 'revision' in msg && typeof msg.revision === 'number' ? msg.revision : undefined;
  return {
    ...(state ? {state} : {}),
    ...(revision !== undefined ? {revision} : {}),
  };
}

function attachToolResultToAssistant(
  combined: SerializedSessionMessage[],
  resultItem: {callId: string; name: string; content: string},
): boolean {
  for (let i = combined.length - 1; i >= 0; i--) {
    const candidate = combined[i]!;
    if (candidate.role === 'assistant' && candidate.toolCalls?.some(c => c.id === resultItem.callId)) {
      candidate.toolResults ??= [];
      candidate.toolResults.push(resultItem);
      return true;
    }
  }
  return false;
}

function collectSessionMessages(sourceMessages: readonly StoredSourceMessage[]): SerializedSessionMessage[] {
  const combined: SerializedSessionMessage[] = [];
  for (const msg of sourceMessages) {
    const meta = extractMessageMeta(msg);
    if (msg.role === 'user') {
      combined.push({role: 'user', content: msg.content, ...meta});
      continue;
    }
    if (msg.role === 'assistant') {
      combined.push({
        role: 'assistant',
        content: msg.content,
        ...meta,
        ...(msg.reasoning ? {reasoning: truncateText(msg.reasoning, MAX_REASONING_SUMMARY_CHARS)} : {}),
        ...(msg.toolCalls?.length
          ? {
              toolCalls: msg.toolCalls.map(call => ({
                id: call.id,
                name: call.name,
                inputPreview: summarizeToolInput(call.input),
              })),
            }
          : {}),
      });
      continue;
    }
    if (msg.role === 'tool') {
      const resultItem = {
        callId: msg.toolCallId ?? '',
        name: msg.toolName ?? 'tool',
        content: truncateText(msg.content, MAX_TOOL_SUMMARY_CHARS),
      };
      if (!attachToolResultToAssistant(combined, resultItem)) {
        combined.push({
          role: 'tool',
          content: resultItem.content,
          toolCallId: resultItem.callId,
          toolName: resultItem.name,
          ...meta,
        });
      }
    }
  }
  return combined;
}

/** Áp đặt giới hạn phản hồi 512 KiB, ưu tiên giữ lại các tin nhắn mới nhất. */
function boundSessionMessages(combined: readonly SerializedSessionMessage[]): {
  messages: SerializedSessionMessage[];
  truncated: boolean;
} {
  let totalBytes = 0;
  let truncated = false;
  const keptReversed: SerializedSessionMessage[] = [];
  for (let i = combined.length - 1; i >= 0; i--) {
    const item = combined[i]!;
    const size = Buffer.byteLength(JSON.stringify(item), 'utf8');
    if (totalBytes + size > MAX_SESSION_MESSAGES_BYTES) {
      truncated = true;
      if (keptReversed.length === 0) {
        const budgetChars = Math.max(1024, Math.floor((MAX_SESSION_MESSAGES_BYTES - 8192) / 2));
        keptReversed.push({
          role: item.role,
          content: truncateText(item.content, budgetChars),
          ...(item.state ? {state: item.state} : {}),
          ...(item.revision !== undefined ? {revision: item.revision} : {}),
          ...(item.reasoning ? {reasoning: truncateText(item.reasoning, Math.min(4096, budgetChars))} : {}),
          ...(item.toolCalls ? {toolCalls: item.toolCalls.slice(0, 16)} : {}),
          ...(item.toolResults ? {toolResults: item.toolResults.slice(0, 16)} : {}),
          ...(item.toolCallId ? {toolCallId: item.toolCallId} : {}),
          ...(item.toolName ? {toolName: item.toolName} : {}),
        });
      }
      break;
    }
    totalBytes += size;
    keptReversed.push(item);
  }
  return {messages: keptReversed.reverse(), truncated};
}

export function serializeSessionMessages(record: SessionRecord): {
  messages: SerializedSessionMessage[];
  truncated: boolean;
} {
  const sourceMessages = record.messages.length ? record.messages : (record.recovery?.messages ?? []);
  return boundSessionMessages(collectSessionMessages(sourceMessages));
}
