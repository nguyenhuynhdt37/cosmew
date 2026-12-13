/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {PluginMarketplaceEntryView, PluginMarketplaceView} from '@cosmew/contracts';
import {
  OpenDialogConfirm,
  OpenDialogPrompt,
  OpenDialogSelect,
  Text,
  safeText,
  useUiTheme,
  wrapText,
  type FilterableListWindow,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
} from '../../ui';
import {englishPluginText, type PluginTranslate} from '../../../core/features/plugins/presentation';
import {useTranslateText} from '../../contexts/ui-language';
import type {PluginFeedback} from './plugin-detail';

export const OFFICIAL_CLAUDE_MARKETPLACE = 'anthropics/claude-plugins-official';

export type MarketplaceManageRow =
  | {kind: 'mkt'; marketplace: PluginMarketplaceView}
  | {kind: 'action'; id: string; label: string; action: 'add_official' | 'add' | 'refresh_all' | 'back'};

export type MarketplaceListEntry =
  {kind: 'marketplace'; marketplace: PluginMarketplaceView} | {kind: 'add-official'} | {kind: 'add-custom'};

export function countInstalledInMarketplace(mkt: PluginMarketplaceView, installedIds?: ReadonlySet<string>): number {
  if (!installedIds) return 0;
  let installed = 0;
  for (const entry of mkt.plugins) {
    if (installedIds.has(`${entry.name}@${mkt.name}`) || installedIds.has(entry.name)) {
      installed++;
    }
  }
  return installed;
}

export function buildMarketplaceDetailLines(
  mkt: PluginMarketplaceView,
  installedIds?: ReadonlySet<string>,
  translate: PluginTranslate = englishPluginText,
): readonly string[] {
  const installed = countInstalledInMarketplace(mkt, installedIds);
  const lines: string[] = [];
  if (mkt.description) lines.push(safeText(mkt.description));
  const metaParts = [
    translate(`Source: ${safeText(mkt.source)}`, `Nguồn: ${safeText(mkt.source)}`),
    `[${mkt.format}]`,
    translate(`${installed} installed / ${mkt.plugins.length} total`, `${installed}/${mkt.plugins.length} đã cài`),
    mkt.updatedAt ? translate(`updated ${safeText(mkt.updatedAt)}`, `cập nhật ${safeText(mkt.updatedAt)}`) : '',
  ].filter(Boolean);
  lines.push(metaParts.join(' · '));
  if (mkt.plugins.length > 0) {
    const preview = mkt.plugins
      .slice(0, 6)
      .map(p => safeText(p.name))
      .join(', ');
    const more =
      mkt.plugins.length > 6
        ? translate(`, +${mkt.plugins.length - 6} more`, `, thêm ${mkt.plugins.length - 6} plugin`)
        : '';
    lines.push(translate(`Catalog: ${preview}${more}`, `Danh mục: ${preview}${more}`));
  } else {
    lines.push(
      translate(
        'Empty catalog · Press Enter to refresh or remove this marketplace.',
        'Kho trống. Nhấn Enter để làm mới hoặc bỏ đăng ký kho plugin.',
      ),
    );
  }
  return lines;
}

