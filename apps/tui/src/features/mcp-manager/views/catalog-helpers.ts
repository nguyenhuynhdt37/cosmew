import type {McpCatalogItem, McpCatalogRecipe, McpManagedServer} from '@cosmew/sdk';
import {englishMcpText, type McpTranslate} from '../copy';
import {scoreOpenDialogOption} from '../../../ui/dialog/open-dialog-select/scoring';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {catalogInstalledServer, suggestedServerName} from '../presentation-actions';
import type {BrowseOptionValue} from '../types';

export function recipeSummary(recipe: McpCatalogRecipe | undefined, tr: McpTranslate = englishMcpText): string {
  if (!recipe) return '';
  if (recipe.kind === 'remote') return tr(`Connects online: ${recipe.url}`, `Kết nối trực tuyến: ${recipe.url}`);
  if (recipe.kind === 'npm')
    return tr(
      `Runs locally via npm: ${recipe.packageName}@${recipe.version}`,
      `Chạy cục bộ qua npm: ${recipe.packageName}@${recipe.version}`,
    );
  return recipe.suggestedSnippet
    ? tr(`Runs command: ${recipe.suggestedSnippet}`, `Chạy lệnh: ${recipe.suggestedSnippet}`)
    : recipe.reason;
}

export function recipeTransportTag(recipe: McpCatalogRecipe | undefined): string {
  if (!recipe) return '';
  if (recipe.kind === 'remote') return 'HTTP';
  if (recipe.kind === 'npm') return 'npm';
  return 'stdio';
}

export function catalogDetailLines(
  entry: McpCatalogItem,
  installed: McpManagedServer | undefined,
  existingNames: readonly string[],
  tr: McpTranslate = englishMcpText,
): string[] {
  const recipe = entry.recipes[0];
  const origin = entry.registryListed
    ? entry.version
      ? tr(`Official Registry · v${entry.version}`, `Danh mục chính thức · v${entry.version}`)
      : tr('Official Registry', 'Danh mục chính thức')
    : tr('Popular catalog', 'Danh mục phổ biến');
  const line1 = [
    entry.name,
    origin,
    installed
      ? tr(`Installed as '${installed.name}'`, `Đã cài với tên '${installed.name}'`)
      : tr(
          `Install as '${suggestedServerName(entry.id, existingNames)}'`,
          `Cài với tên '${suggestedServerName(entry.id, existingNames)}'`,
        ),
  ].join(' · ');
  const line2 = entry.description || recipeSummary(recipe, tr);
  const line3 = [
    recipeSummary(recipe, tr),
    entry.sourceUrl ? tr(`Website: ${entry.sourceUrl}`, `Trang web: ${entry.sourceUrl}`) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return [line1, line2, line3].filter(Boolean);
}

/** Build Browse tab options with instant local fuzzy filtering + explicit backend Registry search. */
export function buildBrowseOptions(
  opts: {
    entries: readonly McpCatalogItem[];
    servers: readonly McpManagedServer[];
    query: string;
    lastQuery: string;
    nextCursor: string | undefined;
    existingNames: readonly string[];
  },
  tr: McpTranslate = englishMcpText,
): OpenDialogSelectOption<BrowseOptionValue>[] {
  const rawEntries: OpenDialogSelectOption<BrowseOptionValue>[] = opts.entries.map(entry => {
    const existing = catalogInstalledServer(entry, opts.servers);
    const primary = entry.recipes[0];
    const tag = recipeTransportTag(primary);
    const desc = [tag, entry.description].filter(Boolean).join(' · ');
    return {
      id: `catalog:${entry.id}`,
      value: {kind: 'entry', entry},
      title: entry.name,
      description: desc,
      current: Boolean(existing),
      category: opts.lastQuery
        ? tr(`Results for "${opts.lastQuery}"`, `Kết quả cho "${opts.lastQuery}"`)
        : tr('Popular MCP servers', 'Máy chủ MCP phổ biến'),
      footer: existing
        ? tr('Installed ✓', 'Đã cài ✓')
        : entry.registryListed
          ? tr('Registry', 'Danh mục chính thức')
          : tr('Popular', 'Phổ biến'),
      footerTone: existing ? 'success' : 'dim',
      searchText: `${entry.id} ${entry.name} ${entry.description} ${tag} ${entry.sourceUrl ?? ''}`,
      detail: catalogDetailLines(entry, existing, opts.existingNames, tr),
    };
  });

  const trimmed = opts.query.trim();
  const matched = trimmed
    ? rawEntries
        .map((option, order) => ({option, score: scoreOpenDialogOption(option, trimmed), order}))
        .filter(item => item.score > 0)
        .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order))
        .map(item => item.option)
    : rawEntries;

  const result: OpenDialogSelectOption<BrowseOptionValue>[] = [...matched];

  if (trimmed && trimmed !== opts.lastQuery) {
    const searchOpt: OpenDialogSelectOption<BrowseOptionValue> = {
      id: `search-registry:${trimmed}`,
      value: {kind: 'search', query: trimmed},
      title: tr(`Search MCP registry for "${trimmed}"`, `Tìm "${trimmed}" trong danh mục MCP`),
      description: tr('Query official registry directory online', 'Tìm trực tuyến trong danh mục chính thức'),
      category: tr('Registry search', 'Tìm trong danh mục'),
      footer: tr('Search →', 'Tìm →'),
      footerTone: 'accent',
      detail: [
        tr(
          `Press Enter or Ctrl+S to search the MCP registry for "${trimmed}".`,
          `Nhấn Enter hoặc Ctrl+S để tìm "${trimmed}" trong danh mục MCP.`,
        ),
      ],
    };
    if (matched.length === 0) result.unshift(searchOpt);
    else result.push(searchOpt);
  }

  if (opts.nextCursor && !trimmed) {
    result.push({
      id: 'next-page',
      value: {kind: 'next-page'},
      title: tr('Load more MCPs…', 'Tải thêm máy chủ MCP…'),
      description: tr('Fetch next page of registry results', 'Tải trang kết quả tiếp theo'),
      category: tr('Navigation', 'Điều hướng'),
      footer: tr('More ↓', 'Thêm ↓'),
      footerTone: 'accent',
      detail: [tr('Load additional results from the MCP registry.', 'Tải thêm kết quả từ danh mục MCP.')],
    });
  }

  if (opts.lastQuery && !trimmed) {
    result.push({
      id: 'reset-popular',
      value: {kind: 'reset-popular'},
      title: tr('Back to popular MCPs', 'Về danh sách máy chủ MCP phổ biến'),
      description: tr('Clear registry search and show recommended servers', 'Xóa tìm kiếm và hiện máy chủ đề xuất'),
      category: tr('Navigation', 'Điều hướng'),
      footer: tr('Reset', 'Đặt lại'),
      footerTone: 'dim',
      detail: [tr('Return to the curated list of popular MCP servers.', 'Quay lại danh sách máy chủ MCP phổ biến.')],
    });
  }

  return result;
}
