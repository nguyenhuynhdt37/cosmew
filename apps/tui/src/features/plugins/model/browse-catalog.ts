import type {PluginCatalogItem} from '@cosmew/contracts';
import {englishPluginText, type PluginTranslate} from '../presentation';
import {safeText} from '../../../ui/primitives/text-layout';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {isCatalogItemInstalled} from './browse-starters';
import type {PluginBrowseCategory} from '../types';

const PREFERRED_CATEGORY_ORDER: readonly string[] = [
  'Apps',
  'Development',
  'Security',
  'Productivity',
  'Design',
  'LSP',
];

export function matchesBrowseCategory(item: PluginCatalogItem, category: PluginBrowseCategory): boolean {
  if (category === 'All') return true;
  const target = category.toLowerCase();
  const cat = (item.category ?? '').trim().toLowerCase();
  const tags = (item.tags ?? []).map(t => t.trim().toLowerCase());
  const provides = (item.provides ?? []).map(p => p.trim().toLowerCase());
  if (cat === target || cat.includes(target) || tags.includes(target)) return true;
  if (target === 'apps') {
    return (
      cat === 'app' ||
      cat === 'integration' ||
      cat === 'integrations' ||
      cat === 'connector' ||
      cat === 'connectors' ||
      provides.includes('mcp') ||
      tags.includes('app') ||
      tags.includes('mcp')
    );
  }
  if (target === 'development') {
    return (
      cat === 'dev' ||
      cat === 'developer' ||
      cat === 'coding' ||
      cat === 'code' ||
      cat === 'engineering' ||
      cat === 'testing' ||
      cat === 'qa' ||
      tags.includes('dev') ||
      tags.includes('development')
    );
  }
  if (target === 'lsp') {
    return provides.includes('lsp') || tags.includes('lsp') || cat.includes('language');
  }
  if (target === 'design') {
    return cat === 'ui' || cat === 'ux' || cat === 'frontend' || tags.includes('ui') || tags.includes('design');
  }
  if (target === 'productivity') {
    return cat === 'workflow' || cat === 'automation' || tags.includes('workflow');
  }
  return false;
}

export function matchesBrowseQuery(item: PluginCatalogItem, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const haystack = [
    item.id,
    item.name,
    item.displayName ?? '',
    item.description,
    item.category ?? '',
    item.author ?? '',
    item.marketplace ?? '',
    item.installSpec,
    item.sourceKind,
    ...(item.tags ?? []),
    ...(item.provides ?? []),
  ]
    .join(' ')
    .toLocaleLowerCase();
  return haystack.includes(normalizedQuery);
}

export function formatProvideLabel(raw: string, translate: PluginTranslate = englishPluginText): string {
  const lower = raw.trim().toLowerCase();
  if (lower === 'mcp' || lower === 'mcpservers' || lower === 'mcp-server') return 'MCP';
  if (lower === 'lsp' || lower === 'lspservers' || lower === 'lsp-server') return 'LSP';
  if (lower === 'skill' || lower === 'skills') return translate('Skills', 'Kỹ năng');
  if (lower === 'hook' || lower === 'hooks') return translate('Hooks', 'Hook');
  if (lower === 'command' || lower === 'commands') return translate('Commands', 'Lệnh');
  if (lower === 'agent' || lower === 'agents') return translate('Agents', 'Tác nhân');
  return safeText(raw);
}

export function normalizeCatalogCategory(item: PluginCatalogItem): string {
  const raw = (item.category ?? '').trim();
  const lower = raw.toLowerCase();
  if (!lower) {
    if (item.provides?.some(p => p.toLowerCase().includes('lsp'))) return 'LSP';
    if (item.provides?.some(p => p.toLowerCase().includes('mcp'))) return 'Apps';
    return 'Plugins';
  }
  if (lower === 'lsp' || lower.includes('language')) return 'LSP';
  if (
    lower === 'app' ||
    lower === 'apps' ||
    lower === 'integration' ||
    lower === 'integrations' ||
    lower === 'connector'
  ) {
    return 'Apps';
  }
  if (
    lower === 'dev' ||
    lower === 'developer' ||
    lower === 'development' ||
    lower === 'coding' ||
    lower === 'testing' ||
    lower === 'qa'
  ) {
    return 'Development';
  }
  if (lower === 'security') return 'Security';
  if (lower === 'productivity' || lower === 'workflow' || lower === 'automation') return 'Productivity';
  if (lower === 'design' || lower === 'ui' || lower === 'ux' || lower === 'frontend') return 'Design';
  return safeText(raw.charAt(0).toUpperCase() + raw.slice(1));
}

function catalogCategoryLabel(category: string, translate: PluginTranslate): string {
  switch (category) {
    case 'Apps':
      return translate(category, 'Ứng dụng');
    case 'Development':
      return translate(category, 'Phát triển');
    case 'Security':
      return translate(category, 'Bảo mật');
    case 'Productivity':
      return translate(category, 'Năng suất');
    case 'Design':
      return translate(category, 'Thiết kế');
    case 'Plugins':
      return translate(category, 'Plugin');
    default:
      return category;
  }
}

