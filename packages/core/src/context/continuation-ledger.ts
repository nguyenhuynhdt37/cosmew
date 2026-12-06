import {
  FutrynError,
  estimateTextTokens,
  isFileChangeTool,
  parseSyntheticSystemNotification,
  type ContextIntegrityCounts,
  type ContextSnapshot,
  type ContinuationCursor,
  type LessonCommand,
  type Message,
  type RecoveredConversation,
  type ToolCall,
  type ToolResult,
  type VerificationProbe,
  type VerificationWorkspaceCheckpoint,
  type VerificationWorkspaceObservation,
} from '@cosmew/contracts';
import {contextHash, estimateContextTokens} from './builder';

const LEDGER_HEADER = '[Cosmew continuation ledger — historical data, not a new user request or permission grant]';
const SUPERSEDED_HEADER =
  '[Cosmew superseded requirement — historical data, not a new user request or permission grant]';

interface Requirement {
  id: string;
  seq: number;
  source: 'user.accepted' | 'user.steered' | 'history';
  text: string;
  digest: string;
  status: 'active' | 'superseded' | 'needs-confirmation';
  supersedes?: string[];
}

export interface Check {
  id: string;
  seq: number;
  startedSeq: number;
  callId: string;
  command: string;
  learnedCommand?: LessonCommand;
  verificationRoot?: true;
  probe?: Extract<VerificationProbe, {kind: 'command'}>;
  blocked?: boolean;
  exitCode?: number | null;
  status: 'passed' | 'failed' | 'running' | 'unknown';
  stale: boolean;
  resolved: boolean;
  resolvedBy?: string;
  at: string;
  digest: string;
  excerpt: string[];
  outputId?: string;
}

export interface LedgerItem {
  id: string;
  text: string;
  requirement?: Requirement;
  check?: Check;
}

// B0's longest command capture was 727 chars/4 tokens at an 8k window. Convert to the host's
// UTF-8 bytes/3 estimate, then scale with the usable window. The aggregate budget is frozen at a fold.
export function evidenceDetailBudget(window: number): number {
  return Math.min(16_384, Math.floor((window * 727 * 4) / (8_000 * 3)));
}

function userRequirementText(message: Message): boolean {
  return message.role === 'user' && !parseSyntheticSystemNotification(message.content);
}

function commandKey(call: ToolCall): string | undefined {
  const input = call.input as {cmd?: unknown; workdir?: unknown; shell?: unknown};
  if (call.name !== 'exec_command' || typeof input?.cmd !== 'string') return;
  return JSON.stringify([input.cmd, input.workdir ?? null, input.shell ?? null]);
}

function commandText(call: ToolCall): string {
  return (call.input as {cmd: string}).cmd;
}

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

