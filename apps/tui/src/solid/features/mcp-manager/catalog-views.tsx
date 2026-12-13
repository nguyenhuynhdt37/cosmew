/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {englishMcpText, type McpTranslate} from '../../../core/features/mcp-manager/copy';
import {createMemo, createSignal, Show} from 'solid-js';
import type {McpCatalogItem, McpCatalogRecipe, McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {setupNameError} from '../../../core/features/mcp-manager/setup';
import {
  OpenDialogPrompt,
  OpenDialogSelect,
  scoreOpenDialogOption,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
} from '../../ui';
import {catalogInstalledServer, suggestedServerName} from './presentation';

export type BrowseOptionValue =
  | {kind: 'entry'; entry: McpCatalogItem}
  | {kind: 'search'; query: string}
  | {kind: 'next-page'}
  | {kind: 'reset-popular'};

function recipeSummary(recipe: McpCatalogRecipe | undefined, tr: McpTranslate = englishMcpText): string {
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

function recipeTransportTag(recipe: McpCatalogRecipe | undefined): string {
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

/** Full-viewport picker when a catalog entry provides multiple installation recipes. */
export function McpCatalogRecipesView(props: {
  catalog: McpCatalogItem;
  installedServer?: McpManagedServer;
  existingNames: () => string[];
  width: number;
  embedded?: boolean;
  onChooseRecipe: (recipe: McpCatalogRecipe) => void;
  onClose: () => void;
}) {
  const tr = useTranslateText();
  const options = createMemo<readonly OpenDialogSelectOption<number>[]>(() =>
    props.catalog.recipes.map((recipe, index) => ({
      id: `recipe:${index}`,
      value: index,
      title:
        recipe.kind === 'npm'
          ? tr(
              `Install local tool (${recipe.packageName}@${recipe.version})`,
              `Cài công cụ cục bộ (${recipe.packageName}@${recipe.version})`,
            )
          : recipe.kind === 'remote'
            ? tr(`Connect online (${recipe.url})`, `Kết nối trực tuyến (${recipe.url})`)
            : tr(`Set up manually (${recipe.reason})`, `Thiết lập thủ công (${recipe.reason})`),
      description: recipeSummary(recipe, tr),
      footer: recipeTransportTag(recipe),
      footerTone: recipe.kind === 'manual' ? 'dim' : 'accent',
      onSelect: () => props.onChooseRecipe(recipe),
    })),
  );

  return (
    <OpenDialogSelect
      width={props.width}
      embedded={props.embedded}
      filterable={false}
      title={props.catalog.name}
      subtitle={tr('Choose setup method', 'Chọn cách thiết lập')}
      closeLabel={tr('esc back', 'esc quay lại')}
      options={options()}
      detailLines={() => catalogDetailLines(props.catalog, props.installedServer, props.existingNames(), tr)}
      onClose={props.onClose}
    />
  );
}

/** Full-viewport install confirmation with inline display-name customization via OpenDialogPrompt. */
export function McpCatalogInstallView(props: {
  catalog: McpCatalogItem;
  recipe: Exclude<McpCatalogRecipe, {kind: 'manual'}>;
  name: string;
  existingNames: () => string[];
  width: number;
  embedded?: boolean;
  busy: boolean;
  notice?: OpenDialogStatusNotice;
  readClipboard?: () => Promise<string | undefined>;
  onUpdateName: (name: string) => void;
  onRun: (action: McpManagementAction) => void;
  onClose: () => void;
}) {
  const tr = useTranslateText();
  const [renaming, setRenaming] = createSignal(false);
  const [renameError, setRenameError] = createSignal('');

  const source = () => (props.catalog.registryListed ? ('registry' as const) : ('recommended' as const));

  const installAction = (name: string, connect: boolean): McpManagementAction =>
    props.recipe.kind === 'remote'
      ? {
          type: 'add',
          name,
          config: {transport: 'http', url: props.recipe.url, enabled: connect},
          source: source(),
          catalogId: props.catalog.id,
        }
      : {
          type: 'install',
          name,
          packageName: props.recipe.packageName,
          version: props.recipe.version,
          ...(props.recipe.integrity ? {integrity: props.recipe.integrity} : {}),
          ...(props.recipe.bin ? {bin: props.recipe.bin} : {}),
          catalogId: props.catalog.id,
        };

  const options = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    {
      value: 'add-connect',
      title: tr(`Add & Connect as '${props.name}'`, `Thêm và kết nối với tên '${props.name}'`),
      description: recipeSummary(props.recipe, tr),
      footer: tr('Install', 'Cài đặt'),
      footerTone: 'success',
      onSelect: () => props.onRun(installAction(props.name, true)),
    },
    ...(props.recipe.kind === 'remote'
      ? [
          {
            value: 'save-only',
            title: tr('Save without connecting', 'Lưu và kết nối sau'),
            description: tr('Add configuration disabled until you enable it', 'Lưu cấu hình ở trạng thái tắt'),
            footer: tr('Off', 'Tắt'),
            footerTone: 'dim' as const,
            onSelect: () => props.onRun(installAction(props.name, false)),
          },
        ]
      : []),
    {
      value: 'rename',
      title: tr(`Change display name (${props.name})…`, `Đổi tên hiển thị (${props.name})…`),
      description: tr('Customize how this MCP server is named in Cosmew', 'Đặt tên máy chủ MCP trong Cosmew'),
      footer: tr('Edit', 'Sửa'),
      footerTone: 'dim',
      onSelect: () => {
        setRenameError('');
        setRenaming(true);
      },
    },
    {
      value: 'cancel',
      title: tr('Cancel', 'Hủy'),
      description: tr('Go back without installing', 'Quay lại trước khi cài'),
      onSelect: props.onClose,
    },
  ]);

  const detailLines = createMemo(() => {
    const lines = [recipeSummary(props.recipe, tr)];
    if (props.catalog.description) lines.push(props.catalog.description);
    if (props.catalog.sourceUrl)
      lines.push(tr(`Website: ${props.catalog.sourceUrl}`, `Trang web: ${props.catalog.sourceUrl}`));
    return lines;
  });

  return (
    <Show
      when={!renaming()}
      fallback={
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={tr('Display name', 'Tên hiển thị')}
          subtitle={props.catalog.name}
          description={tr(
            'Use 1–32 letters, digits, hyphens, or underscores.',
            'Dùng 1–32 chữ cái, chữ số, dấu gạch ngang hoặc gạch dưới.',
          )}
          initialValue={props.name}
          submitLabel={tr('Keep', 'Giữ')}
          error={renameError() || undefined}
          readClipboard={props.readClipboard}
          onChange={() => setRenameError('')}
          onConfirm={raw => {
            const trimmed = raw.trim();
            const err = setupNameError(trimmed, props.existingNames(), tr);
            if (err) {
              setRenameError(err);
              return;
            }
            setRenameError('');
            setRenaming(false);
            props.onUpdateName(trimmed);
          }}
          onCancel={() => {
            setRenameError('');
            setRenaming(false);
          }}
        />
      }
    >
      <OpenDialogSelect
        width={props.width}
        embedded={props.embedded}
        filterable={false}
        isActive={!props.busy}
        title={tr(`Add ${props.catalog.name}`, `Thêm ${props.catalog.name}`)}
        subtitle={
          props.catalog.registryListed
            ? tr('Official Registry', 'Danh mục chính thức')
            : tr('Popular catalog', 'Danh mục phổ biến')
        }
        closeLabel={tr('esc back', 'esc quay lại')}
        options={options()}
        notice={props.notice}
        detailLines={() => detailLines()}
        onClose={props.onClose}
      />
    </Show>
  );
}
