import {
  isFileChangeTool,
  type Message,
  type RecoveredConversation,
  type ToolCall,
  type ToolResult,
} from '@cosmew/contracts';
import {contextHash} from '../builder';
import {
  commandKey,
  commandText,
  inheritedSequence,
  userRequirementText,
  type Check,
  type Ledger,
  type LedgerMessageSource,
  type LedgerWrite,
  type Requirement,
} from './types';

function checkExcerpt(content: string): string[] {
  const lines = content.split('\n');
  const outputIndex = lines.findIndex(line => /^Output(?: \([^)]*\))?:$/.test(line));
  const output = outputIndex >= 0 ? lines.slice(outputIndex + 1) : lines;
  const firstError = output.findIndex(line => /\b(?:fail(?:ed|ures?)?|error|panic|exception|assertion)\b/i.test(line));
  const picked = new Set<number>();
  for (const start of [0, Math.max(0, output.length - 3), ...(firstError < 0 ? [] : [Math.max(0, firstError - 1)])])
    for (let i = start; i < Math.min(output.length, start + 3); i++) picked.add(i);
  return [...picked]
    .sort((a, b) => a - b)
    .map(i => output[i]!)
    .filter(line => line && !line.startsWith('[tool_output '));
}

function checkFromResult(call: ToolCall, result: ToolResult, seq: number, at: string, command: string): Check {
  const {exitCode} = result;
  return {
    id: seq < 0 ? `check:history:${seq + Number.MAX_SAFE_INTEGER + 1}` : `check:${seq}`,
    seq,
    startedSeq: seq,
    callId: call.id,
    command,
    exitCode,
    status:
      result.status !== 'ok'
        ? 'unknown'
        : typeof exitCode === 'number'
          ? exitCode === 0
            ? 'passed'
            : 'failed'
          : result.sessionId
            ? 'running'
            : 'unknown',
    stale: false,
    resolved: false,
    at,
    digest: result.evidenceDigest ?? contextHash(result.content),
    excerpt: checkExcerpt(result.content),
    outputId: result.evidenceOutputId,
  };
}