export function buildMarketplaceSelectOptions(
  marketplaces: readonly PluginMarketplaceView[],
  installedIds: ReadonlySet<string>,
  translate: PluginTranslate = englishPluginText,
): {
  options: OpenDialogSelectOption<string>[];
  byValue: Map<string, MarketplaceListEntry>;
} {
  const byValue = new Map<string, MarketplaceListEntry>();
  const options: OpenDialogSelectOption<string>[] = [];

  for (const mkt of marketplaces) {
    const value = `mkt:${mkt.name}`;
    byValue.set(value, {kind: 'marketplace', marketplace: mkt});
    const count = mkt.plugins.length;
    options.push({
      id: value,
      value,
      title: mkt.name,
      description: `${safeText(mkt.description || mkt.source)} · [${mkt.format}]`,
      footer: translate(`${count} ${count === 1 ? 'plugin' : 'plugins'}`, `${count} plugin`),
      footerTone: count > 0 ? 'path' : 'warning',
      searchText: `${mkt.name} ${mkt.source} ${mkt.description} ${mkt.format}`,
      detail: buildMarketplaceDetailLines(mkt, installedIds, translate),
    });
  }

  if (marketplaces.length === 0) {
    const officialKey = 'starter:add-official';
    byValue.set(officialKey, {kind: 'add-official'});
    options.push({
      id: officialKey,
      value: officialKey,
      title: translate('Add official Claude marketplace', 'Thêm kho plugin chính thức của Claude'),
      description: OFFICIAL_CLAUDE_MARKETPLACE,
      footer: translate('Recommended', 'Đề xuất'),
      footerTone: 'accent',
      detail: [
        translate(
          'Registers anthropics/claude-plugins-official so you can browse and install verified plugin packs.',
          'Đăng ký anthropics/claude-plugins-official để duyệt và cài các gói plugin đã xác minh.',
        ),
        translate(
          'Adding a marketplace only indexes catalog metadata; executables still require SHA-256 trust approval.',
          'Thêm kho chỉ lập chỉ mục siêu dữ liệu. Mã có thể thực thi vẫn cần phê duyệt SHA-256.',
        ),
      ],
    });

    const customKey = 'starter:add-custom';
    byValue.set(customKey, {kind: 'add-custom'});
    options.push({
      id: customKey,
      value: customKey,
      title: translate('Add custom marketplace…', 'Thêm kho plugin tùy chỉnh…'),
      description: translate(
        'GitHub owner/repo, HTTPS Git URL, or local directory',
        'GitHub owner/repo, URL Git HTTPS hoặc thư mục cục bộ',
      ),
      footer: translate('Add', 'Thêm'),
      detail: [
        translate(
          'Connect any marketplace containing marketplace.json via GitHub (owner/repo), HTTPS Git URL, or local path.',
          'Kết nối kho có marketplace.json qua GitHub (owner/repo), URL Git HTTPS hoặc đường dẫn cục bộ.',
        ),
      ],
    });
  }

  return {options, byValue};
}

export type MarketplaceActionKind = 'browse' | 'refresh' | 'remove';

export function MarketplaceActionsDialog(props: {
  marketplace: PluginMarketplaceView;
  installedIds: ReadonlySet<string>;
  notice?: OpenDialogStatusNotice;
  busy?: boolean;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onAction: (action: MarketplaceActionKind) => void;
  onClose: () => void;
}) {
  const translate = useTranslateText();
  const options = createMemo<OpenDialogSelectOption<MarketplaceActionKind>[]>(() => {
    const mkt = props.marketplace;
    return [
      {
        id: 'mkt-action:browse',
        value: 'browse',
        title: translate('Browse marketplace', 'Duyệt kho plugin'),
        description: translate(
          `Browse ${mkt.plugins.length} ${mkt.plugins.length === 1 ? 'plugin' : 'plugins'} in ${safeText(mkt.name)}`,
          `Duyệt ${mkt.plugins.length} plugin trong ${safeText(mkt.name)}`,
        ),
        footer: translate('Browse', 'Duyệt'),
        footerTone: 'accent',
      },
      {
        id: 'mkt-action:refresh',
        value: 'refresh',
        title: translate('Refresh marketplace', 'Làm mới kho plugin'),
        description: translate(
          `Fetch latest catalog index from ${safeText(mkt.source)}`,
          `Tải chỉ mục danh mục mới nhất từ ${safeText(mkt.source)}`,
        ),
        footer: translate('Refresh', 'Làm mới'),
      },
      {
        id: 'mkt-action:remove',
        value: 'remove',
        title: translate('Remove marketplace', 'Bỏ đăng ký kho plugin'),
        description: translate(
          'Unregister this catalog (already installed plugins remain on disk)',
          'Bỏ đăng ký kho này. Plugin đã cài vẫn được giữ trên đĩa.',
        ),
        footer: translate('Remove', 'Bỏ đăng ký'),
        footerTone: 'error',
      },
    ];
  });

  return (
    <OpenDialogSelect<MarketplaceActionKind>
      title={props.marketplace.name}
      subtitle={translate(
        `[${props.marketplace.format}] · ${props.marketplace.plugins.length} plugins`,
        `[${props.marketplace.format}] · ${props.marketplace.plugins.length} plugin`,
      )}
      filterable={false}
      options={options()}
      detailLines={() => buildMarketplaceDetailLines(props.marketplace, props.installedIds, translate)}
      notice={props.notice}
      selectLabel={translate('run', 'chạy')}
      closeLabel={translate('esc back', 'esc quay lại')}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive !== false && !props.busy}
      onSelect={opt => props.onAction(opt.value)}
      onClose={props.onClose}
    />
  );
}

