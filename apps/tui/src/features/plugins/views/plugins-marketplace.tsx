/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {PluginMarketplaceEntryView, PluginMarketplaceView} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import type {FilterableListWindow} from '../../../ui/input/use-filterable-list';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {buildMarketplaceDetailLines} from '../model/marketplace-model';
import type {MarketplaceManageRow, PluginFeedback} from '../types';

/** Wrapper OpenDialogSelect tương thích ngược cho các import test bên ngoài. */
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

/** Wrapper OpenDialogSelect tương thích ngược cho các import test bên ngoài. */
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