export function deriveContinuationLedger(
  recovery: RecoveredConversation,
  through = Infinity,
  delivering: ReadonlySet<string> = new Set(),
): Ledger {
  const requirements = new Map<string, Requirement>();
  const delivered = new Set(recovery.messages);
  const sourced = new Set<Message>();
  const deliveredSeqs = new Set(recovery.messageSources?.flatMap(source => ('seq' in source ? [source.seq] : [])));
  const hasJournalSources = deliveredSeqs.size > 0;
  const inherited = new Map(
    recovery.messageSources?.flatMap(source =>
      'inherited' in source ? [[source.index, source.inherited] as const] : [],
    ),
  );
  const copiedCalls = new Map<string, ToolCall>();
  const checks: Check[] = [];
  const writes: LedgerWrite[] = [];
  const open = new Map<string, Check[]>();
  const running = new Map<string, {call: ToolCall; key: string; check: Check}>();
  let cursor = 0;
  let lastWrite = -Infinity;
  for (const [index, message] of recovery.messages.entries()) {
    for (const call of message.toolCalls ?? []) copiedCalls.set(call.id, call);
    const source = inherited.get(index);
    if (source?.kind !== 'tool-result') continue;
    const call = copiedCalls.get(source.result.callId);
    if (call) observeResult(call, {...source.result, content: message.content}, inheritedSequence(index), source.at);
  }

  for (const turn of recovery.turns) {
    const calls = new Map<string, ToolCall>();
    const intents = new Map<string, number>();
    const results = new Set(
      turn.events.flatMap(({seq, data}) => (seq <= through && data.type === 'tool.result' ? [data.result.callId] : [])),
    );
    for (const {seq, data, at} of turn.events) {
      if (data.type === 'user.accepted' || data.type === 'user.steered') sourced.add(data.message);
      if (seq > through) continue;
      cursor = Math.max(cursor, seq);
      switch (data.type) {
        case 'user.accepted':
        case 'user.steered': {
          if (!userRequirementText(data.message)) break;
          const text = data.message.content;
          const id = `user:${seq}`;
          requirements.set(id, {
            id,
            seq,
            source: data.type,
            text,
            digest: contextHash(text),
            status:
              data.type === 'user.accepted' ||
              delivered.has(data.message) ||
              deliveredSeqs.has(seq) ||
              delivering.has(data.steerId)
                ? 'active'
                : 'needs-confirmation',
          });
          break;
        }
        case 'requirement.superseded': {
          const prior = requirements.get(data.id);
          const next = requirements.get(data.byId);
          if (prior && next?.status !== 'needs-confirmation' && next) {
            prior.status = 'superseded';
            (next.supersedes ??= []).push(prior.id);
          }
          break;
        }
        case 'tool.call':
          calls.set(data.call.id, data.call);
          break;
        case 'tool.intent': {
          intents.set(data.callId, seq);
          if (results.has(data.callId)) break;
          const call = calls.get(data.callId);
          const key = call && commandKey(call);
          if (!call || !key) break;
          // Lần khởi chạy bị gián đoạn không có biên nhận mang kết quả chưa xác định.
          const result = {callId: call.id, name: call.name, status: 'error' as const, content: ''};
          const check = checkFromResult(call, result, seq, at, commandText(call));
          if (turn.state === 'running' || turn.state === 'pending') check.status = 'running';
          checks.push(check);
          track(check, key);
          break;
        }
        case 'tool.result': {
          const {result} = data;
          const call = calls.get(result.callId);
          if (call) observeResult(call, result, seq, at, intents.get(call.id));
          break;
        }
      }
    }
  }
  for (const check of checks) check.stale = check.startedSeq < lastWrite;
  // Các bản sao kiểu cũ và bản fork đã thuộc về hội thoại bền vững cục bộ.
  const legacy = recovery.messages.flatMap((message, index): Requirement[] => {
    const source = inherited.get(index);
    if (sourced.has(message) || source?.kind === 'historical' || !userRequirementText(message)) return [];
    const text = message.content;
    return [
      {
        id: `history:${index + 1}`,
        seq: inheritedSequence(index),
        source: 'history',
        text,
        digest: contextHash(text),
        status: source?.kind === 'user' && source.supersededBy ? 'superseded' : 'active',
      },
    ];
  });
  const all = new Map([...legacy, ...requirements.values()].map(entry => [entry.id, entry]));
  for (const [index, source] of inherited) {
    if (source.kind !== 'user' || !source.supersededBy) continue;
    const replacement = all.get(`history:${source.supersededBy}`);
    if (replacement) (replacement.supersedes ??= []).push(`history:${index + 1}`);
  }
  const messageSources = new Map<number, LedgerMessageSource>();
  for (const source of recovery.messageSources ?? []) {
    const message = recovery.messages[source.index];
    if (!message) continue;
    if ('seq' in source) {
      messageSources.set(source.index, {seq: source.seq, text: message.content});
    } else if (source.inherited.kind === 'historical') {
      messageSources.set(source.index, {historical: true, text: message.content});
    } else if (source.inherited.kind === 'user') {
      messageSources.set(source.index, {seq: inheritedSequence(source.index), text: message.content});
    }
  }
  return {
    requirements: [...all.values()],
    checks,
    writes,
    cursor,
    messageSources,
    deliveredSeqs: hasJournalSources ? deliveredSeqs : undefined,
  };

  function observeResult(call: ToolCall, result: ToolResult, seq: number, at: string, intent?: number): void {
    if (result.status === 'ok' && (isFileChangeTool(result.name) || result.name === 'restore_checkpoint'))
      lastWrite = seq;
    const changed = result.lessonEvidence?.changedPaths;
    if (
      changed?.length ||
      result.lessonEvidence?.unscopedChange ||
      (changed === undefined &&
        result.status === 'ok' &&
        (isFileChangeTool(result.name) || result.name === 'restore_checkpoint'))
    )
      writes.push({seq, paths: changed, unscoped: result.lessonEvidence?.unscopedChange});
    const key = commandKey(call);
    if (key) {
      const check = checkFromResult(call, result, seq, at, commandText(call));
      check.learnedCommand = result.lessonEvidence?.command;
      check.startedSeq = intent ?? seq;
      checks.push(check);
      if (result.sessionId && check.status === 'running') running.set(result.sessionId, {call, key, check});
      track(check, key);
    } else if (call.name === 'write_stdin') {
      const session = (call.input as {session_id?: string})?.session_id;
      const prior = session ? running.get(session) : undefined;
      if (prior && typeof result.exitCode === 'number') {
        const check = checkFromResult(call, result, seq, at, commandText(prior.call));
        check.sessionId = session;
        check.learnedCommand = prior.check.learnedCommand;
        check.startedSeq = prior.check.startedSeq;
        prior.check.resolved = true;
        prior.check.resolvedBy = check.id;
        checks.push(check);
        track(check, prior.key);
        running.delete(session!);
      }
    }
  }

  function track(check: Check, key: string): void {
    const previous = open.get(key) ?? [];
    if (check.status === 'passed') {
      for (const prior of previous)
        if (check.startedSeq > lastWrite && prior.seq < check.startedSeq) {
          prior.resolved = true;
          prior.resolvedBy = check.id;
        }
      open.set(key, [check]);
    } else {
      previous.push(check);
      open.set(key, previous);
    }
  }
}