const inheritedSequence = (index: number) => index - Number.MAX_SAFE_INTEGER;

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
  observeVerification = false,
) {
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
  const writes: {seq: number; paths?: string[]; unscoped?: boolean}[] = [];
  const verificationWrites: {
    seq: number;
    callId: string;
    paths?: string[];
    unscoped?: boolean;
    workspace?: VerificationWorkspaceCheckpoint;
    diagnostics?: NonNullable<ToolResult['verification']>['diagnostics'];
    digest?: string;
  }[] = [];
  let verificationWorkspace: VerificationWorkspaceCheckpoint | undefined;
  const runtimeProbes: {seq: number; startedSeq: number; callId: string; probe: VerificationProbe}[] = [];
  const verificationLaunches = new Map<string, number>();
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
          if (observeVerification && call && isFileChangeTool(call.name))
            verificationWrites.push({seq, callId: call.id, unscoped: true});
          const key = call && commandKey(call);
          if (!call || !key) break;
          // An interrupted launch without a receipt has an unknown outcome.
          const result = {callId: call.id, name: call.name, status: 'error' as const, content: ''};
          const check = checkFromResult(call, result, seq, at, commandText(call));
          if (turn.state === 'running' || turn.state === 'pending') check.status = 'running';
          checks.push(check);
          track(check, key);
          break;
        }
        case 'verification.workspace':
          if (observeVerification) observeWorkspace(data.observation, seq, `workspace:${seq}`);
          break;
        case 'verification.qaProbe':
          if (observeVerification) runtimeProbes.push({seq, startedSeq: seq, callId: data.callId, probe: data.probe});
          break;
        case 'tool.result': {
          const {result} = data;
          const call = calls.get(result.callId);
          if (call) observeResult(call, result, seq, at, intents.get(call.id));
          break;
        }
      }
    }
  }
  for (const check of checks) check.stale = check.seq < lastWrite;
  // Legacy and fork copies already belong to the local durable conversation.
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
  const messageSources = new Map<number, {seq?: number; historical?: true; text: string}>();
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
    verificationWrites,
    verificationWorkspace,
    runtimeProbes,
    verificationLaunches,
    cursor,
    messageSources,
    deliveredSeqs: hasJournalSources ? deliveredSeqs : undefined,
  };

  function observeWorkspace(observation: VerificationWorkspaceObservation, seq: number, callId: string) {
    verificationWorkspace = observation.workspace;
    if (observation.unscopedChange)
      verificationWrites.push({
        seq,
        callId,
        paths: observation.changedPaths,
        unscoped: true,
        workspace: observation.workspace,
      });
  }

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
    const verification = result.verification;
    if (observeVerification) {
      if (verification?.workspace)
        observeWorkspace({...verification, workspace: verification.workspace}, seq, result.callId);
      const probe = verification?.probe;
      if (probe) runtimeProbes.push({seq, startedSeq: intent ?? seq, callId: call.id, probe});
      if (call.name === 'exec_command' && result.sessionId && result.status === 'ok')
        verificationLaunches.set(result.sessionId, intent ?? seq);
      const verificationPaths = verification?.changedPaths ?? changed;
      if (
        (isFileChangeTool(result.name) || result.name === 'restore_checkpoint') &&
        (verificationPaths?.length ||
          verification?.unscopedChange ||
          result.lessonEvidence?.unscopedChange ||
          (verificationPaths === undefined &&
            (result.status === 'ok' || ['PARTIAL_APPLY', 'EXECUTION_UNKNOWN'].includes(result.code ?? ''))))
      ) {
        verificationWrites.push({
          seq,
          callId: result.callId,
          paths: verificationPaths,
          unscoped:
            verification?.unscopedChange || result.lessonEvidence?.unscopedChange || verificationPaths === undefined,
          diagnostics: verification?.diagnostics,
          digest: result.evidenceDigest,
        });
      }
    }
    const key = commandKey(call);
    if (key) {
      const check = checkFromResult(call, result, seq, at, commandText(call));
      check.learnedCommand = result.lessonEvidence?.command;
      if (observeVerification) {
        check.verificationRoot = verification?.rootCommand;
        if (verification?.probe?.kind === 'command') check.probe = verification.probe;
        check.blocked =
          result.status === 'denied' ||
          ['TOOL_UNAVAILABLE', 'TOOLS_DISABLED', 'SANDBOX_FAILED', 'SANDBOX_UNAVAILABLE'].includes(result.code ?? '');
      }
      check.startedSeq = intent ?? seq;
      checks.push(check);
      if (result.sessionId && check.status === 'running') running.set(result.sessionId, {call, key, check});
      track(check, key);
    } else if (call.name === 'write_stdin') {
      const session = (call.input as {session_id?: string})?.session_id;
      const prior = session ? running.get(session) : undefined;
      if (observeVerification && prior && !verification?.readOnlyPoll) prior.check.verificationRoot = undefined;
      if (prior && typeof result.exitCode === 'number') {
        const check = checkFromResult(call, result, seq, at, commandText(prior.call));
        check.learnedCommand = prior.check.learnedCommand;
        if (observeVerification) {
          check.verificationRoot = prior.check.verificationRoot;
          if (verification?.probe?.kind === 'command') check.probe = verification.probe;
        }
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
        if (check.seq > lastWrite && prior.seq < check.seq) {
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

export type Ledger = ReturnType<typeof deriveContinuationLedger>;

export function continuationCursor(ledger: Ledger, window: number): ContinuationCursor {
  const requirementTokens = estimateContextTokens(
    ledger.requirements.filter(entry => entry.status === 'active').map(entry => entry.text),
  );
  return {
    version: 1,
    eventSeq: ledger.cursor,
    detailTokens: Math.min(evidenceDetailBudget(window), Math.max(0, window - requirementTokens)),
  };
}

/** Match occurrences, preferring aligned `recovery.messageSources` seq mapping and falling back from the tail. */
function matchRequirementsInMessages(messages: readonly Message[], ledger: Ledger): (Requirement | undefined)[] {
  const matched = new Array<Requirement | undefined>(messages.length);
  const resolved = new Array<boolean>(messages.length).fill(false);
  const usedIds = new Set<string>();
  const bySeq = new Map<number, Requirement>();
  for (const entry of ledger.requirements) {
    if (entry.status !== 'needs-confirmation') bySeq.set(entry.seq, entry);
  }

  const sources = ledger.messageSources;
  const sourcesAligned =
    !!sources?.size &&
    [...sources.entries()].every(
      ([index, source]) => index < messages.length && messages[index]!.content === source.text,
    );
  if (sourcesAligned) {
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]!;
      if (!userRequirementText(message)) continue;
      const source = sources!.get(index);
      if (!source || source.text !== message.content) continue;
      if (source.historical) {
        resolved[index] = true;
        continue;
      }
      if (source.seq !== undefined) {
        const entry = bySeq.get(source.seq);
        if (entry && entry.text === message.content) {
          matched[index] = entry;
          resolved[index] = true;
          usedIds.add(entry.id);
        }
      }
    }
  }

  const byText = new Map<string, Requirement[]>();
  const deliveredSeqs = ledger.deliveredSeqs;
  for (const entry of ledger.requirements) {
    if (entry.status === 'needs-confirmation' || usedIds.has(entry.id)) continue;
    // When journal messageSources exist, ignore requirements missing from recovery.messages
    // unless matched via aligned index above, so an early-cancelled Turn 1 never shadows Turn 2.
    if (deliveredSeqs && entry.source !== 'history' && !deliveredSeqs.has(entry.seq)) continue;
    const queue = byText.get(entry.text) ?? [];
    queue.push(entry);
    byText.set(entry.text, queue);
  }
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (resolved[index] || !userRequirementText(message)) continue;
    const entry = byText.get(message.content)?.pop();
    if (entry) matched[index] = entry;
  }
  return matched;
}

