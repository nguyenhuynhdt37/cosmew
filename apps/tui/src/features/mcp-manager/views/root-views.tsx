/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {OpenDialogTabs} from '../../../ui/dialog/open-dialog';
import type {McpOpenTab} from '../logic/studio-tabs';
import {formatMcpOverviewSummary} from '../presentation-diagnostics';
import type {BrowseOptionValue, ImportOptionValue, InstalledOptionValue} from '../types';
import type {McpManagerState} from '../hooks/use-mcp-manager';

export interface McpRootViewsProps {
  manager: McpManagerState;
  embedded?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}

export function McpRootViews(props: McpRootViewsProps) {
  const tabStripTabs = () => (props.manager.yieldTabToParent() ? undefined : props.manager.openTabs());
  const tabStripSelected = () => (props.manager.yieldTabToParent() ? undefined : props.manager.rootTab());
  const tabStripOnSelect = () => (props.manager.yieldTabToParent() ? undefined : props.manager.switchRootTab);
  const embeddedTabStrip = () =>
    props.manager.yieldTabToParent() ? (
      <OpenDialogTabs
        tabs={props.manager.openTabs()}
        selected={props.manager.rootTab()}
        onSelect={props.manager.switchRootTab}
        width={props.manager.size.width}
        isActive={!props.manager.task.busy()}
      />
    ) : undefined;

  return (
    <Switch>
      <Match when={props.manager.rootTab() === 'Installed'}>
        <OpenDialogSelect<InstalledOptionValue, McpOpenTab>
          width={props.manager.size.width}
          embedded={props.embedded}
          isActive={!props.manager.task.busy()}
          title={props.manager.tr('MCP servers', 'Máy chủ MCP')}
          subtitle={formatMcpOverviewSummary(props.manager.servers(), props.manager.justAdded(), props.manager.tr)}
          searchInTitle
          placeholder={props.manager.tr('Search MCP servers…', 'Tìm máy chủ MCP…')}
          tabs={tabStripTabs()}
          selectedTab={tabStripSelected()}
          onSelectTab={tabStripOnSelect()}
          subheader={embeddedTabStrip()}
          options={props.manager.installedOptions()}
          current={props.manager.rootCurrentConnected()}
          query={props.manager.installedQuery()}
          onQueryChange={props.manager.setInstalledQuery}
          loading={!props.manager.snapshot() && !props.manager.loadError()}
          loadingText={props.manager.tr('Loading MCP servers…', 'Đang tải máy chủ MCP…')}
          emptyText={props.manager.tr('No MCP servers configured.', 'Chưa cấu hình máy chủ MCP nào.')}
          notice={props.manager.rootNotice()}
          spaceMode="always"
          spaceLabel={props.manager.installedSpaceLabel}
          onSpace={props.manager.handleSpaceInstalled}
          selectLabel={props.manager.installedSelectLabel}
          onHighlight={props.manager.handleHighlightInstalled}
          onSelect={props.manager.handleSelectInstalled}
          onRawPaste={props.manager.handleRawPasteOnRoot}
          keybinds={props.manager.installedKeybinds()}
          readClipboard={props.readClipboard}
          onClose={props.manager.closeDialog}
        />
      </Match>

      <Match when={props.manager.rootTab() === 'Browse'}>
        <OpenDialogSelect<BrowseOptionValue, McpOpenTab>
          width={props.manager.size.width}
          embedded={props.embedded}
          isActive={!props.manager.task.busy()}
          title={props.manager.tr('Browse MCP registry', 'Khám phá danh mục MCP')}
          searchInTitle
          skipFilter
          placeholder={props.manager.tr('Search MCP registry…', 'Tìm trong danh mục MCP…')}
          tabs={tabStripTabs()}
          selectedTab={tabStripSelected()}
          onSelectTab={tabStripOnSelect()}
          subheader={embeddedTabStrip()}
          options={props.manager.browseOptions()}
          query={props.manager.browseQuery()}
          onQueryChange={props.manager.setBrowseQuery}
          loading={props.manager.entries().length === 0 && props.manager.task.busy()}
          loadingText={props.manager.tr('Loading MCP directory…', 'Đang tải danh mục MCP…')}
          emptyText={
            props.manager.lastQuery()
              ? props.manager.tr(
                  `No MCP servers matched "${props.manager.lastQuery()}".`,
                  `Không tìm thấy máy chủ MCP khớp với "${props.manager.lastQuery()}".`,
                )
              : props.manager.tr('No popular MCP servers available.', 'Chưa có máy chủ MCP phổ biến.')
          }
          notice={props.manager.rootNotice()}
          spaceMode="off"
          selectLabel={props.manager.browseSelectLabel}
          onSelect={props.manager.handleSelectBrowse}
          onRawPaste={props.manager.handleRawPasteOnRoot}
          keybinds={props.manager.browseKeybinds()}
          readClipboard={props.readClipboard}
          closeLabel={
            props.manager.browseQuery()
              ? props.manager.tr('esc clear', 'esc xóa')
              : props.manager.lastQuery()
                ? props.manager.tr('esc popular', 'esc máy chủ phổ biến')
                : props.manager.tr('esc back', 'esc quay lại')
          }
          onClose={props.manager.handleCloseBrowse}
        />
      </Match>

      <Match when={props.manager.rootTab() === 'Import'}>
        <OpenDialogSelect<ImportOptionValue, McpOpenTab>
          width={props.manager.size.width}
          embedded={props.embedded}
          isActive={!props.manager.task.busy()}
          title={props.manager.tr('Import MCP servers', 'Nhập máy chủ MCP')}
          searchInTitle
          placeholder={props.manager.tr('Filter detected apps…', 'Lọc các ứng dụng đã phát hiện…')}
          tabs={tabStripTabs()}
          selectedTab={tabStripSelected()}
          onSelectTab={tabStripOnSelect()}
          subheader={embeddedTabStrip()}
          options={props.manager.importOptions()}
          query={props.manager.importQuery()}
          onQueryChange={props.manager.setImportQuery}
          notice={props.manager.rootNotice()}
          spaceMode="off"
          selectLabel={props.manager.importSelectLabel}
          onSelect={props.manager.handleSelectImport}
          onRawPaste={props.manager.handleRawPasteOnRoot}
          keybinds={props.manager.importKeybinds()}
          readClipboard={props.readClipboard}
          closeLabel={
            props.manager.importQuery()
              ? props.manager.tr('esc clear', 'esc xóa')
              : props.manager.tr('esc back', 'esc quay lại')
          }
          onClose={props.manager.handleCloseImport}
        />
      </Match>
    </Switch>
  );
}
