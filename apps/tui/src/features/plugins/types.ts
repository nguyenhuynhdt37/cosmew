import type {
  PluginCatalogItem,
  PluginImportCandidate,
  PluginImportMarketplaceCandidate,
  PluginImportSource,
  PluginMarketplaceView,
} from '@cosmew/contracts';
import type {OpenDialogStatusNotice} from '../../ui/dialog/open-dialog';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const PLUGIN_STUDIO_TABS = ['Installed', 'Browse', 'Install', 'Import', 'Marketplaces'] as const;
export type PluginStudioTab = (typeof PLUGIN_STUDIO_TABS)[number];

export type VisiblePluginTab = 'Installed' | 'Browse' | 'Import' | 'Marketplaces';

export const OFFICIAL_CLAUDE_MARKETPLACE = 'anthropics/claude-plugins-official';

export const PLUGIN_BROWSE_CATEGORIES = [
  'All',
  'Apps',
  'Development',
  'Security',
  'Productivity',
  'Design',
  'LSP',
] as const;

export type PluginBrowseCategory = (typeof PLUGIN_BROWSE_CATEGORIES)[number];

export interface PluginsDialogProps extends DialogProps {
  embedded?: boolean;
  initialTab?: PluginStudioTab;
  initialBrowseQuery?: string;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenMcp?: (serverName?: string) => void;
}

export type PluginDialogModal =
  | {kind: 'plugin-actions'; pluginId: string}
  | {kind: 'confirm-trust'; pluginId: string}
  | {kind: 'confirm-uninstall'; pluginId: string}
  | {kind: 'doctor'; pluginId: string}
  | {kind: 'rollback'; pluginId: string}
  | {kind: 'install-spec'; initialValue?: string}
  | {kind: 'github-search-prompt'; initialQuery?: string}
  | {kind: 'github-search-results'; query: string; entries: PluginCatalogItem[]}
  | {kind: 'add-marketplace'}
  | {kind: 'marketplace-actions'; marketplace: string}
  | {kind: 'confirm-remove-marketplace'; marketplace: string};

export type PluginFeedback = OpenDialogStatusNotice;

export type PluginActionKind =
  'approve-trust' | 'configure-mcp' | 'doctor' | 'update' | 'rollback' | 'toggle-enable' | 'revoke-trust' | 'uninstall';

export type MarketplaceActionKind = 'browse' | 'refresh' | 'remove';

export type MarketplaceManageRow =
  | {kind: 'mkt'; marketplace: PluginMarketplaceView}
  | {kind: 'action'; id: string; label: string; action: 'add_official' | 'add' | 'refresh_all' | 'back'};

export type MarketplaceListEntry =
  {kind: 'marketplace'; marketplace: PluginMarketplaceView} | {kind: 'add-official'} | {kind: 'add-custom'};

export type PluginImportEntry =
  | {kind: 'candidate'; key: string; source: PluginImportSource; candidate: PluginImportCandidate}
  | {kind: 'marketplace'; key: string; source: PluginImportSource; marketplace: PluginImportMarketplaceCandidate};
