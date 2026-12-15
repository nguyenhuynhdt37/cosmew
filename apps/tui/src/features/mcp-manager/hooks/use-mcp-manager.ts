import {createEffect, createMemo, createSignal} from 'solid-js';
import type {McpCatalogItem, McpManagerSnapshot} from '@cosmew/sdk';
import {useKeymap} from '../../../contexts/keymap';
import {useOverlay} from '../../../contexts/overlay';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText} from '../../../contexts/ui-language';
import {createDialogStack} from '../../../ui/dialog/dialog-stack';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {useDialogSize, useDialogTask, type DialogProps} from '../../../ui/dialog/picker-dialog';
import {useMcpImportSources} from '../discovery';
import {buildMcpOpenTabs, type McpOpenTab, type McpStudioTab} from '../views/mcp-studio-tabs';
import {serverStatus} from '../presentation';
import {initialRootTab, type InstalledOptionValue, type McpStep} from '../types';
import {useMcpManagerActions} from './use-mcp-actions';
import {useMcpFormFlow} from './use-mcp-form-flow';
import {createMcpSettlement} from './use-mcp-settlement';
import {buildBrowseOptions} from '../views/catalog-helpers';
import {buildImportOptions} from '../views/import-options';
import {buildInstalledOptions, importNewCountFromSources} from '../views/installed-options';

export interface UseMcpManagerInput extends DialogProps {
  fallback?: unknown;
  initialTab?: McpStudioTab;
  initialAdd?: boolean;
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  readClipboard?: () => Promise<string | undefined>;
}

