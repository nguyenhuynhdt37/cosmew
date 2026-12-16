import {createMemo, type Accessor, type Setter} from 'solid-js';
import type {McpCatalogItem, McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {McpTranslate} from '../copy';
import type {McpOpenTab} from '../logic/studio-tabs';
import {mcpServerSelectLabel, mcpServerSpaceLabel} from '../presentation';
import {catalogInstalledServer} from '../presentation-actions';
import type {BrowseOptionValue, ImportOptionValue, InstalledOptionValue, McpStep} from '../types';

export interface McpRootHandlersDeps {
  tr: McpTranslate;
  stack: {push: (step: McpStep) => void};
  servers: () => McpManagedServer[];
  serverByName: (name: string) => McpManagedServer | undefined;
  pendingServers: Accessor<ReadonlySet<string>>;
  browseQuery: Accessor<string>;
  setBrowseQuery: Setter<string>;
  lastQuery: Accessor<string>;
  nextCursor: Accessor<string | undefined>;
  importNewCount: Accessor<number>;
  setMessage: Setter<string>;
  setReturnServerName: Setter<string | undefined>;
  switchRootTab: (tab: McpOpenTab) => void;
  triggerQuickPaste: () => void;
  openPaste: (snippet?: string, autoParse?: boolean) => void;
  openImportReview: (sourceId?: string) => void;
  chooseCatalogEntry: (entry: McpCatalogItem) => void;
  handleSpaceToggleServer: (name: string) => void;
  handleEnterServer: (name: string) => void;
  rescan: () => void;
  refresh: () => void;
  runAction: (action: McpManagementAction) => void;
}

export function useMcpRootHandlers(deps: McpRootHandlersDeps) {
  const {tr} = deps;

  const installedKeybinds = createMemo<readonly OpenDialogSelectKeybind<InstalledOptionValue>[]>(() => [
    {
      id: 'browse',
      chord: 'ctrl+b',
      title: tr('browse', 'khám phá'),
      onTrigger: () => deps.switchRootTab('Browse'),
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: tr('add', 'thêm'),
      onTrigger: () => {
        deps.setMessage('');
        deps.stack.push({kind: 'add-method'});
      },
    },
    {
      id: 'import',
      chord: 'ctrl+i',
      title: tr('import', 'nhập'),
      onTrigger: () => deps.switchRootTab('Import'),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: tr('paste', 'dán'),
      onTrigger: deps.triggerQuickPaste,
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: tr('refresh', 'làm mới'),
      onTrigger: deps.refresh,
    },
  ]);

  const browseKeybinds = createMemo<readonly OpenDialogSelectKeybind<BrowseOptionValue>[]>(() => [
    {
      id: 'search-registry',
      chord: 'ctrl+s',
      title: tr('search', 'tìm'),
      hidden: () => !deps.browseQuery().trim() || deps.browseQuery().trim() === deps.lastQuery(),
      onTrigger: () => {
        const q = deps.browseQuery().trim();
        if (q) deps.runAction({type: 'search', query: q});
      },
    },
    {
      id: 'import',
      chord: 'ctrl+i',
      title: tr('import', 'nhập'),
      onTrigger: () => deps.switchRootTab('Import'),
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: tr('add', 'thêm'),
      onTrigger: () => deps.stack.push({kind: 'add-method'}),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: tr('paste', 'dán'),
      onTrigger: deps.triggerQuickPaste,
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: tr('refresh', 'làm mới'),
      onTrigger: () =>
        deps.runAction(deps.lastQuery() ? {type: 'search', query: deps.lastQuery()} : {type: 'recommended'}),
    },
  ]);

  const importKeybinds = createMemo<readonly OpenDialogSelectKeybind<ImportOptionValue>[]>(() => [
    {
      id: 'browse',
      chord: 'ctrl+b',
      title: tr('browse', 'khám phá'),
      onTrigger: () => deps.switchRootTab('Browse'),
    },
    {
      id: 'rescan',
      chord: 'ctrl+r',
      title: tr('rescan', 'quét lại'),
      onTrigger: deps.rescan,
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: tr('add', 'thêm'),
      onTrigger: () => deps.stack.push({kind: 'add-method'}),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: tr('paste', 'dán'),
      onTrigger: deps.triggerQuickPaste,
    },
  ]);

  const installedSpaceLabel = (active: OpenDialogSelectOption<InstalledOptionValue> | undefined) => {
    if (!active || active.value.kind !== 'server') return undefined;
    const srv = deps.serverByName(active.value.name);
    return mcpServerSpaceLabel(srv, deps.pendingServers().has(active.value.name), tr);
  };

  const installedSelectLabel = (active: OpenDialogSelectOption<InstalledOptionValue> | undefined) => {
    if (!active) return tr('select', 'chọn');
    if (active.value.kind === 'server') return mcpServerSelectLabel(deps.serverByName(active.value.name), tr);
    if (active.value.kind === 'problems') return tr('inspect', 'xem chi tiết');
    if (active.value.kind === 'refresh') return tr('retry', 'thử lại');
    return tr('open', 'mở');
  };

  const browseSelectLabel = (active: OpenDialogSelectOption<BrowseOptionValue> | undefined) => {
    if (!active) return tr('select', 'chọn');
    if (active.value.kind === 'search') return tr('search', 'tìm');
    if (active.value.kind === 'next-page') return tr('load more', 'tải thêm');
    if (active.value.kind === 'reset-popular') return 'reset';
    const installed = catalogInstalledServer(active.value.entry, deps.servers());
    return installed ? 'manage' : tr('install', 'cài');
  };

  const importSelectLabel = (active: OpenDialogSelectOption<ImportOptionValue> | undefined) => {
    if (!active) return tr('select', 'chọn');
    if (active.value.kind === 'rescan') return 'scan';
    if (active.value.kind === 'review-all' || active.value.kind === 'source') return tr('review', 'kiểm tra');
    return tr('open', 'mở');
  };

  const handleSpaceInstalled = (opt: OpenDialogSelectOption<InstalledOptionValue>) => {
    if (opt.value.kind === 'server') deps.handleSpaceToggleServer(opt.value.name);
  };

  const handleHighlightInstalled = (opt: OpenDialogSelectOption<InstalledOptionValue> | undefined) => {
    if (opt?.value.kind === 'server') deps.setReturnServerName(opt.value.name);
  };

  const handleSelectInstalled = (opt: OpenDialogSelectOption<InstalledOptionValue>) => {
    const val = opt.value;
    if (val.kind === 'server') return deps.handleEnterServer(val.name);
    if (val.kind === 'problems') return deps.stack.push({kind: 'problems'});
    if (val.kind === 'browse') return deps.switchRootTab('Browse');
    if (val.kind === 'paste') return deps.openPaste('', false);
    if (val.kind === 'add-manual') return deps.stack.push({kind: 'add-method'});
    if (val.kind === 'import') {
      if (deps.importNewCount() > 0) deps.openImportReview();
      else deps.switchRootTab('Import');
      return;
    }
    if (val.kind === 'recommended-entry') return deps.chooseCatalogEntry(val.entry);
    if (val.kind === 'refresh') return deps.refresh();
  };

  const handleSelectBrowse = (opt: OpenDialogSelectOption<BrowseOptionValue>) => {
    const val = opt.value;
    if (val.kind === 'entry') return deps.chooseCatalogEntry(val.entry);
    if (val.kind === 'search') return deps.runAction({type: 'search', query: val.query});
    if (val.kind === 'next-page') {
      return deps.runAction({
        type: 'search',
        query: deps.lastQuery(),
        cursor: deps.nextCursor(),
      });
    }
    if (val.kind === 'reset-popular') {
      deps.setBrowseQuery('');
      deps.runAction({type: 'recommended'});
    }
  };

  const handleSelectImport = (opt: OpenDialogSelectOption<ImportOptionValue>) => {
    const val = opt.value;
    if (val.kind === 'review-all') return deps.openImportReview();
    if (val.kind === 'source') return deps.openImportReview(val.sourceId);
    if (val.kind === 'rescan') return deps.rescan();
    if (val.kind === 'browse') return deps.switchRootTab('Browse');
    if (val.kind === 'paste') return deps.openPaste('', false);
    if (val.kind === 'add-manual') return deps.stack.push({kind: 'add-method'});
  };

  const handleCloseBrowse = () => {
    if (deps.lastQuery()) {
      deps.setBrowseQuery('');
      deps.runAction({type: 'recommended'});
      return;
    }
    deps.switchRootTab('Installed');
  };

  const handleCloseImport = () => deps.switchRootTab('Installed');

  return {
    installedKeybinds,
    browseKeybinds,
    importKeybinds,
    installedSpaceLabel,
    installedSelectLabel,
    browseSelectLabel,
    importSelectLabel,
    handleSpaceInstalled,
    handleHighlightInstalled,
    handleSelectInstalled,
    handleSelectBrowse,
    handleSelectImport,
    handleCloseBrowse,
    handleCloseImport,
  };
}
