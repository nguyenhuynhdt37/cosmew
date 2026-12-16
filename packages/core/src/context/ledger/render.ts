import {FutrynError, estimateTextTokens, type Message} from '@cosmew/contracts';
import {estimateContextTokens} from '../builder';
import {
  LEDGER_HEADER,
  evidenceDetailBudget,
  openCheck,
  userRequirementText,
  type Check,
  type Ledger,
  type LedgerFrame,
  type LedgerItem,
  type Requirement,
} from './types';

const COMMAND_RENDER_LIMIT = 200;

/** Khớp lần xuất hiện, ưu tiên ánh xạ seq đã căn chỉnh của `recovery.messageSources` và fallback từ cuối. */
export function matchRequirementsInMessages(messages: readonly Message[], ledger: Ledger): (Requirement | undefined)[] {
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
    // Khi có journal messageSources, bỏ qua các yêu cầu thiếu trong recovery.messages trừ khi khớp
    // qua chỉ số căn chỉnh ở trên, để Turn 1 bị huỷ sớm không bao giờ che khuất Turn 2.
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

export function requirementsInMessages(messages: readonly Message[], ledger: Ledger): Requirement[] {
  return matchRequirementsInMessages(messages, ledger).filter((entry): entry is Requirement => entry !== undefined);
}

export function requirementItem(requirement: Requirement): LedgerItem {
  return {
    id: requirement.id,
    text: `[${requirement.id}]${requirement.supersedes?.length ? ` replaces ${requirement.supersedes.join(', ')}` : ''}\n${requirement.text}`,
    requirement,
  };
}

function sliceSafeUtf16(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return text.slice(0, end);
}

/**
 * Giới hạn lúc hiển thị cho lệnh đã ghi: dòng đầu tiên, tối đa 200 đơn vị mã UTF-16 mà không
 * cắt đôi surrogate pair. Bản thân `check.command` được giữ nguyên vì so khớp chính xác và
 * các lệnh đã học phụ thuộc vào nó.
 */
function boundedCommand(command: string): string {
  const newline = command.indexOf('\n');
  const firstLine = newline < 0 ? command : command.slice(0, newline);
  if (newline < 0 && command.length <= COMMAND_RENDER_LIMIT) return command;
  const head = sliceSafeUtf16(firstLine, COMMAND_RENDER_LIMIT);
  const extraLines = newline < 0 ? 0 : command.split('\n').length - 1;
  return `${head}… (${extraLines > 0 ? `+${extraLines} lines, ` : ''}${command.length} chars)`;
}

export function checkItem(check: Check, inline: boolean): LedgerItem {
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
      `Command: ${boundedCommand(check.command)}`,
      `Exit code: ${check.exitCode ?? 'unknown'}`,
      ...(check.resolvedBy ? [`Resolved by ${check.resolvedBy}.`] : []),
      ...detail.filter(Boolean),
    ].join('\n'),
    check,
  };
}

export function checkItems(checks: Check[], budget: number): LedgerItem[] {
  let remaining = budget;
  return checks.map(check => {
    const cost = estimateTextTokens(check.excerpt.join('\n'));
    const inline = !check.outputId || cost <= remaining;
    if (inline) remaining = Math.max(0, remaining - cost);
    return checkItem(check, inline);
  });
}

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

/** Trích dẫn đánh dấu mọi dòng tóm tắt là nhận định của model, kể cả nhận định nhiều dòng. */
export function quoteHandoff(content: string): string {
  const [header, ...body] = content.split('\n');
  return [header, ...body.map(line => `> ${line}`)].join('\n');
}

export function assertRequirementsFit(ledger: Ledger, window: number): void {
  if (
    estimateContextTokens(ledger.requirements.filter(entry => entry.status === 'active').map(entry => entry.text)) >=
    window
  )
    throw new FutrynError('CONTEXT_LIMIT');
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