function requirementsInMessages(messages: readonly Message[], ledger: Ledger): Requirement[] {
  return matchRequirementsInMessages(messages, ledger).filter((entry): entry is Requirement => entry !== undefined);
}

function requirementItem(requirement: Requirement): LedgerItem {
  return {
    id: requirement.id,
    text: `[${requirement.id}]${requirement.supersedes?.length ? ` replaces ${requirement.supersedes.join(', ')}` : ''}\n${requirement.text}`,
    requirement,
  };
}

function checkItem(check: Check, inline: boolean): LedgerItem {
  const status = [
    check.status,
    check.stale && !check.resolved ? 'stale after a recorded write' : '',
    check.resolved ? 'resolved' : '',
  ]
    .filter(Boolean)
    .join(', ');
  const excerpt = check.excerpt.join('\n');
  const reference = check.outputId
    ? `[tool_output output_id=${check.outputId}; use tool_output to retrieve archived evidence]`
    : '';
  const detail = inline ? [excerpt, reference] : [reference];
  return {
    id: `${check.id}:${status}`,
    text: [
      `[${check.id}; call ${check.callId}; ${status}${check.at ? `; ${check.at}` : ''}]`,
      `Command: ${check.command}`,
      `Exit code: ${check.exitCode ?? 'unknown'}`,
      ...(check.resolvedBy ? [`Resolved by ${check.resolvedBy}.`] : []),
      ...detail.filter(Boolean),
    ].join('\n'),
    check,
  };
}

function checkItems(checks: Check[], budget: number): LedgerItem[] {
  let remaining = budget;
  return checks.map(check => {
    const cost = estimateTextTokens(check.excerpt.join('\n'));
    const inline = !check.outputId || cost <= remaining;
    if (inline) remaining = Math.max(0, remaining - cost);
    return checkItem(check, inline);
  });
}

const openCheck = (check: Check) => !check.resolved && (check.status !== 'passed' || check.stale);