export function AddMarketplacePromptDialog(props: {
  error?: string;
  busy?: boolean;
  busyText?: string;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onChange?: (value: string) => void;
  onConfirm: (source: string) => void;
  onCancel: () => void;
}) {
  const translate = useTranslateText();
  return (
    <OpenDialogPrompt
      title={translate('Add Marketplace', 'Thêm kho plugin')}
      subtitle={translate('GitHub · HTTPS Git URL · Local path', 'GitHub · URL Git HTTPS · Đường dẫn cục bộ')}
      description={[
        translate(
          'Register a plugin marketplace from GitHub (owner/repo), HTTPS Git URL, or local directory containing marketplace.json.',
          'Đăng ký kho plugin từ GitHub (owner/repo), URL Git HTTPS hoặc thư mục cục bộ có marketplace.json.',
        ),
        translate(
          'Security: registering a marketplace only indexes metadata; plugins still require explicit install and SHA-256 trust.',
          'Đăng ký kho chỉ lập chỉ mục siêu dữ liệu. Bạn vẫn cần chủ động cài plugin và phê duyệt mã SHA-256.',
        ),
      ]}
      placeholder={translate(
        'anthropics/claude-plugins-official, https://host/org/repo.git, or /local/path',
        'anthropics/claude-plugins-official, https://host/org/repo.git hoặc /local/path',
      )}
      submitLabel={translate('Add', 'Thêm')}
      error={props.error}
      busy={props.busy}
      busyText={props.busyText ?? translate('Adding marketplace…', 'Đang thêm kho plugin…')}
      actions={[
        {
          id: 'fill-official',
          title: translate('use official', 'dùng kho chính thức'),
          keybind: 'ctrl+o',
          chord: 'ctrl+o',
          onTrigger: ({setValue}) => setValue(OFFICIAL_CLAUDE_MARKETPLACE),
        },
      ]}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onChange={props.onChange}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    />
  );
}

