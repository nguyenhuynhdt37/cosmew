import {PERMISSION_MODE_LABELS, effectiveAutoCompactThreshold, type TokenOptimizationAudit} from '@cosmew/contracts';
import type {AccountLimits, CosmewClient, LimitItem, UiLanguage} from '@cosmew/sdk';
import type {ReportKind} from './types';

export const count = (value: number | null | undefined) =>
  value == null ? 'Unknown / not reported' : value.toLocaleString('en-US');
export const money = (value: number | null | undefined) =>
  value == null ? 'Unknown / not reported' : `$${value.toFixed(6)}`;
export function contextDisplay(context: ReturnType<CosmewClient['context']>) {
  // Current local estimate and last runtime snapshot are different measurements.
  return {used: context.estimateTokens, total: context.limitTokens, measured: false, ratio: context.estimatedPercent};
}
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

/** Local time for today's resets, otherwise the date; the raw value if it does not parse. */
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

/** Reply percentages need a provider-reported reset to be presented as part of a current window. */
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

/** Each item can come from a different reply or credit lookup. Never borrow the newest sibling timestamp. */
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

/** One block per connected account; only provider-reported numbers, never local guesses. */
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

function short(value: number | null | undefined): string {
  if (value == null) return '—';
  return value >= 10000
    ? `${(value / 1000).toLocaleString('en-US', {maximumFractionDigits: 1})}k`
    : value.toLocaleString('en-US');
}
const field = (label: string, value: string) => label.padEnd(16) + value;
const tokens = (input: number | null | undefined, output: number | null | undefined) =>
  input == null && output == null ? 'Not reported' : `${short(input)} in · ${short(output)} out`;

export function formatTokenOptimizationSummary(opt: TokenOptimizationAudit): string {
  const net =
    opt.netSavedTokens >= 0
      ? `+${contextTokens(opt.netSavedTokens)}`
      : `-${contextTokens(Math.abs(opt.netSavedTokens))}`;
  const refetch = opt.refetchTokens > 0 ? `, refetch ~${contextTokens(opt.refetchTokens)}` : '';
  return `${opt.verdict} · saved ~${contextTokens(opt.grossSavedTokens)}${refetch}, net ${net}`;
}

function usageReportRows(usage: ReturnType<CosmewClient['usage']>, limits: string[], details: boolean): string[] {
  if (!details) {
    if (!usage.turns && !usage.historicalTurns)
      return ['No usage yet.', 'Send a message or resume a conversation.', '', ...limits];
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
    '',
    ...usageBreakdownRows(usage),
    '',
    ...limits,
  ];
}

type UsageClient = CosmewClient;