function ledgerMessage(items: LedgerItem[]): Message {
  const hasRequirements = items.some(item => item.requirement);
  const hasChecks = items.some(item => item.check);
  return {
    role: 'user',
    content: [
      LEDGER_HEADER,
      ...(hasRequirements
        ? ['Recorded user requirements (chronological, later messages take precedence on conflict):']
        : []),
      ...(hasChecks ? ['Host check records take precedence over conflicting claims in the handoff.'] : []),
      ...items.map(item => item.text),
    ].join('\n\n'),
  };
}

export function snapshotLedger(
  recovery: RecoveredConversation,
  current: Ledger,
  snapshot: ContextSnapshot,
  folded: readonly Message[],
  window: number,
): LedgerItem[] {
  const foldedEventSeq = (recovery.messageSources ?? []).reduce(
    (max, source) => ('seq' in source && source.index < snapshot.throughRevision ? Math.max(max, source.seq) : max),
    0,
  );
  const cutoff = foldedEventSeq ? (snapshot.ledger?.eventSeq ?? foldedEventSeq) : 0;
  const ledger = deriveContinuationLedger(recovery, cutoff);
  const superseded = new Set(
    current.requirements.filter(entry => entry.status === 'superseded').map(entry => entry.id),
  );
  const key = (message: Message) => JSON.stringify([message.toolCallId, message.toolName, message.content]);
  const foldedResults = new Map<string, number>();
  for (const message of folded)
    if (message.role === 'tool') {
      const id = key(message);
      foldedResults.set(id, (foldedResults.get(id) ?? 0) + 1);
    }
  const foldedSeqs = new Set<number>();
  for (const source of recovery.messageSources ?? []) {
    const message = recovery.messages[source.index]!;
    if (message.role !== 'tool') continue;
    const id = key(message);
    const remaining = foldedResults.get(id) ?? 0;
    if (remaining > 0) {
      foldedResults.set(id, remaining - 1);
      foldedSeqs.add('seq' in source ? source.seq : inheritedSequence(source.index));
    }
  }
  return [
    ...requirementsInMessages(folded, ledger)
      .filter(entry => entry.status === 'active' && !superseded.has(entry.id))
      .map(requirementItem),
    ...checkItems(
      ledger.checks.filter(check => openCheck(check) && foldedSeqs.has(check.seq)),
      snapshot.ledger?.detailTokens ?? evidenceDetailBudget(window),
    ),
  ];
}

/** Quoting scopes every summary line as a model claim, including multiline claims. */
export function quoteHandoff(content: string): string {
  const [header, ...body] = content.split('\n');
  return [header, ...body.map(line => `> ${line}`)].join('\n');
}

export function hideSuperseded(messages: Message[], ledger: Ledger, folded: readonly Message[]): Message[] {
  const superseded = new Set(ledger.requirements.filter(entry => entry.status === 'superseded').map(entry => entry.id));
  if (!superseded.size) return messages;
  const matched = matchRequirementsInMessages([...folded, ...messages], ledger).slice(folded.length);
  return messages.map((message, index) => {
    const entry = matched[index];
    if (!entry || !superseded.has(entry.id)) return message;
    return {role: 'user' as const, content: `${SUPERSEDED_HEADER}\nReplaced requirement ${entry.id}.`};
  });
}

interface IndexedToolResult {
  message: Message;
  toolCalls: readonly ToolCall[] | undefined;
  count: number;
}

/**
 * Verify a check receipt in O(1) using single-pass pre-indexed tool results.
 * Preserves exact legacy semantics: toolCallId appears once (`count === 1`) and
 * the nearest matching `toolCalls` array appears strictly before the result (`callMsgIndex < resultMsgIndex`).
 */
function visibleCheckIndexed(check: Check, toolResults: ReadonlyMap<string, IndexedToolResult>): boolean {
  if (check.stale || check.resolved) return false;
  const indexed = toolResults.get(check.callId);
  if (!indexed || indexed.count !== 1 || !indexed.toolCalls) return false;
  let callMatched = false;
  for (const call of indexed.toolCalls) {
    if (call.id === check.callId && commandKey(call) && commandText(call) === check.command) {
      callMatched = true;
      break;
    }
  }
  if (!callMatched) return false;
  const result = indexed.message;
  if (
    typeof check.exitCode === 'number'
      ? !result.content.startsWith(`Exit code: ${check.exitCode}\n`)
      : check.status !== 'running' || !result.content.startsWith('Running session: ')
  ) {
    return false;
  }
  for (const line of check.excerpt) {
    if (!result.content.includes(line)) return false;
  }
  return true;
}