export function MarketplaceRemoveConfirmDialog(props: {
  marketplace: PluginMarketplaceView;
  installedIds?: ReadonlySet<string>;
  error?: string;
  busy?: boolean;
  busyText?: string;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const translate = useTranslateText();
  const ui = useUiTheme();
  const details = createMemo(() => buildMarketplaceDetailLines(props.marketplace, props.installedIds, translate));

  return (
    <OpenDialogConfirm
      title={translate(
        `Remove marketplace ${safeText(props.marketplace.name)}?`,
        `Bỏ đăng ký kho plugin ${safeText(props.marketplace.name)}?`,
      )}
      subtitle={`[${props.marketplace.format}]`}
      message={translate(
        `Unregister "${safeText(props.marketplace.name)}" from your marketplace list. Already installed plugins remain untouched on disk.`,
        `Bỏ đăng ký “${safeText(props.marketplace.name)}” khỏi danh sách kho. Plugin đã cài vẫn được giữ trên đĩa.`,
      )}
      details={details()}
      confirmLabel={translate('Remove', 'Bỏ đăng ký')}
      cancelLabel={translate('Cancel', 'Hủy')}
      confirmTone="error"
      defaultFocus="cancel"
      busy={props.busy}
      busyText={props.busyText ?? translate('Removing marketplace…', 'Đang bỏ đăng ký kho plugin…')}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    >
      <Show when={props.error}>
        {err => (
          <For each={wrapText(safeText(err()), Math.max(16, props.width - 8))}>
            {line => <Text color={ui.color('error')}>{line}</Text>}
          </For>
        )}
      </Show>
    </OpenDialogConfirm>
  );
}

/** Backwards-compatible OpenDialogSelect wrapper for external test imports. */
export function MarketplaceBrowserView(props: {
  marketplace: PluginMarketplaceView;
  marketplaces?: readonly PluginMarketplaceView[];
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  marketplaceCount: number;
  embedded?: boolean;
  feedback: PluginFeedback | null;
  filtering: boolean;
  query: string;
  windowed: FilterableListWindow<PluginMarketplaceEntryView>;
  cursor: number;
  selectedEntry: PluginMarketplaceEntryView | undefined;
  installedIds: ReadonlySet<string>;
  busy: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onFooterBack?: () => void;
  onSelectMarketplace?: (name: string) => void;
  onStartSearch?: () => void;
  onRefresh?: () => void;
  onSwitchNextMarketplace?: () => void;
  onCursorChange: (index: number) => void;
}) {
  const translate = useTranslateText();
  const options = createMemo<OpenDialogSelectOption<string>[]>(() =>
    props.marketplace.plugins.map(entry => {
      const qualified = `${entry.name}@${props.marketplace.name}`;
      const installed = props.installedIds.has(qualified) || props.installedIds.has(entry.name);
      return {
        id: qualified,
        value: qualified,
        title: entry.name,
        description: safeText(entry.description || entry.sourceSummary),
        category: entry.category ? safeText(entry.category) : undefined,
        footer: installed ? translate('Installed ✓', 'Đã cài ✓') : translate('Available', 'Có thể cài'),
        footerTone: installed ? 'success' : undefined,
      };
    }),
  );

  return (
    <OpenDialogSelect
      title={translate(
        `Marketplace · ${safeText(props.marketplace.name)}`,
        `Kho plugin · ${safeText(props.marketplace.name)}`,
      )}
      placeholder={translate(
        `Search ${props.marketplace.plugins.length} plugins in ${safeText(props.marketplace.name)}…`,
        `Tìm trong ${props.marketplace.plugins.length} plugin của ${safeText(props.marketplace.name)}…`,
      )}
      options={options()}
      query={props.query}
      notice={props.feedback ?? undefined}
      closeLabel={translate('esc back', 'esc quay lại')}
      width={props.width}
      embedded={props.embedded}
      isActive={!props.busy}
      onClose={() => (props.onBack ?? props.onFooterBack)?.()}
    />
  );
}

/** Backwards-compatible OpenDialogSelect wrapper for external test imports. */
export function MarketplaceManageView(props: {
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  installedIds?: ReadonlySet<string>;
  feedback: PluginFeedback | null;
  cursor: number;
  items: readonly MarketplaceManageRow[];
  busy: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onAdd?: () => void;
  onRefreshAll?: () => void;
  onFooterBack?: () => void;
  onCursorChange: (index: number) => void;
}) {
  const translate = useTranslateText();
  const options = createMemo<OpenDialogSelectOption<string>[]>(() =>
    props.items.map(row =>
      row.kind === 'mkt'
        ? {
            id: `mkt:${row.marketplace.name}`,
            value: row.marketplace.name,
            title: row.marketplace.name,
            description: safeText(row.marketplace.description || row.marketplace.source),
            footer: translate(`${row.marketplace.plugins.length} plugins`, `${row.marketplace.plugins.length} plugin`),
            footerTone: row.marketplace.plugins.length > 0 ? 'path' : 'warning',
            detail: buildMarketplaceDetailLines(row.marketplace, props.installedIds, translate),
          }
        : {
            id: row.id,
            value: row.id,
            title: row.label,
          },
    ),
  );

  return (
    <OpenDialogSelect
      title={translate('Marketplaces', 'Kho plugin')}
      placeholder={translate('Search marketplaces…', 'Tìm kho plugin…')}
      options={options()}
      notice={props.feedback ?? undefined}
      closeLabel={translate('esc back', 'esc quay lại')}
      width={props.width}
      isActive={!props.busy}
      onClose={() => (props.onBack ?? props.onFooterBack)?.()}
    />
  );
}
