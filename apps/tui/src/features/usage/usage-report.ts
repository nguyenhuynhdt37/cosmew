import type {SessionInterventionStats} from '@cosmew/contracts';
import type {AccountLimits, CosmewClient, LimitItem} from '@cosmew/sdk';

export const count = (value: number | null | undefined) =>
  value == null ? 'Unknown / not reported' : value.toLocaleString('en-US');

export const money = (value: number | null | undefined) =>
  value == null ? 'Unknown / not reported' : `$${value.toFixed(6)}`;

export const compactTokens = (value: number) =>
  value >= 1_000_000
    ? `${+(value / 1_000_000).toFixed(2)}M`
    : value >= 1000
      ? `${+(value / 1000).toFixed(1)}k`
      : String(value);

const terminalMoney = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});

export interface SessionUsageDisplay {
  context?: {usedTokens: number; modelLimitTokens: number | null} | null;
  costUSD?: number | null;
}

export function compactUsage(context: SessionUsageDisplay['context'], costUSD: number | null | undefined): string {
  const parts: string[] = [];
  if (context && context.usedTokens > 0) {
    parts.push(compactTokens(context.usedTokens).toUpperCase());
    if (context.modelLimitTokens) parts.push(`${Math.round((context.usedTokens / context.modelLimitTokens) * 100)}%`);
  }
  if (costUSD != null && costUSD > 0 && Number.isFinite(costUSD)) parts.push(terminalMoney.format(costUSD));
  return parts.join('  ');
}

export function sessionDisplayCost(usage: ReturnType<CosmewClient['usage']> | null | undefined) {
  return usage?.unknownCostSources === 0 && usage.historicalTurns === 0 ? usage.costUSD : null;
}

const usd = (value: number | null | undefined) => (value == null ? '—' : `$${value.toFixed(2)}`);

/** Giờ địa phương cho các mốc đặt lại trong hôm nay, ngày tháng nếu khác ngày; giữ nguyên giá trị thô nếu không phân tích được. */
export function resetLabel(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const sameDay = at.toDateString() === now.toDateString();
  return sameDay ? at.toTimeString().slice(0, 5) : at.toISOString().slice(0, 10);
}

export function limitKindLabel(item: LimitItem): string {
  return {
    'rate-limit': 'Rate limit',
    'subscription-quota': 'Subscription quota',
    'api-credits': 'API credits',
    unknown: 'Unclassified quota',
  }[item.kind ?? 'unknown'];
}

export function limitItemText(item: LimitItem): string {
  return `${[limitKindLabel(item), item.label, limitWindowLabel(item)].filter(Boolean).join(' · ')}: ${limitValueLabel(item)} · resets ${item.resetAt ?? 'unknown'}`;
}

