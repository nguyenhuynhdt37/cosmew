import {effectiveAutoCompactThreshold, type TokenOptimizationAudit} from '@cosmew/contracts';
import type {CosmewClient, UiLanguage} from '@cosmew/sdk';
import {count, field, short} from './usage-report';

export function contextDisplay(context: ReturnType<CosmewClient['context']>) {
  // Ước lượng cục bộ hiện tại và snapshot runtime gần nhất là hai phép đo khác nhau.
  return {used: context.estimateTokens, total: context.limitTokens, measured: false, ratio: context.estimatedPercent};
}

/** Số token định dạng `3.1k` / `931.3k` / `33k` / `669` (spec 7, `/context`). */
export function contextTokens(value: number): string {
  if (value >= 1_000_000) return `${+(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1000) return `${+(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatTokenOptimizationSummary(opt: TokenOptimizationAudit): string {
  const net =
    opt.netSavedTokens >= 0
      ? `+${contextTokens(opt.netSavedTokens)}`
      : `-${contextTokens(Math.abs(opt.netSavedTokens))}`;
  const refetch = opt.refetchTokens > 0 ? `, refetch ~${contextTokens(opt.refetchTokens)}` : '';
  return `${opt.verdict} · saved ~${contextTokens(opt.grossSavedTokens)}${refetch}, net ${net}`;
}

export function compactContextRows(
  context: ReturnType<CosmewClient['context']>,
  project: ReturnType<CosmewClient['projectContext']>,
): string[] {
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

export function detailedContextRows(
  status: ReturnType<CosmewClient['status']>,
  context: ReturnType<CosmewClient['context']>,
  project: ReturnType<CosmewClient['projectContext']>,
  language: UiLanguage,
): string[] {
  const tr = (en: string, vi: string) => (language === 'vi' ? vi : en);
  const measuredCount = (value: number | null | undefined) =>
    value == null ? tr('Unknown / not reported', 'Chưa có số liệu') : count(value);
  const usableWindow = context.limitTokens != null ? Math.max(0, context.limitTokens - context.outputReserve) : null;
  const autoCompactThreshold =
    context.autoCompactThresholdTokens ?? (usableWindow != null ? effectiveAutoCompactThreshold(usableWindow) : null);
  const autoCompactLine =
    autoCompactThreshold != null && autoCompactThreshold > 0
      ? `At ${measuredCount(autoCompactThreshold)} tokens${usableWindow && usableWindow > 0 ? ` (${Math.round((autoCompactThreshold / usableWindow) * 100)}% of usable window)` : ''}, automatic compaction tries to summarize older history. /compact runs on demand when idle.`
      : `At ${Math.round(effectiveAutoCompactThreshold(100))}% of the usable context window, automatic compaction tries to summarize older history. /compact runs on demand when idle.`;
  return [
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
}

/** Các loại ký hiệu của lưới `/context`: hạng mục đã dùng, vùng trống, buffer autocompact. */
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
  /** Một dòng dưới mục "MCP tools · /mcp". Cấu hình rỗng giữ nguyên "User mcp.json". */
  mcpNote: string;
  note: string;
  tokenOptimization?: TokenOptimizationAudit;
}

export const CONTEXT_COLUMNS = 20;
export const CONTEXT_ROWS = 7;

export const CONTEXT_GLYPH: Record<ContextCellKind, string> = {
  messages: '⛁',
  instructions: '⛀',
  free: '⛶',
  buffer: '⛝',
};

function mcpContextNote(client: CosmewClient): string {
  const report = client.mcpStatus();
  if (report.servers.length === 0) return '└ User mcp.json';
  const tools = report.servers.reduce((sum, server) => sum + server.tools, 0);
  const servers = `${report.servers.length} ${report.servers.length === 1 ? 'server' : 'servers'}`;
  return `└ ${servers} · ${tools} ${tools === 1 ? 'tool' : 'tools'}`;
}

/** Số liệu `/context` lấy từ ước lượng ngữ cảnh thực của SDK; hạng mục SDK không đo được sẽ không vẽ. */
export function contextBlock(client: CosmewClient, draft = ''): ContextBlock {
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
  const percent = (t: number) => (limit ? Math.round((t / limit) * 1000) / 10 : 0);
  const cellsFor = (t: number) => (limit && t > 0 ? Math.max(1, Math.round((t / limit) * cellsTotal)) : 0);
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

/** Các dòng văn bản thuần của khối (đầu ra bản ghi, test): lưới bên trái, chú giải bên phải. */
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