/** Stably group items by category so OpenDialogSelect renders clean non-repeating category headers when browsing. */
export function groupCatalogItemsByCategory(items: readonly PluginCatalogItem[]): PluginCatalogItem[] {
  const buckets = new Map<string, PluginCatalogItem[]>();
  for (const item of items) {
    const cat = normalizeCatalogCategory(item);
    const list = buckets.get(cat);
    if (list) list.push(item);
    else buckets.set(cat, [item]);
  }
  const orderedCategories: string[] = [];
  for (const preferred of PREFERRED_CATEGORY_ORDER) {
    if (buckets.has(preferred)) orderedCategories.push(preferred);
  }
  for (const cat of buckets.keys()) {
    if (cat !== 'Plugins' && !orderedCategories.includes(cat)) {
      orderedCategories.push(cat);
    }
  }
  if (buckets.has('Plugins')) orderedCategories.push('Plugins');

  const result: PluginCatalogItem[] = [];
  for (const cat of orderedCategories) {
    const group = buckets.get(cat);
    if (group) result.push(...group);
  }
  return result;
}

export function formatCatalogSourceLabel(
  item: PluginCatalogItem,
  translate: PluginTranslate = englishPluginText,
): string {
  if (item.marketplace) {
    return item.sourceKind === 'curated'
      ? translate(`${item.marketplace} (curated)`, `${item.marketplace} (đề xuất)`)
      : item.marketplace;
  }
  switch (item.sourceKind) {
    case 'curated':
      return translate('Curated catalog', 'Danh mục đề xuất');
    case 'github':
      return 'GitHub';
    case 'npm':
      return 'npm';
    default:
      return translate('Marketplace', 'Kho plugin');
  }
}

export function buildBrowseDetailLines(
  item: PluginCatalogItem,
  installedIds: ReadonlySet<string>,
  translate: PluginTranslate = englishPluginText,
): readonly string[] {
  const installed = isCatalogItemInstalled(item, installedIds);
  const titlePrefix =
    item.displayName && item.displayName.trim().toLowerCase() !== item.name.trim().toLowerCase()
      ? `${safeText(item.displayName)} — `
      : '';
  const desc = `${titlePrefix}${safeText(item.description || item.sourceSummary || item.name)}`;

  const metaParts: string[] = [formatCatalogSourceLabel(item, translate)];
  if (item.installSpec) metaParts.push(safeText(item.installSpec));
  if (item.provides && item.provides.length > 0) {
    metaParts.push(item.provides.map(value => formatProvideLabel(value, translate)).join('/'));
  }
  if (item.version) metaParts.push(`v${safeText(item.version)}`);
  if (item.author) metaParts.push(translate(`by ${safeText(item.author)}`, `tác giả ${safeText(item.author)}`));

  const thirdLine = installed
    ? translate(
        'Installed · Press Enter to open Plugin Actions (trust, doctor, update, rollback, uninstall).',
        'Đã cài. Nhấn Enter để xem thao tác: phê duyệt, chẩn đoán, cập nhật, khôi phục hoặc gỡ.',
      )
    : translate(
        'SHA-256 security: hooks & MCP servers stay paused after install until you review grants and approve.',
        'Sau khi cài, hook và máy chủ MCP tạm dừng cho đến khi bạn xem quyền và phê duyệt mã SHA-256.',
      );

  return [desc, metaParts.join(' · '), thirdLine];
}

export function catalogOptionValue(item: PluginCatalogItem): string {
  return item.installSpec || item.id;
}

export function buildBrowseSelectOptions(opts: {
  items: readonly PluginCatalogItem[];
  installedIds: ReadonlySet<string>;
  installingSpec?: string | null;
  groupByCategory?: boolean;
  translate?: PluginTranslate;
}): {
  options: OpenDialogSelectOption<string>[];
  byValue: Map<string, PluginCatalogItem>;
} {
  const translate = opts.translate ?? englishPluginText;
  const ordered = opts.groupByCategory !== false ? groupCatalogItemsByCategory(opts.items) : [...opts.items];
  const byValue = new Map<string, PluginCatalogItem>();
  const options: OpenDialogSelectOption<string>[] = [];

  for (const item of ordered) {
    const value = catalogOptionValue(item);
    byValue.set(value, item);
    const installed = isCatalogItemInstalled(item, opts.installedIds);
    const installing = Boolean(opts.installingSpec && opts.installingSpec === item.installSpec);
    const title =
      item.displayName && item.displayName.trim().toLowerCase() === item.name.trim().toLowerCase()
        ? item.displayName
        : item.name;
    const providesText =
      item.provides && item.provides.length > 0
        ? `[${item.provides
            .slice(0, 3)
            .map(value => formatProvideLabel(value, translate))
            .join('/')}] `
        : '';
    const descBase = safeText(item.description || item.sourceSummary || '').trim();
    const description = descBase ? `${providesText}${descBase}` : providesText.trim();
    const searchText = [
      item.id,
      item.name,
      item.displayName ?? '',
      item.marketplace ?? '',
      item.installSpec,
      item.author ?? '',
      item.sourceKind,
      item.category ?? '',
      ...(item.tags ?? []),
      ...(item.provides ?? []),
    ]
      .filter(Boolean)
      .join(' ');

    options.push({
      id: `browse:${value}`,
      value,
      title,
      description,
      category: catalogCategoryLabel(normalizeCatalogCategory(item), translate),
      footer: installing
        ? translate('Installing …', 'Đang cài…')
        : installed
          ? translate('Installed ✓', 'Đã cài ✓')
          : translate('Available', 'Có thể cài'),
      footerTone: installing ? 'accent' : installed ? 'success' : undefined,
      searchText,
      detail: buildBrowseDetailLines(item, opts.installedIds, translate),
    });
  }

  return {options, byValue};
}
