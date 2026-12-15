/** @jsxImportSource @opentui/solid */
import {createMemo, Match, Switch} from 'solid-js';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {OpenDialogTabs} from '../../../ui/dialog/open-dialog';
import type {OpenDialogSelectKeybind} from '../../../ui/dialog/open-dialog-select/types';
import {formatMcpOverviewSummary} from '../presentation-diagnostics';
import type {McpOpenTab} from './mcp-studio-tabs';
import {mcpServerSelectLabel, mcpServerSpaceLabel} from '../presentation';
import {catalogInstalledServer} from '../presentation-actions';
import type {BrowseOptionValue, ImportOptionValue, InstalledOptionValue} from '../types';
import type {McpManagerState} from '../hooks/use-mcp-manager';

export interface McpRootViewsProps {
  manager: McpManagerState;
  embedded?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}

export function McpRootViews(props: McpRootViewsProps) {
  const installedKeybinds = createMemo<readonly OpenDialogSelectKeybind<InstalledOptionValue>[]>(() => [
    {
      id: 'browse',
      chord: 'ctrl+b',
      title: props.manager.tr('browse', 'khám phá'),
      onTrigger: () => props.manager.switchRootTab('Browse'),
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: props.manager.tr('add', 'thêm'),
      onTrigger: () => {
        props.manager.setMessage('');
        props.manager.stack.push({kind: 'add-method'});
      },
    },
    {
      id: 'import',
      chord: 'ctrl+i',
      title: props.manager.tr('import', 'nhập'),
      onTrigger: () => props.manager.switchRootTab('Import'),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: props.manager.tr('paste', 'dán'),
      onTrigger: props.manager.triggerQuickPaste,
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: props.manager.tr('refresh', 'làm mới'),
      onTrigger: () => props.manager.actions.refresh(),
    },
  ]);

  const browseKeybinds = createMemo<readonly OpenDialogSelectKeybind<BrowseOptionValue>[]>(() => [
    {
      id: 'search-registry',
      chord: 'ctrl+s',
      title: props.manager.tr('search', 'tìm'),
      hidden: () =>
        !props.manager.browseQuery().trim() || props.manager.browseQuery().trim() === props.manager.lastQuery(),
      onTrigger: () => {
        const q = props.manager.browseQuery().trim();
        if (q) props.manager.actions.run({type: 'search', query: q});
      },
    },
    {
      id: 'import',
      chord: 'ctrl+i',
      title: props.manager.tr('import', 'nhập'),
      onTrigger: () => props.manager.switchRootTab('Import'),
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: props.manager.tr('add', 'thêm'),
      onTrigger: () => props.manager.stack.push({kind: 'add-method'}),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: props.manager.tr('paste', 'dán'),
      onTrigger: props.manager.triggerQuickPaste,
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: props.manager.tr('refresh', 'làm mới'),
      onTrigger: () =>
        props.manager.actions.run(
          props.manager.lastQuery() ? {type: 'search', query: props.manager.lastQuery()} : {type: 'recommended'},
        ),
    },
  ]);

  const importKeybinds = createMemo<readonly OpenDialogSelectKeybind<ImportOptionValue>[]>(() => [
    {
      id: 'browse',
      chord: 'ctrl+b',
      title: props.manager.tr('browse', 'khám phá'),
      onTrigger: () => props.manager.switchRootTab('Browse'),
    },
    {
      id: 'rescan',
      chord: 'ctrl+r',
      title: props.manager.tr('rescan', 'quét lại'),
      onTrigger: props.manager.rescan,
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: props.manager.tr('add', 'thêm'),
      onTrigger: () => props.manager.stack.push({kind: 'add-method'}),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: props.manager.tr('paste', 'dán'),
      onTrigger: props.manager.triggerQuickPaste,
    },
  ]);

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
          tabs={props.manager.yieldTabToParent() ? undefined : props.manager.openTabs()}
          selectedTab={props.manager.yieldTabToParent() ? undefined : props.manager.rootTab()}
          onSelectTab={props.manager.yieldTabToParent() ? undefined : props.manager.switchRootTab}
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
          spaceLabel={active => {
            if (!active || active.value.kind !== 'server') return undefined;
            const srv = props.manager.serverByName(active.value.name);
            return mcpServerSpaceLabel(
              srv,
              props.manager.actions.pendingServers().has(active.value.name),
              props.manager.tr,
            );
          }}
          onSpace={opt => {
            if (opt.value.kind === 'server') props.manager.handleSpaceToggleServer(opt.value.name);
          }}
          selectLabel={active => {
            if (!active) return props.manager.tr('select', 'chọn');
            if (active.value.kind === 'server')
              return mcpServerSelectLabel(props.manager.serverByName(active.value.name), props.manager.tr);
            if (active.value.kind === 'problems') return props.manager.tr('inspect', 'xem chi tiết');
            if (active.value.kind === 'refresh') return props.manager.tr('retry', 'thử lại');
            return props.manager.tr('open', 'mở');
          }}
          onHighlight={opt => {
            if (opt?.value.kind === 'server') props.manager.setReturnServerName(opt.value.name);
          }}
          onSelect={opt => {
            const val = opt.value;
            if (val.kind === 'server') return props.manager.handleEnterServer(val.name);
            if (val.kind === 'problems') return props.manager.stack.push({kind: 'problems'});
            if (val.kind === 'browse') return props.manager.switchRootTab('Browse');
            if (val.kind === 'paste') return props.manager.openPaste('', false);
            if (val.kind === 'add-manual') return props.manager.stack.push({kind: 'add-method'});
            if (val.kind === 'import') {
              if (props.manager.importNewCount() > 0) props.manager.openImportReview();
              else props.manager.switchRootTab('Import');
              return;
            }
            if (val.kind === 'recommended-entry') return props.manager.chooseCatalogEntry(val.entry);
            if (val.kind === 'refresh') return props.manager.actions.refresh();
          }}
          onRawPaste={props.manager.handleRawPasteOnRoot}
          keybinds={installedKeybinds()}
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
          tabs={props.manager.openTabs()}
          selectedTab={props.manager.rootTab()}
          onSelectTab={props.manager.switchRootTab}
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
          selectLabel={active => {
            if (!active) return props.manager.tr('select', 'chọn');
            if (active.value.kind === 'search') return props.manager.tr('search', 'tìm');
            if (active.value.kind === 'next-page') return props.manager.tr('load more', 'tải thêm');
            if (active.value.kind === 'reset-popular') return 'reset';
            const installed = catalogInstalledServer(active.value.entry, props.manager.servers());
            return installed ? 'manage' : props.manager.tr('install', 'cài');
          }}
          onSelect={opt => {
            const val = opt.value;
            if (val.kind === 'entry') return props.manager.chooseCatalogEntry(val.entry);
            if (val.kind === 'search') return props.manager.actions.run({type: 'search', query: val.query});
            if (val.kind === 'next-page')
              return props.manager.actions.run({
                type: 'search',
                query: props.manager.lastQuery(),
                cursor: props.manager.nextCursor(),
              });
            if (val.kind === 'reset-popular') {
              props.manager.setBrowseQuery('');
              props.manager.actions.run({type: 'recommended'});
            }
          }}
          onRawPaste={props.manager.handleRawPasteOnRoot}
          keybinds={browseKeybinds()}
          readClipboard={props.readClipboard}
          closeLabel={
            props.manager.browseQuery()
              ? props.manager.tr('esc clear', 'esc xóa')
              : props.manager.lastQuery()
                ? props.manager.tr('esc popular', 'esc máy chủ phổ biến')
                : props.manager.tr('esc back', 'esc quay lại')
          }
          onClose={() => {
            if (props.manager.lastQuery()) {
              props.manager.setBrowseQuery('');
              props.manager.actions.run({type: 'recommended'});
              return;
            }
            props.manager.switchRootTab('Installed');
          }}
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
          tabs={props.manager.openTabs()}
          selectedTab={props.manager.rootTab()}
          onSelectTab={props.manager.switchRootTab}
          options={props.manager.importOptions()}
          query={props.manager.importQuery()}
          onQueryChange={props.manager.setImportQuery}
          notice={props.manager.rootNotice()}
          spaceMode="off"
          selectLabel={active => {
            if (!active) return props.manager.tr('select', 'chọn');
            if (active.value.kind === 'rescan') return 'scan';
            if (active.value.kind === 'review-all' || active.value.kind === 'source')
              return props.manager.tr('review', 'kiểm tra');
            return props.manager.tr('open', 'mở');
          }}
          onSelect={opt => {
            const val = opt.value;
            if (val.kind === 'review-all') return props.manager.openImportReview();
            if (val.kind === 'source') return props.manager.openImportReview(val.sourceId);
            if (val.kind === 'rescan') return props.manager.rescan();
            if (val.kind === 'browse') return props.manager.switchRootTab('Browse');
            if (val.kind === 'paste') return props.manager.openPaste('', false);
            if (val.kind === 'add-manual') return props.manager.stack.push({kind: 'add-method'});
          }}
          onRawPaste={props.manager.handleRawPasteOnRoot}
          keybinds={importKeybinds()}
          readClipboard={props.readClipboard}
          closeLabel={
            props.manager.importQuery()
              ? props.manager.tr('esc clear', 'esc xóa')
              : props.manager.tr('esc back', 'esc quay lại')
          }
          onClose={() => props.manager.switchRootTab('Installed')}
        />
      </Match>
    </Switch>
  );
}