export function limitWindowLabel(item: LimitItem): string {
  const minutes = item.windowMinutes;
  return minutes
    ? `${minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`} window`
    : '';
}

export function limitValueLabel(item: LimitItem): string {
  return item.unit === 'USD'
    ? item.unlimited
      ? `${usd(item.used)} used · no spending cap`
      : `${usd(item.used)} of ${usd(item.limit)} · ${usd(item.remaining)} left`
    : item.unlimited
      ? 'provider reports no limit'
      : item.usedPercent == null
        ? 'usage unknown'
        : `${Math.round(item.usedPercent * 10) / 10}% used`;
}

export function limitSnapshotText(account: AccountLimits, now = Date.now()): string {
  const observed = account.observedAt ? Date.parse(account.observedAt) : NaN;
  const age = Number.isFinite(observed) ? `${Math.max(0, Math.floor((now - observed) / 60000))}m old` : 'age unknown';
  return `source ${account.source} · observed ${account.observedAt ?? 'unknown'} · ${age}${account.stale ? ' · STALE' : ''}`;
}

/** Tỷ lệ phần trăm từ phản hồi cần có mốc đặt lại do provider báo để hiển thị như một phần của cửa sổ hiện tại. */
export function isHistoricalLimit(account: AccountLimits, item: LimitItem, now = Date.now()): boolean {
  const source = item.source ?? account.source;
  const reset = item.resetAt ? Date.parse(item.resetAt) : NaN;
  return (
    (Number.isFinite(reset) && reset <= now) ||
    (source === 'last-turn' && item.unit !== 'USD' && !Number.isFinite(reset)) ||
    (source === 'live' && Boolean(account.error)) ||
    (!item.source && Boolean(account.stale))
  );
}

/** Mỗi mục có thể đến từ phản hồi hoặc lần tra cứu credit khác nhau. Không bao giờ mượn mốc thời gian mới nhất của mục kế bên. */
export function limitItemSnapshotText(account: AccountLimits, item: LimitItem, now = Date.now()): string {
  const legacy = !item.source && account.source !== 'mixed';
  const source = item.source ?? (legacy ? account.source : 'unavailable');
  const observedAt = item.observedAt ?? (legacy ? account.observedAt : null);
  const stale = Boolean(
    (item.resetAt && Date.parse(item.resetAt) <= now) ||
    (source === 'live' && account.error) ||
    (legacy && account.stale),
  );
  const snapshot = limitSnapshotText({...account, source, observedAt, stale}, now);
  return isHistoricalLimit(account, item, now) ? `${snapshot} · Current quota unknown` : snapshot;
}

/** Một khối cho mỗi tài khoản đã kết nối; chỉ dùng số liệu do provider báo, không bao giờ đoán cục bộ. */
export function limitRows(limits: AccountLimits[]): string[] {
  const rows = ['LIMITS BY PROVIDER / ACCOUNT'];
  if (!limits.length) return [...rows, 'No connected accounts. Use /login.'];
  for (const account of limits) {
    const head = `${account.providerName} · ${account.alias} (${account.accountId})`;
    rows.push(account.error ? `${head} · check failed (${account.error})` : head);
    if (!account.items.length)
      rows.push(
        account.checking
          ? 'Checking…'
          : account.status === 'unsupported'
            ? 'Quota lookup unsupported by this provider.'
            : 'Quota not reported by provider.',
      );
    for (const item of account.items) rows.push(`${limitItemText(item)} · ${limitItemSnapshotText(account, item)}`);
    rows.push(limitSnapshotText(account));
    if (account.note) rows.push(account.note);
  }
  rows.push('', 'R refresh · live lookup where supported; reply snapshots otherwise');
  return rows;
}

export function usageBreakdownRows(usage: ReturnType<CosmewClient['usage']>): string[] {
  const totals = (row: {
    inputTokens: number | null;
    outputTokens: number | null;
    estimatedCostUSD: number | null;
    reportedCostUSD: number | null;
    unknownCostSources: number;
    unknownInputSources: number;
    unknownOutputSources: number;
  }) =>
    `in ${count(row.inputTokens)}${row.unknownInputSources ? ' (incomplete)' : ''} · out ${count(row.outputTokens)}${row.unknownOutputSources ? ' (incomplete)' : ''} · API estimate ${money(row.estimatedCostUSD)} · reported USD ${money(row.reportedCostUSD)}${row.unknownCostSources ? ` · ${row.unknownCostSources} source(s) unpriced` : ''}`;
  const unknown = 'Unknown source';
  return [
    'SOURCE BREAKDOWN · subdivisions of session totals; do not add sections together',
    ...(usage.breakdownTruncated ? ['Source attribution incomplete: overflow retained in unknown source.'] : []),
    `Turns with incomplete source attribution: ${usage.unknownSourceTurns}; legacy aggregates cannot identify child sources.`,
    'BY PROVIDER',
    ...usage.byProvider.map(row => `${row.providerId ?? unknown}: ${totals(row)}`),
    'BY ACCOUNT',
    ...usage.byAccount.map(
      row => `${row.providerId ?? unknown} / ${row.accountId ?? 'Unknown account'}: ${totals(row)}`,
    ),
    'BY MODEL / PROVIDER / ACCOUNT',
    ...usage.byModel.map(
      row =>
        `${row.modelId ?? 'Unknown model'} / ${row.providerId ?? unknown} / ${row.accountId ?? 'Unknown account'}: ${totals(row)}`,
    ),
    'BY AGENT / SESSION / MODEL / PROVIDER / ACCOUNT',
    ...usage.byAgent.map(
      row =>
        `${row.agentId ?? (row.sessionId ? 'Main session' : 'Unknown agent')} / ${row.sessionId ?? 'Unknown session'} / ${row.modelId ?? 'Unknown model'} / ${row.providerId ?? unknown} / ${row.accountId ?? 'Unknown account'}: ${totals(row)}`,
    ),
  ];
}

export function short(value: number | null | undefined): string {
  if (value == null) return '—';
  return value >= 10000
    ? `${(value / 1000).toLocaleString('en-US', {maximumFractionDigits: 1})}k`
    : value.toLocaleString('en-US');
}

export const field = (label: string, value: string) => label.padEnd(16) + value;

export const tokens = (input: number | null | undefined, output: number | null | undefined) =>
  input == null && output == null ? 'Not reported' : `${short(input)} in · ${short(output)} out`;

export function hasInterventions(stats: SessionInterventionStats | null | undefined): boolean {
  return Boolean(stats && (stats.rejected > 0 || stats.cancelled > 0 || stats.reverted > 0));
}

export function formatInterventions(stats: SessionInterventionStats): string {
  const n = (value: number) => (Number.isFinite(value) ? value.toLocaleString('en-US') : '0');
  return `${n(stats.rejected)} rejected · ${n(stats.cancelled)} cancelled · ${n(stats.reverted)} reverted`;
}

export function usageReportRows(
  usage: ReturnType<CosmewClient['usage']>,
  limits: string[],
  details: boolean,
  interventions?: SessionInterventionStats,
): string[] {
  const interventionLine = interventions ? formatInterventions(interventions) : undefined;
  if (!details) {
    if (!usage.turns && !usage.historicalTurns)
      return [
        'No usage yet.',
        'Send a message or resume a conversation.',
        ...(hasInterventions(interventions) && interventionLine ? ['', field('Interventions', interventionLine)] : []),
        '',
        ...limits,
      ];
    return [
      field('Input total', short(usage.inputTokens)),
      field('Output total', short(usage.outputTokens)),
      field('Token subtotal', short(usage.totalTokens)),
      field('API estimate', money(usage.estimatedCostUSD)),
      field('Reported USD', money(usage.reportedCostUSD)),
      'API estimates and reported USD are not subscription bills.',
      ...(usage.premiumRequests != null ? [field('Premium units', short(usage.premiumRequests))] : []),
      '',
      field('Last turn', tokens(usage.last?.usage?.inputTokens, usage.last?.usage?.outputTokens)),
      ...(usage.last && ['failed', 'cancelled', 'interrupted'].includes(usage.last.outcome)
        ? [field('Outcome', [usage.last.outcome, usage.last.errorCode].filter(Boolean).join(' · '))]
        : usage.last?.stopReason === 'context_window'
          ? [field('Stopped', 'Context window')]
          : []),
      'All requests; input may repeat. Context: /context.',
      field('Reported', `${usage.reportedTurns} / ${usage.turns + usage.historicalTurns} turns`),
      ...(interventionLine ? [field('Interventions', interventionLine)] : []),
      ...(usage.unknownTurns ? ['', 'Some turns have no usage data.'] : []),
      '',
      ...usageBreakdownRows(usage),
      '',
      ...limits,
    ];
  }
  return [
    'SESSION USAGE · local observations, not account billing',
    'Totals sum all model requests, including repeated input across tool rounds.',
    'These totals are not context occupancy; /context shows the current window.',
    `Coverage: ${usage.reportedTurns}/${usage.turns + usage.historicalTurns} turns with input/output counts`,
    `Unknown or historical turns: ${usage.unknownTurns}`,
    `Input subtotal: ${count(usage.inputTokens)} · Output subtotal: ${count(usage.outputTokens)} · Token subtotal: ${count(usage.totalTokens)}`,
    `API estimate subtotal: ${money(usage.estimatedCostUSD)} · Provider-reported USD subtotal: ${money(usage.reportedCostUSD)} · priced turns ${usage.pricedTurns}/${usage.turns + usage.historicalTurns}`,
    'Missing prices/usage are excluded, never counted as free.',
    `Premium request units: ${count(usage.premiumRequests)} (not USD)`,
    'API estimates and provider-reported USD are not subscription bills.',
    '',
    'LAST TURN',
    `Outcome: ${usage.last?.outcome === 'pending' ? 'Pending / unfinalized' : (usage.last?.outcome ?? 'No recorded turn')}`,
    ...(usage.last?.errorCode
      ? [`Error: ${usage.last.errorCode}`]
      : usage.last?.stopReason === 'context_window'
        ? ['Stopped at the context window.']
        : []),
    `Input: ${count(usage.last?.usage?.inputTokens)} · Output: ${count(usage.last?.usage?.outputTokens)}`,
    `Cache read: ${count(usage.last?.usage?.cacheReadTokens)} · Cache write: ${count(usage.last?.usage?.cacheWriteTokens)}`,
    `Reasoning tokens: ${count(usage.last?.usage?.reasoningTokens)} (subset of output; not added twice)`,
    'Cache read/write counts are subsets of input tokens.',
    `USD subtotal${usage.last?.usage?.costEstimated ? ' (includes API estimates)' : ' (provider-reported)'}: ${money(usage.last?.usage?.costUSD)}`,
    `Price source: ${usage.last?.usage?.pricingSource ?? 'Unavailable'}`,
    `Price observed: ${usage.last?.usage?.pricingAt ?? 'Unknown'}`,
    ...(interventionLine ? ['', 'USER INTERVENTIONS', `Rejected / cancelled / reverted: ${interventionLine}`] : []),
    '',
    ...usageBreakdownRows(usage),
    '',
    ...limits,
  ];
}