export function reportRows(
  client: UsageClient,
  kind: ReportKind,
  draft = '',
  details = false,
  language: UiLanguage = 'en',
): string[] {
  const usage = client.usage();
  if (kind === 'usage') return usageReportRows(usage, limitRows(client.limits()), details);
  const status = client.status();
  const context = client.context(draft);
  const project = client.projectContext();
  const git = client.toolsEnabled() ? client.getWorkspaceDiff() : null;
  if (!details) {
    if (kind === 'context') {
      const display = contextDisplay(context);
      const ratio = display.ratio;
      const filled = ratio == null ? 0 : Math.round((Math.min(100, ratio) / 100) * 16);
      return [
        field(
          display.measured ? 'Last measured' : 'Local estimate',
          `${display.measured ? '' : '~'}${short(display.used)} / ${short(display.total)} tokens`,
        ),
        ...(project
          ? [
              field(
                'Project rules',
                `${project.sources.length} file(s) · ${project.usedBytes}/${project.budgetBytes} bytes`,
              ),
              ...(project.diagnostics.length
                ? [field('Rules warnings', project.diagnostics.map(d => d.code).join(', '))]
                : []),
            ]
          : []),
        field(
          'Last reported',
          context.lastMeasured?.usedTokens == null
            ? 'Not reported'
            : `${short(context.lastMeasured.usedTokens)} / ${short(context.lastMeasured.limitTokens)} tokens`,
        ),
        field('Window', context.limitTokens == null ? '—' : `${short(context.limitTokens)} tokens`),
        field(
          'Output reserve',
          context.outputReserve == null ? 'Runtime default' : `${short(context.outputReserve)} tokens`,
        ),
        ...(ratio == null
          ? []
          : ['', `${'━'.repeat(filled)}${'─'.repeat(16 - filled)}  ${display.measured ? '' : '~'}${ratio}%`]),
        ...(context.tokenOptimization?.verdict && context.tokenOptimization.verdict !== 'idle'
          ? [field('Optimization', formatTokenOptimizationSummary(context.tokenOptimization))]
          : []),
        '',
        context.estimateSource === 'history'
          ? 'Estimate includes chat history and draft.'
          : 'Estimate includes model-visible history, tool schemas and Cosmew guidance.',
        'Last reported is a historical snapshot, not the next request.',
      ];
    }
    const display = contextDisplay(context);
    const phase =
      (
        {
          idle: 'Ready',
          thinking: 'Preparing request',
          waiting: 'Waiting for provider',
          reasoning: 'Reasoning summary',
          streaming: 'Replying',
          done: 'Finished',
          error: 'Failed',
          tool: 'Tool request',
          permission: 'Awaiting approval',
        } as Record<string, string>
      )[status.phase] ?? status.phase;
    return [
      field('Workspace', `${status.workspace}${git?.branch ? ` · ${git.branch}` : ''}`),
      field('Session', status.activeSessionId ?? 'Not started'),
      field('Account', `${status.activeAccount?.alias ?? 'Not connected'} · ${status.activeProvider?.name ?? '—'}`),
      field('Model', status.selection?.modelId ?? 'Not selected'),
      field('Mode', status.mode),
      field(
        'Permissions',
        `${PERMISSION_MODE_LABELS[status.permissionMode]} (sandbox ${status.sandbox.enabled ? 'on' : 'off'}) · ${status.pendingPermissions} pending`,
      ),
      field('Backend', status.executionBackend?.label ?? 'No model selected'),
      field(
        'Terminal',
        status.terminalRuntime.available
          ? status.terminalRuntime.label
          : (status.terminalRuntime.reason ?? 'Unavailable'),
      ),
      field(
        'Sandbox',
        `${status.terminalRuntime.sandbox} · unsandboxed escape ${status.terminalRuntime.unsandboxedAllowed ? 'asks' : 'refused'}`,
      ),
      field('Request', `${phase} · effort ${status.reasoningEffort ?? 'provider default'}`),
      field('Context', `~${short(display.used)} / ${short(display.total)} local`),
      field(
        'Session usage',
        `${tokens(usage.inputTokens, usage.outputTokens)}${usage.costUSD != null ? ` · USD subtotal ${money(usage.costUSD)}` : ''}`,
      ),
    ];
  }
  const tr = (en: string, vi: string) => (kind === 'context' && language === 'vi' ? vi : en);
  const measuredCount = (value: number | null | undefined) =>
    value == null ? tr('Unknown / not reported', 'Chưa có số liệu') : count(value);
  const usableWindow = context.limitTokens != null ? Math.max(0, context.limitTokens - context.outputReserve) : null;
  const autoCompactThreshold =
    context.autoCompactThresholdTokens ?? (usableWindow != null ? effectiveAutoCompactThreshold(usableWindow) : null);
  const autoCompactLine =
    autoCompactThreshold != null && autoCompactThreshold > 0
      ? `At ${measuredCount(autoCompactThreshold)} tokens${usableWindow && usableWindow > 0 ? ` (${Math.round((autoCompactThreshold / usableWindow) * 100)}% of usable window)` : ''}, automatic compaction tries to summarize older history. /compact runs on demand when idle.`
      : `At ${Math.round(effectiveAutoCompactThreshold(100))}% of the usable context window, automatic compaction tries to summarize older history. /compact runs on demand when idle.`;
  const contextRows = [
    tr('CONTEXT WINDOW', 'CỬA SỔ NGỮ CẢNH'),
    `${tr('Model', 'Mô hình')}: ${status.selection?.modelId ?? tr('None', 'Chưa chọn')}`,
    `${tr('Workspace reading', 'Quyền đọc thư mục')}: ${status.workspaceReadStatus === 'read-only' ? tr('read/glob/grep through Cosmew permissions', 'read/glob/grep theo quyền của Cosmew') : status.workspaceReadStatus}`,
    `${tr('Window', 'Cửa sổ')}: ${measuredCount(context.limitTokens)} · ${tr('Output reserve', 'Dự phòng đầu ra')}: ${measuredCount(context.outputReserve)}`,
    `${tr('Model output ceiling', 'Giới hạn đầu ra của mô hình')}: ${measuredCount(context.outputLimit)}`,
    `${tr('Estimated request', 'Yêu cầu ước tính')}: ~${measuredCount(context.estimateTokens)} tokens (${context.messages} ${tr('messages', 'tin nhắn')})`,
    `${tr('Method', 'Phương pháp')}: ${context.estimateMethod}`,
    context.estimatedPercent == null
      ? tr(
          'Context percentage: unavailable (the model reports no context window).',
          'Chưa có tỷ lệ sử dụng vì mô hình không công bố kích thước cửa sổ ngữ cảnh.',
        )
      : `${tr('Estimated occupancy', 'Tỷ lệ sử dụng ước tính')}: ~${context.estimatedPercent}% (${tr('not a provider measurement', 'không phải số đo của nhà cung cấp')})`,
    tr(
      'Provider-added framing and instructions are outside the local estimate.',
      'Ước tính cục bộ chưa tính nội dung và chỉ dẫn do nhà cung cấp thêm.',
    ),
    `${tr('Metadata source', 'Nguồn thông số')}: ${context.metadataSource ?? tr('Unavailable', 'Không có')}`,
    `${tr('Metadata observed', 'Thời điểm ghi thông số')}: ${context.metadataAt ?? tr('Unknown', 'Chưa rõ')}`,
    '',
    tr('PROJECT INSTRUCTIONS · USER/PROJECT CONTEXT', 'CHỈ DẪN · NGỮ CẢNH NGƯỜI DÙNG VÀ DỰ ÁN'),
    ...(project
      ? [
          `${tr('Root', 'Thư mục gốc')}: ${project.root}`,
          `${tr('Working directory', 'Thư mục làm việc')}: ${project.workingDirectory ?? tr('Unavailable', 'Không có')}`,
          `${tr('Budget', 'Ngân sách')}: ${project.usedBytes}/${project.budgetBytes} bytes · fingerprint ${project.fingerprint}`,
          `${tr('Loaded', 'Đã tải')}: ${project.loadedAt}`,
          ...project.sources.map(
            source =>
              `${source.path} · scope ${source.scope} · ${source.bytes} bytes${source.truncated ? ' · truncated' : ''} · sha256 ${source.hash}`,
          ),
          ...project.diagnostics.map(
            d => `${tr('Skipped/limited', 'Bỏ qua hoặc giới hạn')}: ${d.path ?? '(loader)'} · ${d.code}`,
          ),
        ]
      : [
          tr(
            'Not loaded: folder consent or a conversational request is required.',
            'Chưa tải. Cần cấp quyền thư mục hoặc gửi yêu cầu đầu tiên.',
          ),
        ]),
    '',
    tr('LAST PROVIDER/RUNTIME MEASUREMENT', 'SỐ ĐO GẦN NHẤT'),
    `${tr('Used', 'Đã dùng')}: ${measuredCount(context.lastMeasured?.usedTokens)} · ${tr('Window', 'Cửa sổ')}: ${measuredCount(context.lastMeasured?.limitTokens)}`,
    `${tr('Measured at', 'Thời điểm đo')}: ${context.lastMeasured?.measuredAt ?? tr('Never', 'Chưa đo')}`,
    tr(
      'This historical measurement is not the next request estimate.',
      'Đây là số đo từ lần trước. Yêu cầu tiếp theo có ước tính riêng.',
    ),
    tr(
      'Session cumulative token consumption is not context occupancy.',
      'Tổng token đã dùng trong phiên và dung lượng ngữ cảnh đang dùng là hai số liệu riêng.',
    ),
    autoCompactLine,
    ...(context.tokenOptimization
      ? [
          '',
          tr('TOKEN OPTIMIZATION REVIEW', 'ĐÁNH GIÁ TỐI ƯU TOKEN'),
          `${tr('Verdict', 'Đánh giá')}: ${context.tokenOptimization.verdict}`,
          `${tr('Saved (model-visible)', 'Tiết kiệm (phần mô hình nhận được)')}: ~${measuredCount(context.tokenOptimization.grossSavedTokens)} tokens (${measuredCount(context.tokenOptimization.grossSavedBytes)} bytes · history ${measuredCount(context.tokenOptimization.historyCompactionSavedTokens)}, elision ${measuredCount(context.tokenOptimization.readElisionSavedTokens)}, folding ${measuredCount(context.tokenOptimization.outputFoldingSavedTokens)}, pruning ${measuredCount(context.tokenOptimization.prunedSavedTokens)}, truncation ${measuredCount(context.tokenOptimization.truncationSavedTokens)})`,
          `${tr('Refetch overhead', 'Chi phí truy xuất lại')}: ~${measuredCount(context.tokenOptimization.refetchTokens)} tokens (${measuredCount(context.tokenOptimization.archiveRetrievals)} archive retrieval(s), ${measuredCount(context.tokenOptimization.rereadsAfterCompaction)} reread(s))`,
          `${tr('Net gain', 'Mức tiết kiệm ròng')}: ${context.tokenOptimization.netSavedTokens >= 0 ? '+' : '-'}${measuredCount(Math.abs(context.tokenOptimization.netSavedTokens))} tokens`,
          `${tr('Review notes', 'Ghi chú đánh giá')}: ${context.tokenOptimization.reasons.length ? context.tokenOptimization.reasons.join('; ') : tr('No over-optimization signals detected.', 'Chưa phát hiện dấu hiệu tối ưu quá mức.')}`,
        ]
      : []),
  ];
  if (kind === 'context') return contextRows;
  return [
    'CONNECTION & SESSION',
    `Workspace: ${status.workspace}`,
    `Git: ${git?.state === 'ready' ? `${git.branch ?? 'branch unknown'} · ${git.files.length} change entries +${git.totalAdditions} -${git.totalDeletions}${git.truncated ? ' (bounded)' : ''}` : (git?.message ?? 'Not inspected; folder consent is required.')}`,
    `Mode: ${status.mode} · Permission mode: ${PERMISSION_MODE_LABELS[status.permissionMode]} · Pending approvals: ${status.pendingPermissions}`,
    `Sandbox: ${status.sandbox.enabled ? 'on' : 'OFF'} · auto-allow sandboxed commands: ${status.sandbox.autoAllowBashIfSandboxed ? 'on' : 'off'} · network: through the proxy, ${status.sandbox.allowedDomains} allowed domain(s) · excluded commands: ${status.sandbox.excludedCommands}`,
    `Terminal runtime: ${status.terminalRuntime.label} · ${status.terminalRuntime.available ? 'available' : (status.terminalRuntime.reason ?? 'unavailable')}`,
    `Terminal sandbox: ${status.terminalRuntime.sandbox} · dangerouslyDisableSandbox: ${status.terminalRuntime.unsandboxedAllowed ? 'asks' : 'refused'}`,
    ...status.terminalRuntime.limitations,
    `Provider: ${status.activeProvider?.name ?? 'None'} · Account: ${status.activeAccount?.alias ?? 'None'}`,
    `Authentication: ${status.activeProvider?.auth === 'oauth' ? 'oauth' : (status.activeAccount?.credential.kind ?? 'None')}`,
    `Model: ${status.selection?.modelId ?? 'None'}`,
    `Workspace reading: ${status.workspaceReadStatus === 'read-only' ? 'read/glob/grep through Cosmew permissions' : status.workspaceReadStatus}`,
    `Session: ${status.activeSessionId ?? 'None'} · Messages: ${status.messageCount}`,
    `Account state: ${status.activeAccount?.status ?? 'None'}`,
    `Connectivity: historical validation at ${status.activeAccount?.validatedAt ?? 'never'}`,
    '/doctor performs a live check; /status itself does not send a request.',
    '',
    'REQUEST & REASONING',
    `Phase: ${status.phase === 'thinking' ? 'preparing request' : status.phase} · Effort: ${status.reasoningEffort ?? 'Provider default / not advertised'}`,
    `Available efforts: ${status.activeModel?.reasoningEfforts?.join(', ') || 'Not advertised'}`,
    'Only provider-supplied reasoning summaries are displayed. Ctrl+O expands/collapses.',
    '',
    `Usage: in ${count(usage.inputTokens)} · out ${count(usage.outputTokens)} · USD subtotal ${money(usage.costUSD)}`,
    `Usage coverage: ${usage.reportedTurns}/${usage.turns + usage.historicalTurns} turns. /usage shows details.`,
    `Context: local estimate ~${count(context.estimateTokens)} / ${count(context.limitTokens)}`,
    `Output reserve: ${count(context.outputReserve)} · /context shows source and limitations.`,
    '',
    '/login manages provider accounts; /model selects the active model.',
    '/model selects a model · /effort <level> sets an advertised effort.',
    '',
    'BACKEND CAPABILITIES',
    ...Object.entries(status.capabilities).map(([name, value]) => `${name}: ${value}`),
  ];
}