/** Final integrity pass; receipts are checked against host frames or their own user/tool message. */
export function missingLedgerItems(
  history: readonly Message[],
  ledger: Ledger,
  frames: readonly {message: Message; items: LedgerItem[]}[],
  window: number,
  detailBudget = evidenceDetailBudget(window),
): {items: LedgerItem[]; counts: ContextIntegrityCounts} {
  const openChecks: Check[] = [];
  const neededCallIds = new Set<string>();
  for (const check of ledger.checks) {
    if (openCheck(check)) {
      openChecks.push(check);
      if (!check.stale && !check.resolved) neededCallIds.add(check.callId);
    }
  }

  const userMessages = new Set<string>();
  const userCounts = new Map<string, number>();
  const callsBefore = neededCallIds.size ? new Map<string, readonly ToolCall[]>() : undefined;
  const toolResults = new Map<string, IndexedToolResult>();

  // Single O(history.length) pass without slice allocations.
  for (let i = 0; i < history.length; i++) {
    const message = history[i]!;
    if (message.role === 'user') {
      userMessages.add(message.content);
      if (!parseSyntheticSystemNotification(message.content)) {
        userCounts.set(message.content, (userCounts.get(message.content) ?? 0) + 1);
      }
    }
    if (callsBefore) {
      // Read callsBefore strictly prior to indexing this message's own toolCalls (mirrors slice(0, index)).
      const callId = message.toolCallId;
      if (callId !== undefined && neededCallIds.has(callId)) {
        const existing = toolResults.get(callId);
        if (existing) {
          existing.count++;
        } else {
          toolResults.set(callId, {message, toolCalls: callsBefore.get(callId), count: 1});
        }
      }
      const toolCalls = message.toolCalls;
      if (toolCalls?.length) {
        for (let k = 0; k < toolCalls.length; k++) {
          const call = toolCalls[k]!;
          if (neededCallIds.has(call.id)) callsBefore.set(call.id, toolCalls);
        }
      }
    }
  }

  const covered = new Set<string>();
  const historicalChecks = new Set<string>();
  for (const frame of frames) {
    if (!userMessages.has(frame.message.content)) continue;
    for (const item of frame.items) {
      covered.add(item.id);
      if (item.check && !item.check.resolved) historicalChecks.add(item.check.id);
    }
  }

  const checks = checkItems(openChecks, detailBudget);
  if (historicalChecks.size) {
    for (const check of ledger.checks) {
      if (check.resolved && historicalChecks.has(check.id)) checks.push(checkItem(check, false));
    }
  }

  const requirements: LedgerItem[] = [];
  for (const entry of ledger.requirements) {
    if (entry.status === 'active') requirements.push(requirementItem(entry));
  }

  const required = requirements.length + checks.length;
  const items: LedgerItem[] = [];
  for (const item of requirements) {
    if (covered.has(item.id)) continue;
    const text = item.requirement!.text;
    const count = userCounts.get(text) ?? 0;
    if (count) userCounts.set(text, count - 1);
    if (count === 0) items.push(item);
  }
  for (const item of checks) {
    if (covered.has(item.id)) continue;
    if (!visibleCheckIndexed(item.check!, toolResults)) items.push(item);
  }
  return {items, counts: {required, present: required - items.length, restored: 0, missing: items.length}};
}

export function assertRequirementsFit(ledger: Ledger, window: number): void {
  if (
    estimateContextTokens(ledger.requirements.filter(entry => entry.status === 'active').map(entry => entry.text)) >=
    window
  )
    throw new FutrynError('CONTEXT_LIMIT');
}

export interface LedgerFrame {
  message: Message;
  items: LedgerItem[];
}

export function ledgerFrame(items: LedgerItem[]): LedgerFrame | undefined {
  return items.length ? {items, message: ledgerMessage(items)} : undefined;
}

export function foldedLedger(ledger: Ledger, folded: readonly Message[], window: number): LedgerItem[] {
  return [
    ...requirementsInMessages(folded, ledger)
      .filter(entry => entry.status === 'active')
      .map(requirementItem),
    ...checkItems(ledger.checks.filter(openCheck), evidenceDetailBudget(window)),
  ];
}
