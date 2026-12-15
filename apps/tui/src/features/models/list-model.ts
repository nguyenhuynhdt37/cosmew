import type {ModelInfo, Provider, Selection} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {
  formatModelLimit as formatTokenLimit,
  hasBudgetHint,
  levelsFor,
  modelLimitsLabel,
  modelPriceLabel,
} from './logic';
import type {
  ModelPickerEntry,
  ModelsActiveTab,
  ModelsMetaRow,
  ModelsOverviewSegment,
  ModelsTone,
  PointerClickEventLike,
  TranslateFn,
} from './types';

export const MODEL_QUERY_STATE_KEY = 'Select model:__restoreQuery';
export const MODEL_QUERY_RESTORE_FLAG = 'Select model:__restoreFlag';
export const MODEL_HIGHLIGHT_STATE_KEY = 'Select model';

export function isPrimaryClick(event: PointerClickEventLike): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export function effortKey(accountId: string, modelId: string): string {
  return `${accountId}:${modelId}`;
}

export function formatModelPricing(
  pricing: ModelInfo['pricing'],
  language: UiLanguage,
): {value: string; tone?: ModelsTone} | undefined {
  if (!pricing) return undefined;
  const {inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion} = pricing;
  const free = [inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion].every(rate => !rate);
  return {value: modelPriceLabel(pricing, language)!, tone: free ? 'success' : undefined};
}

export function isCurrentModelEntry(entry?: ModelPickerEntry, selection?: Selection | null): boolean {
  return Boolean(
    entry &&
    (entry.current ||
      (entry.accountId &&
        entry.modelId &&
        selection?.accountId === entry.accountId &&
        selection?.modelId === entry.modelId)),
  );
}

export function resolveCurrentEffort(params: {
  entry?: ModelPickerEntry;
  effortPick: Readonly<Record<string, string>>;
  selection?: Selection | null;
  statusReasoningEffort?: string | null;
}): string {
  const {entry, effortPick, selection, statusReasoningEffort} = params;
  if (!entry?.accountId || !entry.modelId) return 'default';
  const picked = effortPick[effortKey(entry.accountId, entry.modelId)];
  if (picked) return picked;
  if (isCurrentModelEntry(entry, selection)) {
    return statusReasoningEffort ?? entry.model?.defaultReasoningEffort ?? 'default';
  }
  return entry.model?.defaultReasoningEffort ?? 'default';
}

export function countAllModels(items: readonly ModelPickerEntry[]): number {
  return items.filter(
    item =>
      item.kind !== 'connect' && item.kind !== 'recent' && (item.kind === 'disconnected' || Boolean(item.modelId)),
  ).length;
}

export function countDistinctModelGroups(items: readonly ModelPickerEntry[]): number {
  const groups = new Set<string>();
  for (const item of items) {
    if (item.group) groups.add(item.group);
  }
  return groups.size;
}

export function filterModelEntriesByQuery(
  entries: readonly ModelPickerEntry[],
  query: string,
): readonly ModelPickerEntry[] {
  if (!query) return entries;
  const lowered = query.toLocaleLowerCase();
  return entries.filter(item =>
    `${item.label} ${item.description ?? ''} ${item.keywords ?? ''} ${item.group ?? ''}`
      .toLocaleLowerCase()
      .includes(lowered),
  );
}

export function buildModelOverviewSegments(
  reasoningEffort: string | null | undefined,
  connectedAccountsCount: number,
  hiddenCount: number,
): ModelsOverviewSegment[] {
  const segments: ModelsOverviewSegment[] = [
    {label: `Effort: ${reasoningEffort ?? 'default'}`, tone: 'accent'},
    {
      label: `${connectedAccountsCount} account${connectedAccountsCount === 1 ? '' : 's'}`,
      tone: connectedAccountsCount > 0 ? 'success' : 'warning',
    },
  ];
  if (hiddenCount > 0) {
    segments.push({label: `${hiddenCount} non-coding`, tone: 'foregroundMuted'});
  }
  return segments;
}

export function buildDisconnectedModelMetaRows(
  entry: ModelPickerEntry,
  provider: Provider | undefined,
  t: TranslateFn,
): ModelsMetaRow[] {
  return [
    {label: t('Status', 'Trạng thái'), value: t('Not connected', 'Chưa kết nối'), tone: 'warning'},
    {label: t('Provider', 'Nhà cung cấp'), value: entry.providerName},
    ...(provider?.protocol ? [{label: t('Protocol', 'Giao thức'), value: provider.protocol}] : []),
    ...(provider?.baseURL ? [{label: t('Endpoint', 'Điểm cuối API'), value: provider.baseURL}] : []),
  ];
}

