/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import {isCatalogItemInstalled} from '../model/browse-starters';
import {pluginNeedsTrust} from '../model/detail-model';
import type {VisiblePluginTab} from '../types';
import type {PluginActionsController} from '../hooks/use-plugin-actions';
import type {PluginsController} from '../hooks/use-plugins-controller';

export interface PluginTabsViewProps {
  controller: PluginsController;
  actions: PluginActionsController;
  embedded?: boolean;
}

export function PluginTabsView(props: PluginTabsViewProps) {
  const translate = () => props.controller.translate;

  return (
    <Show
      when={props.controller.snapshot().supported}
      fallback={
        <OpenDialogSelect
          title={translate()('Plugins', 'Plugin')}
          filterable={false}
          options={[]}
          emptyText={translate()('Not implemented', 'Chưa hỗ trợ')}
          width={props.controller.effectiveWidth()}
          embedded={props.embedded}
          isActive={props.controller.mainActive()}
          onClose={props.controller.closeDialog}
        />
      }
    >
      <Switch>
        <Match when={props.controller.tab() === 'Installed'}>
          <OpenDialogSelect<string, VisiblePluginTab>
            title={translate()('Plugins', 'Plugin')}
            placeholder={
              props.controller.plugins().length > 0
                ? translate()(
                    `Search ${props.controller.plugins().length} installed ${props.controller.plugins().length === 1 ? 'plugin' : 'plugins'}…`,
                    `Tìm trong ${props.controller.plugins().length} plugin đã cài…`,
                  )
                : translate()('Search installed plugins…', 'Tìm plugin đã cài…')
            }
            tabs={props.controller.visibleTabs()}
            selectedTab={props.controller.tab()}
            onSelectTab={props.controller.switchTab}
            options={props.controller.installedBuilt().options}
            query={props.controller.installedQuery()}
            onQueryChange={props.controller.setInstalledQuery}
            emptyText={translate()(
              'No plugins installed yet. Press Tab to browse catalog or Ctrl+A to install from spec.',
              'Chưa có plugin nào. Nhấn Tab để duyệt danh mục hoặc Ctrl+A để cài từ nguồn.',
            )}
            noMatchText={translate()(
              `No installed plugins match "${safeText(props.controller.installedQuery().trim())}". Press Esc to clear.`,
              `Không có plugin đã cài nào khớp với “${safeText(props.controller.installedQuery().trim())}”. Nhấn Esc để xóa bộ lọc.`,
            )}
            notice={props.controller.runner.notice()}
            spaceMode="whenEmpty"
            spaceLabel={active => {
              if (!active) return undefined;
              const p = props.controller.installedBuilt().byId.get(active.value);
              if (!p) return undefined;
              if (pluginNeedsTrust(p)) return translate()('approve trust', 'phê duyệt tin cậy');
              return p.enabled ? translate()('disable', 'tắt') : translate()('enable', 'bật');
            }}
            onSpace={opt => {
              const p = props.controller.installedBuilt().byId.get(opt.value);
              if (p) props.actions.handleSpaceToggleInstalled(p);
            }}
            selectLabel={translate()('actions', 'thao tác')}
            keybinds={props.actions.installedKeybinds()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            isActive={props.controller.mainActive()}
            onSelect={opt => {
              const p = props.controller.installedBuilt().byId.get(opt.value);
              if (p) props.controller.pushModal({kind: 'plugin-actions', pluginId: p.id});
            }}
            onClose={props.controller.closeDialog}
          />
        </Match>

        <Match when={props.controller.tab() === 'Browse'}>
          <OpenDialogSelect<string, VisiblePluginTab>
            title={translate()('Plugins', 'Plugin')}
            placeholder={
              props.controller.browseMarketplace() !== 'All'
                ? translate()(
                    `Search ${safeText(props.controller.browseMarketplace())} (${props.controller.activeBrowseItems().length} plugins)…`,
                    `Tìm trong ${safeText(props.controller.browseMarketplace())} (${props.controller.activeBrowseItems().length} plugin)…`,
                  )
                : props.controller.activeBrowseItems().length > 0
                  ? translate()(
                      `Search ${props.controller.activeBrowseItems().length} plugins & apps…`,
                      `Tìm trong ${props.controller.activeBrowseItems().length} plugin và ứng dụng…`,
                    )
                  : translate()('Search plugins & apps…', 'Tìm plugin và ứng dụng…')
            }
            tabs={props.controller.visibleTabs()}
            selectedTab={props.controller.tab()}
            onSelectTab={props.controller.switchTab}
            options={props.controller.browseOptions()}
            query={props.controller.browseQuery()}
            onQueryChange={props.controller.setBrowseQuery}
            loading={props.controller.browseLoading() && props.controller.activeBrowseItems().length === 0}
            loadingText={translate()(
              'Loading curated & marketplace plugins…',
              'Đang tải plugin đề xuất và plugin từ các kho…',
            )}
            emptyText={translate()(
              'No plugins found. Press Ctrl+G to search GitHub or Ctrl+A to install from spec.',
              'Không tìm thấy plugin. Nhấn Ctrl+G để tìm trên GitHub hoặc Ctrl+A để cài từ nguồn.',
            )}
            noMatchText={translate()(
              `No matches for "${safeText(props.controller.browseQuery().trim())}". Press Ctrl+G to search GitHub or Esc to clear.`,
              `Không có kết quả cho “${safeText(props.controller.browseQuery().trim())}”. Nhấn Ctrl+G để tìm GitHub hoặc Esc để xóa bộ lọc.`,
            )}
            notice={props.controller.runner.notice()}
            selectLabel={active => {
              if (!active) return translate()('install', 'cài');
              if (active.value.startsWith('__starter:')) return translate()('select', 'chọn');
              const item = props.controller.browseBuilt().byValue.get(active.value);
              if (!item) return translate()('select', 'chọn');
              return isCatalogItemInstalled(item, props.controller.installedIds())
                ? translate()('actions', 'thao tác')
                : translate()('install', 'cài');
            }}
            closeLabel={
              props.controller.browseQuery().length > 0
                ? translate()('esc clear', 'esc xóa bộ lọc')
                : props.controller.browseMarketplace() !== 'All'
                  ? translate()('esc all', 'esc bỏ lọc kho')
                  : 'esc'
            }
            keybinds={props.actions.browseKeybinds()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            isActive={props.controller.mainActive()}
            onSelect={opt => {
              if (opt.value === '__starter:official') {
                props.actions.addOfficialMarketplace();
                return;
              }
              if (opt.value === '__starter:install') {
                props.controller.pushModal({kind: 'install-spec'});
                return;
              }
              if (opt.value === '__starter:github') {
                props.controller.pushModal({
                  kind: 'github-search-prompt',
                  initialQuery: props.controller.browseQuery().trim() || undefined,
                });
                return;
              }
              const item = props.controller.browseBuilt().byValue.get(opt.value);
              if (item) props.actions.handleCatalogItemSelect(item);
            }}
            onClose={() => {
              if (props.controller.browseMarketplace() !== 'All') {
                props.controller.setBrowseMarketplace('All');
                return;
              }
              props.controller.closeDialog();
            }}
          />
        </Match>

        <Match when={props.controller.tab() === 'Import'}>
          <OpenDialogSelect<string, VisiblePluginTab>
            title={translate()('Plugins', 'Plugin')}
            placeholder={translate()(
              'Search plugins from Claude Code, Codex, Cursor…',
              'Tìm plugin từ Claude Code, Codex, Cursor…',
            )}
            tabs={props.controller.visibleTabs()}
            selectedTab={props.controller.tab()}
            onSelectTab={props.controller.switchTab}
            options={props.controller.importBuilt().options}
            query={props.controller.importQuery()}
            onQueryChange={props.controller.setImportQuery}
            loading={props.controller.importScan.scanning() && props.controller.importBuilt().options.length === 0}
            loadingText={translate()(
              'Scanning Claude Code, Codex, Cursor & Gemini CLI…',
              'Đang quét Claude Code, Codex, Cursor và Gemini CLI…',
            )}
            emptyText={translate()(
              'No plugins or marketplaces found in Claude Code, Codex, Cursor, or Gemini CLI. Press Ctrl+R to rescan.',
              'Không tìm thấy plugin hay kho plugin từ Claude Code, Codex, Cursor hoặc Gemini CLI. Nhấn Ctrl+R để quét lại.',
            )}
            noMatchText={translate()(
              `No import candidates match "${safeText(props.controller.importQuery().trim())}". Press Esc to clear.`,
              `Không có mục có thể nhập nào khớp với “${safeText(props.controller.importQuery().trim())}”. Nhấn Esc để xóa bộ lọc.`,
            )}
            notice={props.controller.runner.notice()}
            selectLabel={active => {
              if (!active) return translate()('import', 'nhập');
              const entry = props.controller.importBuilt().byKey.get(active.value);
              if (!entry) return translate()('select', 'chọn');
              if (entry.kind === 'candidate')
                return entry.candidate.alreadyInstalled
                  ? translate()('actions', 'thao tác')
                  : translate()('import', 'nhập');
              return entry.marketplace.alreadyRegistered
                ? translate()('browse', 'duyệt')
                : translate()('register', 'đăng ký');
            }}
            keybinds={props.actions.importKeybinds()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            isActive={props.controller.mainActive()}
            onSelect={opt => {
              const entry = props.controller.importBuilt().byKey.get(opt.value);
              if (!entry) return;
              if (entry.kind === 'candidate') {
                props.actions.handleImportCandidateSelect(entry.key, entry.candidate);
              } else {
                props.actions.handleImportMarketplaceSelect(entry.key, entry.marketplace);
              }
            }}
            onClose={props.controller.closeDialog}
          />
        </Match>

        <Match when={props.controller.tab() === 'Marketplaces'}>
          <OpenDialogSelect<string, VisiblePluginTab>
            title={translate()('Plugins', 'Plugin')}
            placeholder={
              props.controller.marketplaces().length > 0
                ? translate()(
                    `Search ${props.controller.marketplaces().length} registered ${props.controller.marketplaces().length === 1 ? 'marketplace' : 'marketplaces'}…`,
                    `Tìm trong ${props.controller.marketplaces().length} kho plugin đã đăng ký…`,
                  )
                : translate()('Search marketplaces…', 'Tìm kho plugin…')
            }
            tabs={props.controller.visibleTabs()}
            selectedTab={props.controller.tab()}
            onSelectTab={props.controller.switchTab}
            options={props.controller.marketplacesBuilt().options}
            query={props.controller.marketplacesQuery()}
            onQueryChange={props.controller.setMarketplacesQuery}
            emptyText={translate()(
              'No marketplaces configured. Press Ctrl+A to add one.',
              'Chưa có kho plugin nào. Nhấn Ctrl+A để thêm một kho.',
            )}
            noMatchText={translate()(
              `No marketplaces match "${safeText(props.controller.marketplacesQuery().trim())}". Press Esc to clear.`,
              `Không có kho plugin nào khớp với “${safeText(props.controller.marketplacesQuery().trim())}”. Nhấn Esc để xóa bộ lọc.`,
            )}
            notice={props.controller.runner.notice()}
            selectLabel={active => {
              if (!active) return translate()('actions', 'thao tác');
              const entry = props.controller.marketplacesBuilt().byValue.get(active.value);
              if (!entry || entry.kind === 'marketplace') return translate()('actions', 'thao tác');
              return 'add';
            }}
            keybinds={props.actions.marketplacesKeybinds()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            isActive={props.controller.mainActive()}
            onSelect={opt => {
              const entry = props.controller.marketplacesBuilt().byValue.get(opt.value);
              if (!entry) return;
              if (entry.kind === 'marketplace') {
                props.controller.pushModal({kind: 'marketplace-actions', marketplace: entry.marketplace.name});
              } else if (entry.kind === 'add-official') {
                props.actions.addOfficialMarketplace();
              } else {
                props.controller.pushModal({kind: 'add-marketplace'});
              }
            }}
            onClose={props.controller.closeDialog}
          />
        </Match>
      </Switch>
    </Show>
  );
}