/** Glyph kinds of the `/context` grid: used category, free space, autocompact buffer. */
export type ContextCellKind = 'messages' | 'instructions' | 'free' | 'buffer';
export interface ContextCategory {
  kind: ContextCellKind;
  label: string;
  tokens: number;
  percent: number;
  cells: number;
}
export interface ContextBlock {
  rows: ContextCellKind[][];
  categories: ContextCategory[];
  limitTokens: number | null;
  skills: number;
  agents: number;
  /** One line under "MCP tools · /mcp". Empty config stays "User mcp.json". */
  mcpNote: string;
  note: string;
  tokenOptimization?: TokenOptimizationAudit;
}
export const CONTEXT_COLUMNS = 20;
export const CONTEXT_ROWS = 7;
/** Tokens as `3.1k` / `931.3k` / `33k` / `669` (spec 7, `/context`). */
export function contextTokens(value: number): string {
  if (value >= 1_000_000) return `${+(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1000) return `${+(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}
/** `/context` numbers from the SDK's real context estimate; categories the SDK cannot measure are not drawn. */
export function contextBlock(client: UsageClient, draft = ''): ContextBlock {
  const context = client.context(draft);
  const limit = context.limitTokens;
  const cellsTotal = CONTEXT_COLUMNS * CONTEXT_ROWS;
  const instructions = Math.min(
    context.estimateTokens,
    Math.ceil(context.projectInstructionBytes / (context.estimateSource === 'history' ? 4 : 3)),
  );
  const messages = Math.max(0, context.estimateTokens - instructions);
  const usable = limit != null ? Math.max(0, limit - (context.outputReserve ?? 0)) : 0;
  const threshold = context.autoCompactThresholdTokens ?? (limit != null ? effectiveAutoCompactThreshold(usable) : 0);
  const buffer = limit && context.autoCompact ? Math.max(0, limit - Math.min(limit, threshold)) : 0;
  const used = [
    {kind: 'instructions' as const, label: 'Instructions', tokens: instructions},
    {
      kind: 'messages' as const,
      label: context.estimateSource === 'history' ? 'Messages' : 'Messages, tools and guidance',
      tokens: messages,
    },
  ];
  const free = limit ? Math.max(0, limit - buffer - instructions - messages) : 0;
  const percent = (tokens: number) => (limit ? Math.round((tokens / limit) * 1000) / 10 : 0);
  const cellsFor = (tokens: number) =>
    limit && tokens > 0 ? Math.max(1, Math.round((tokens / limit) * cellsTotal)) : 0;
  const categories: ContextCategory[] = [
    ...used.map(item => ({...item, percent: percent(item.tokens), cells: cellsFor(item.tokens)})),
    {kind: 'free' as const, label: 'Free space', tokens: free, percent: percent(free), cells: 0},
    {
      kind: 'buffer' as const,
      label: 'Autocompact buffer',
      tokens: buffer,
      percent: percent(buffer),
      cells: cellsFor(buffer),
    },
  ];
  const fixed = categories.filter(c => c.kind !== 'free').reduce((sum, c) => sum + c.cells, 0);
  categories.find(c => c.kind === 'free')!.cells = Math.max(0, cellsTotal - fixed);
  const flat: ContextCellKind[] = [];
  for (const kind of ['instructions', 'messages', 'free', 'buffer'] as const) {
    const category = categories.find(c => c.kind === kind)!;
    for (let i = 0; i < category.cells && flat.length < cellsTotal; i++) flat.push(kind);
  }
  while (flat.length < cellsTotal) flat.push('free');
  return {
    rows: Array.from({length: CONTEXT_ROWS}, (_, row) =>
      flat.slice(row * CONTEXT_COLUMNS, (row + 1) * CONTEXT_COLUMNS),
    ),
    categories,
    limitTokens: limit,
    skills: client.skills().skills.length,
    agents: client.agentTypes().types.filter(type => type.source !== 'builtin').length,
    mcpNote: mcpContextNote(client),
    note:
      context.estimateSource === 'history'
        ? 'System prompt and tool schemas are not measured.'
        : 'Provider-added framing is outside the estimate. Drafts use context available before sending.',
    ...(context.tokenOptimization?.verdict && context.tokenOptimization.verdict !== 'idle'
      ? {tokenOptimization: context.tokenOptimization}
      : {}),
  };
}
function mcpContextNote(client: UsageClient): string {
  const report = client.mcpStatus();
  if (report.servers.length === 0) return '└ User mcp.json';
  const tools = report.servers.reduce((sum, server) => sum + server.tools, 0);
  const servers = `${report.servers.length} ${report.servers.length === 1 ? 'server' : 'servers'}`;
  return `└ ${servers} · ${tools} ${tools === 1 ? 'tool' : 'tools'}`;
}
export const CONTEXT_GLYPH: Record<ContextCellKind, string> = {
  messages: '⛁',
  instructions: '⛀',
  free: '⛶',
  buffer: '⛝',
};
/** Plain lines of the block (transcript output, tests): grid left, legend right. */
export function contextText(block: ContextBlock): string[] {
  const legend = [
    'Estimated usage by category',
    ...block.categories.map(
      c => `${CONTEXT_GLYPH[c.kind]} ${c.label}: ${contextTokens(c.tokens)} tokens (${c.percent}%)`,
    ),
  ];
  const lines = block.rows.map((row, at) => {
    const grid = row.map(kind => CONTEXT_GLYPH[kind]).join(' ');
    const side = legend[at - 1];
    return side ? `${grid}   ${side}` : grid;
  });
  return [
    ...lines,
    '',
    `Context window:  ${block.limitTokens ? `${contextTokens(block.limitTokens)} tokens` : 'Not reported'}`,
    '',
    'MCP tools · /mcp',
    block.mcpNote,
    '',
    'Custom agents · .cosmew/agents/',
    `└ ${block.agents} agents`,
    '',
    'Skills · /skills',
    `└ ${block.skills} skills`,
    ...(block.tokenOptimization
      ? ['', `Optimization: ${formatTokenOptimizationSummary(block.tokenOptimization)}`]
      : []),
    '',
    block.note,
  ];
}