export function buildConnectedModelMetaRows(params: {
  entry: ModelPickerEntry;
  provider: Provider | undefined;
  isCurrent: boolean;
  language: UiLanguage;
  t: TranslateFn;
}): ModelsMetaRow[] {
  const {entry, provider, isCurrent, language, t} = params;
  const m = entry.model;
  const pricing = m ? formatModelPricing(m.pricing, language) : undefined;
  const metaRows: ModelsMetaRow[] = [
    {
      label: t('Status', 'Trạng thái'),
      value: isCurrent ? t('✔ Active model', '✔ Đang dùng') : t('Connected', 'Đã kết nối'),
      tone: isCurrent ? 'success' : 'foregroundMuted',
    },
    {
      label: t('Provider', 'Nhà cung cấp'),
      value: `${entry.providerName}${entry.accountAlias ? ` (${entry.accountAlias})` : ''}`,
    },
  ];
  if (m) {
    metaRows.push({
      label: t('Capabilities', 'Khả năng'),
      value: modelLimitsLabel(m, true, language) || 'Standard text',
    });
    if (m.contextLimit !== null) {
      metaRows.push({
        label: t('Context', 'Ngữ cảnh'),
        value: `${formatTokenLimit(m.contextLimit)} tokens`,
        tone: 'info',
      });
    }
    if (m.outputLimit !== null) {
      metaRows.push({
        label: t('Max output', 'Đầu ra tối đa'),
        value: `${formatTokenLimit(m.outputLimit)} tokens`,
      });
    }
  }
  if (provider?.protocol) {
    metaRows.push({label: t('Protocol', 'Giao thức'), value: provider.protocol});
  }
  if (pricing) {
    metaRows.push({label: t('Pricing', 'Giá'), value: pricing.value, tone: pricing.tone});
  }
  return metaRows;
}

export function computeModelsVisibleRows(params: {
  fullScreen: boolean;
  screenBudget: number | undefined;
  width: number;
  hiddenCount: number;
  hasSearchQuery: boolean;
  tab: ModelsActiveTab;
  canShowMainSplit: boolean;
  isEmptyRecent: boolean;
  highlightedEntry: ModelPickerEntry | undefined;
  highlightedModel: ModelInfo | undefined;
  highlightedProvider: Provider | undefined;
  hasDialogMessage: boolean;
  distinctGroupCount: number;
  propsVisibleRows: number | undefined;
  sizeVisibleRows: number;
}): number {
  const {screenBudget, width} = params;
  if (params.fullScreen && screenBudget) {
    const compactRows = screenBudget < 18;
    const tabRows = 1 + (width >= 56 ? 1 : 0);
    const overviewRows = width < 52 ? 2 : 1;
    const hiddenBannerRows = params.hiddenCount > 0 && !params.hasSearchQuery && params.tab === 'all' ? 1 : 0;
    const budgetRows =
      !params.canShowMainSplit && hasBudgetHint(params.highlightedModel, params.highlightedProvider) ? 1 : 0;
    const entry = params.highlightedEntry;
    const hasEffortOrStatusLine = Boolean(
      !params.isEmptyRecent &&
      (entry?.kind === 'connect' || entry?.kind === 'disconnected'
        ? !params.canShowMainSplit
        : params.highlightedModel && (levelsFor(params.highlightedModel).length > 0 || !params.canShowMainSplit)),
    );
    const searchRows = compactRows ? 1 : 3;
    const messageRows = params.hasDialogMessage ? 1 : 0;
    const footerRows = (!compactRows ? 1 : 0) + 1;
    const groupAndOverflow = Math.min(compactRows ? 2 : 5, params.distinctGroupCount) + (compactRows ? 1 : 2);
    const chrome =
      2 +
      tabRows +
      overviewRows +
      hiddenBannerRows +
      budgetRows +
      (hasEffortOrStatusLine ? 1 : 0) +
      searchRows +
      messageRows +
      footerRows +
      groupAndOverflow;
    const computed = Math.max(1, screenBudget - chrome);
    return params.propsVisibleRows !== undefined ? Math.min(params.sizeVisibleRows, computed) : computed;
  }
  return params.sizeVisibleRows;
}

export function consumeRestoredModelQuery(selections: Map<string, string>): string {
  const shouldRestore = selections.get(MODEL_QUERY_RESTORE_FLAG) === '1';
  const query = shouldRestore ? (selections.get(MODEL_QUERY_STATE_KEY) ?? '') : '';
  selections.delete(MODEL_QUERY_STATE_KEY);
  selections.delete(MODEL_QUERY_RESTORE_FLAG);
  return query;
}

export function resolveInitialModelCursor(
  entries: readonly ModelPickerEntry[],
  query: string,
  savedSelectionId: string | undefined,
): number {
  const filtered = filterModelEntriesByQuery(entries, query);
  return Math.max(
    0,
    filtered.findIndex(item => item.id === savedSelectionId),
  );
}