export function useMcpManager(props: UseMcpManagerInput) {
  const tr = useTranslateText();
  const router = useOverlay();
  const terminal = useTerminalSize();
  const task = useDialogTask();
  const size = useDialogSize(props);

  const [snapshot, setSnapshot] = createSignal<McpManagerSnapshot>();
  const [loadError, setLoadError] = createSignal(false);
  const [rootTab, setRootTab] = createSignal<McpOpenTab>(initialRootTab(props.initialTab));
  const [installedQuery, setInstalledQuery] = createSignal('');
  const [browseQuery, setBrowseQuery] = createSignal('');
  const [importQuery, setImportQuery] = createSignal('');
  const [entries, setEntries] = createSignal<McpCatalogItem[]>([]);
  const [nextCursor, setNextCursor] = createSignal<string>();
  const [lastQuery, setLastQuery] = createSignal('');
  const [recommendedLoaded, setRecommendedLoaded] = createSignal(false);
  const [justAdded, setJustAdded] = createSignal<string[]>([]);
  const [pasteDraftText, setPasteDraftText] = createSignal('');
  const [discardFormOpen, setDiscardFormOpen] = createSignal(false);
  const [returnServerName, setReturnServerName] = createSignal<string>();
  const [message, setMessage] = createSignal('');
  const [noticeTone, setNoticeTone] = createSignal<'info' | 'success' | 'error'>('info');

  const stack = createDialogStack<McpStep>({kind: 'root'});
  if (props.initialAdd || props.initialTab === 'Add') {
    stack.push({kind: 'paste'});
  }

  const {sources, rescan} = useMcpImportSources(() => snapshot()?.servers);
  const servers = () => snapshot()?.servers ?? [];
  const serverByName = (name: string) => servers().find(item => item.name === name);
  const existingNames = () => servers().map(server => server.name);
  const importNewCount = createMemo(() => importNewCountFromSources(sources()));
  const compactHeight = () => (terminal().rows ?? 24) <= 16;

  const closeDialog = () => (props.onClose ?? router.close)();
  const acceptSnapshot = (latest: McpManagerSnapshot) => setSnapshot(latest);

  const openAuthFor = (serverName: string, autoTriggered = false, replace = false) => {
    setMessage('');
    setReturnServerName(serverName);
    const nextStep: McpStep = {kind: 'server-auth', serverName, autoTriggered};
    if (replace) stack.replace(nextStep);
    else stack.push(nextStep);
  };

  const openEnvFor = (serverName: string, initialKey?: string) => {
    setMessage('');
    setReturnServerName(serverName);
    stack.push({kind: 'server-env', serverName, initialKey});
  };

  const settlement = createMcpSettlement({
    tr,
    stack,
    setRootTab,
    setReturnServerName,
    setRecommendedLoaded,
    setJustAdded,
    setMessage,
    setNoticeTone,
    openEnvFor,
    openAuthFor,
  });

  const actions = useMcpManagerActions({
    taskRun: task.run,
    acceptSnapshot,
    setSnapshot,
    setLoadError,
    setEntries,
    setNextCursor,
    setLastQuery,
    setMessage,
    setNoticeTone,
    onActionSettled: settlement.onActionSettled,
  });

  const switchRootTab = (next: McpOpenTab) => {
    if (task.busy()) return;
    setMessage('');
    setRootTab(next);
    if (next === 'Browse' && (!recommendedLoaded() || lastQuery())) {
      setBrowseQuery('');
      setRecommendedLoaded(true);
      actions.run({type: 'recommended'});
    }
    if (next === 'Import') rescan();
  };

  createEffect(() => {
    if (
      stack.current().kind === 'root' &&
      rootTab() === 'Browse' &&
      snapshot() &&
      !recommendedLoaded() &&
      !task.busy() &&
      !lastQuery()
    ) {
      setRecommendedLoaded(true);
      actions.run({type: 'recommended'});
    }
  });

  // Auto-pop server-scoped views if the server disappears from snapshot (e.g. removed externally).
  createEffect(() => {
    const step = stack.current();
    if (
      (step.kind === 'server-actions' ||
        step.kind === 'server-error' ||
        step.kind === 'server-tools' ||
        step.kind === 'server-env' ||
        step.kind === 'server-auth') &&
      snapshot() &&
      !serverByName(step.serverName)
    ) {
      stack.reset({kind: 'root'});
    }
  });

  const activeQuery = () =>
    rootTab() === 'Installed' ? installedQuery() : rootTab() === 'Browse' ? browseQuery() : importQuery();

  createEffect(() => {
    const inSubstep = stack.depth() > 1 || discardFormOpen();
    const locked = inSubstep || rootTab() !== 'Installed' || activeQuery().length > 0;
    props.onSubflowChange?.(locked);
    props.onFullscreenChange?.(inSubstep);
  });

  const isSelfManagedTaskStep = () => {
    const kind = stack.current().kind;
    return kind === 'server-env' || kind === 'server-auth' || kind === 'paste' || kind === 'review';
  };

  const isFallback = () => Boolean(snapshot() && !snapshot()!.supported && props.fallback);

  useKeymap(
    {close: () => actions.cancelInFlight()},
    {isActive: () => !isFallback() && task.busy() && !isSelfManagedTaskStep()},
  );

  const flow = useMcpFormFlow({
    tr,
    taskBusy: task.busy,
    readClipboard: props.readClipboard,
    stack,
    snapshot,
    servers,
    serverByName,
    existingNames,
    sources,
    activeQuery,
    pendingServers: actions.pendingServers,
    runAction: actions.run,
    acceptSnapshot,
    handlePostConnect: settlement.handlePostConnect,
    setRootTab,
    setJustAdded,
    setPasteDraftText,
    setDiscardFormOpen,
    setReturnServerName,
    setMessage,
    setNoticeTone,
    openAuthFor,
  });

  const rootNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    const prog = actions.progress();
    if (prog) return {text: prog, tone: 'info', busy: true};
    if (message()) return {text: message(), tone: noticeTone()};
    return undefined;
  });

  const openTabs = createMemo(() =>
    buildMcpOpenTabs(
      {
        serverCount: servers().length,
        importCount: importNewCount(),
        browseCount: entries().length > 0 ? entries().length : undefined,
      },
      tr,
    ),
  );

  // When embedded at root Installed, render inner tabs via subheader so Tab yields to parent ExtensionsDialog (or stays locked while filtering).
  const yieldTabToParent = () => Boolean(props.embedded && stack.depth() === 1 && rootTab() === 'Installed');

  const installedOptions = createMemo(() =>
    buildInstalledOptions(
      {
        snapshot: snapshot(),
        loadError: loadError(),
        pendingServers: actions.pendingServers(),
        justAdded: justAdded(),
        recommendedEntries: entries(),
        importSources: sources(),
        compactHeight: compactHeight(),
      },
      tr,
    ),
  );

  const browseOptions = createMemo(() =>
    buildBrowseOptions(
      {
        entries: entries(),
        servers: servers(),
        query: browseQuery(),
        lastQuery: lastQuery(),
        nextCursor: nextCursor(),
        existingNames: existingNames(),
      },
      tr,
    ),
  );

  const importOptions = createMemo(() => buildImportOptions(sources(), tr));

  // Focus the returning server automatically when it is connected (keeps ● marker semantically true).
  const rootCurrentConnected = createMemo<InstalledOptionValue | undefined>(() => {
    const name = returnServerName();
    if (!name) return undefined;
    const srv = serverByName(name);
    if (!srv || serverStatus(srv, tr).kind !== 'connected') return undefined;
    return installedOptions().find(opt => opt.value.kind === 'server' && opt.value.name === name)?.value;
  });

  return {
    tr,
    task,
    size,
    stack,
    actions,
    snapshot,
    loadError,
    rootTab,
    installedQuery,
    setInstalledQuery,
    browseQuery,
    setBrowseQuery,
    importQuery,
    setImportQuery,
    entries,
    nextCursor,
    lastQuery,
    justAdded,
    pasteDraftText,
    setPasteDraftText,
    discardFormOpen,
    setDiscardFormOpen,
    setReturnServerName,
    message,
    setMessage,
    noticeTone,
    setNoticeTone,
    servers,
    serverByName,
    existingNames,
    importNewCount,
    rescan,
    isFallback,
    closeDialog,
    acceptSnapshot,
    openAuthFor,
    openEnvFor,
    switchRootTab,
    rootNotice,
    openTabs,
    yieldTabToParent,
    installedOptions,
    browseOptions,
    importOptions,
    rootCurrentConnected,
    ...flow,
  };
}

export type McpManagerState = ReturnType<typeof useMcpManager>;
