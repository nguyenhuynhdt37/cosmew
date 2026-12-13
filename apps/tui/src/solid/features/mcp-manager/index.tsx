/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {
  McpCatalogItem,
  McpCatalogRecipe,
  McpImportCandidate,
  McpManagedServer,
  McpManagerSnapshot,
} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import {useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {
  createDialogStack,
  OpenDialogConfirm,
  OpenDialogSelect,
  OpenDialogTabs,
  type OpenDialogSelectKeybind,
  type OpenDialogStatusNotice,
} from '../../ui';
import {useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {AuthWizard} from './auth-wizard';
import {
  buildBrowseOptions,
  McpCatalogInstallView,
  McpCatalogRecipesView,
  type BrowseOptionValue,
} from './catalog-views';
import {formatMcpOverviewSummary} from './components';
import {useMcpImportSources} from './discovery';
import {EnvEditor} from './env-editor';
import {shortPath} from './import';
import {
  buildAddMethodOptions,
  buildImportOptions,
  buildInstalledOptions,
  importNewCountFromSources,
  useMcpManagerActions,
  type AddMethodOptionValue,
  type ImportOptionValue,
  type InstalledOptionValue,
} from './manager-views';
import {buildMcpOpenTabs, type McpOpenTab, type McpStudioTab} from './mcp-studio-tabs';
import {PasteSetup} from './paste';
import {
  catalogInstalledServer,
  looksLikeMcpSnippet,
  mcpServerSelectLabel,
  mcpServerSpaceLabel,
  serverStatus,
  suggestedServerName,
} from './presentation';
import {CandidateReview, type ReviewGroup} from './review';
import {
  McpProblemsView,
  McpServerActionsView,
  McpServerErrorView,
  McpServerToolsView,
  type McpConfirmRequest,
} from './server-detail';
import {
  buildEditServerForm,
  buildManualServerForm,
  OpenMcpFormDialog,
  submitMcpFormStep,
  type McpForm,
  type McpFormCallbacks,
} from './server-form';
import {DiscardForm} from './setup-ui';

type McpStep =
  | {kind: 'root'}
  | {kind: 'server-actions'; serverName: string}
  | {kind: 'server-error'; serverName: string}
  | {kind: 'server-tools'; serverName: string}
  | {kind: 'server-env'; serverName: string; initialKey?: string}
  | {kind: 'server-auth'; serverName: string; autoTriggered?: boolean}
  | {kind: 'server-form'; form: McpForm}
  | {kind: 'add-method'}
  | {kind: 'paste'; initialSnippet?: string; autoParse?: boolean}
  | {kind: 'review'; mode: 'paste' | 'import'; groups: ReviewGroup[]; problems?: string[]}
  | {kind: 'catalog-recipes'; catalog: McpCatalogItem}
  | {
      kind: 'catalog-install';
      catalog: McpCatalogItem;
      recipe: Exclude<McpCatalogRecipe, {kind: 'manual'}>;
      name: string;
    }
  | {kind: 'problems'}
  | {kind: 'confirm'; request: McpConfirmRequest; returnForm?: McpForm};

function initialRootTab(initialTab?: McpStudioTab): McpOpenTab {
  if (initialTab === 'Browse') return 'Browse';
  if (initialTab === 'Import') return 'Import';
  return 'Installed';
}

/** Presentation only: all operations use the injected SDK manager, never a process launcher. */
export function McpManagerDialog(
  props: DialogProps & {
    fallback?: JSX.Element;
    initialTab?: McpStudioTab;
    initialAdd?: boolean;
    embedded?: boolean;
    onClose?: () => void;
    onSubflowChange?: (locked: boolean) => void;
    onFullscreenChange?: (fullscreen: boolean) => void;
    readClipboard?: () => Promise<string | undefined>;
  },
) {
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

  const acceptSnapshot = (latest: McpManagerSnapshot) => {
    setSnapshot(latest);
  };

  const openPaste = (snippet = '', autoParse = false) => {
    setMessage('');
    setPasteDraftText(snippet);
    stack.push({kind: 'paste', initialSnippet: snippet, autoParse});
  };

  const openImportReview = (sourceFilterId?: string) => {
    const visible = sources().filter(
      src => (!sourceFilterId || src.id === sourceFilterId) && (src.candidates.length > 0 || src.problems.length > 0),
    );
    const targetSources = visible.length > 0 ? visible : sources();
    stack.push({
      kind: 'review',
      mode: 'import',
      groups: targetSources.map(source => ({
        label: `${source.label} · ${shortPath(source.path)}`,
        items: source.candidates.map(candidate => ({candidate, alreadyConfigured: candidate.alreadyConfigured})),
        problems: source.problems,
      })),
    });
  };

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

  const handlePostConnect = (
    server: McpManagedServer | undefined,
    opts?: {fromRoot?: boolean; fallbackMsg?: string},
  ) => {
    if (!server) {
      stack.reset({kind: 'root'});
      setRootTab('Installed');
      return;
    }
    setReturnServerName(server.name);
    const problem = describeMcpProblem(server, tr);
    if (problem?.fixAction === 'values') {
      const missingKey = /^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1];
      if (!opts?.fromRoot) {
        stack.reset({kind: 'root'});
        setRootTab('Installed');
      }
      openEnvFor(server.name, missingKey);
      return;
    }
    if (
      server.transport === 'http' &&
      (server.connection === 'needs-auth' ||
        ['needs-login', 'expired'].includes(server.auth.state) ||
        problem?.fixAction === 'sign-in')
    ) {
      if (!opts?.fromRoot) {
        stack.reset({kind: 'root'});
        setRootTab('Installed');
      }
      openAuthFor(server.name, !opts?.fromRoot);
      return;
    }

    if (!opts?.fromRoot) {
      stack.reset({kind: 'root'});
      setRootTab('Installed');
    }
    if (server.connection === 'connected') {
      setNoticeTone('success');
      setMessage(
        tr(
          `✔ ${server.name} is connected (${server.toolCount} tools ready).`,
          `✔ ${server.name} đã kết nối (${server.toolCount} công cụ sẵn sàng).`,
        ),
      );
    } else if (opts?.fallbackMsg) {
      setNoticeTone('info');
      setMessage(opts.fallbackMsg);
    }
  };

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
    onActionSettled: (action, latest, server) => {
      if (action.type === 'recommended') setRecommendedLoaded(true);

      const currentStep = stack.current();

      if (action.type === 'add' || action.type === 'install') {
        const added = latest.servers.find(item => item.name === action.name);
        if (added) {
          if (!added.enabled) {
            setJustAdded(prev => (prev.includes(added.name) ? prev : [...prev, added.name]));
          }
          const connectAttempted = action.type === 'install' || action.config.enabled !== false;
          if (connectAttempted) {
            handlePostConnect(added);
          } else {
            stack.reset({kind: 'root'});
            setRootTab('Installed');
            setReturnServerName(added.name);
            setNoticeTone('info');
            setMessage(
              tr(
                `Saved ${added.name}. Press Space to connect or Enter for actions.`,
                `Đã lưu ${added.name}. Nhấn Space để kết nối hoặc Enter để xem thao tác.`,
              ),
            );
          }
        } else {
          stack.reset({kind: 'root'});
          setRootTab('Installed');
        }
        return;
      }

      if (action.type === 'remove') {
        stack.reset({kind: 'root'});
        setRootTab('Installed');
        return;
      }

      if (action.type === 'edit' || action.type === 'credentials') {
        if (currentStep.kind === 'confirm') {
          stack.pop();
        }
        return;
      }

      if ((action.type === 'enable' || action.type === 'reconnect') && server) {
        if (server.enabled) {
          setJustAdded(prev => prev.filter(name => name !== server.name));
        }
        if (currentStep.kind === 'server-error') {
          const problem = describeMcpProblem(server, tr);
          if (server.connection === 'connected') {
            stack.reset({kind: 'root'});
            setRootTab('Installed');
            setReturnServerName(server.name);
            setNoticeTone('success');
            setMessage(
              tr(
                `✔ ${server.name} is connected (${server.toolCount} tools ready).`,
                `✔ ${server.name} đã kết nối (${server.toolCount} công cụ sẵn sàng).`,
              ),
            );
          } else if (problem?.fixAction === 'values') {
            const missingKey = /^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1];
            openEnvFor(server.name, missingKey);
          } else if (
            server.transport === 'http' &&
            (server.connection === 'needs-auth' ||
              ['needs-login', 'expired'].includes(server.auth.state) ||
              problem?.fixAction === 'sign-in')
          ) {
            openAuthFor(server.name, false, true);
          }
          return;
        }
        if (currentStep.kind === 'root') {
          handlePostConnect(server, {fromRoot: true});
          return;
        }
        if (currentStep.kind === 'server-actions') {
          const problem = describeMcpProblem(server, tr);
          if (problem?.fixAction === 'values') {
            const missingKey = /^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1];
            openEnvFor(server.name, missingKey);
          } else if (
            server.transport === 'http' &&
            (server.connection === 'needs-auth' ||
              ['needs-login', 'expired'].includes(server.auth.state) ||
              problem?.fixAction === 'sign-in')
          ) {
            openAuthFor(server.name, false);
          } else if (server.connection === 'connected') {
            setNoticeTone('success');
            setMessage(
              tr(
                `✔ ${server.name} is connected (${server.toolCount} tools ready).`,
                `✔ ${server.name} đã kết nối (${server.toolCount} công cụ sẵn sàng).`,
              ),
            );
          }
        }
      }
    },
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
    if (next === 'Import') {
      rescan();
    }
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
    {
      close: () => {
        actions.cancelInFlight();
      },
    },
    {isActive: () => !isFallback() && task.busy() && !isSelfManagedTaskStep()},
  );

  let mounted = true;
  let readingQuickClipboard = false;
  onCleanup(() => {
    mounted = false;
  });

  const triggerQuickPaste = () => {
    if (readingQuickClipboard || task.busy()) return;
    readingQuickClipboard = true;
    const reader = props.readClipboard ?? readClipboardText;
    void Promise.resolve()
      .then(() => reader())
      .then(clip => {
        if (!mounted) return;
        const trimmed = clip?.trim() ?? '';
        if (trimmed) openPaste(clip!.replace(/\r\n?/g, '\n'), true);
        else openPaste('', false);
      })
      .catch(() => {
        if (mounted) openPaste('', false);
      })
      .finally(() => {
        readingQuickClipboard = false;
      });
  };

  const openConfirm = (request: McpConfirmRequest, returnForm?: McpForm) => {
    setMessage('');
    stack.push({kind: 'confirm', request, returnForm});
  };

  const formCallbacks: McpFormCallbacks = {
    openForm: (labels, finish, secret = false, initial, guidance) => {
      setMessage('');
      setNoticeTone('info');
      const form: McpForm = {
        labels,
        values: initial ?? labels.map(() => ''),
        initial,
        at: 0,
        finish,
        secret,
        ...guidance,
      };
      stack.push({kind: 'server-form', form});
    },
    ask: (action, summary, opts) => {
      openConfirm({
        title: opts?.title ?? tr('Confirm change', 'Xác nhận thay đổi'),
        message: summary,
        confirmLabel: opts?.confirmLabel ?? tr('Confirm', 'Xác nhận'),
        confirmTone: 'accent',
        defaultFocus: 'confirm',
        action,
      });
    },
    existingNames,
    setMessage,
    setNoticeTone,
  };

  const chooseCatalogEntry = (entry: McpCatalogItem) => {
    const existing = catalogInstalledServer(entry, servers());
    if (existing) {
      setRootTab('Installed');
      setReturnServerName(existing.name);
      stack.reset({kind: 'root'});
      stack.push({kind: 'server-actions', serverName: existing.name});
      return;
    }
    if (entry.recipes.length === 1) {
      chooseCatalogRecipe(entry, entry.recipes[0]!);
      return;
    }
    stack.push({kind: 'catalog-recipes', catalog: entry});
  };

  const chooseCatalogRecipe = (catalog: McpCatalogItem, recipe: McpCatalogRecipe) => {
    if (recipe.kind === 'manual') {
      openPaste(recipe.suggestedSnippet ?? '', Boolean(recipe.suggestedSnippet));
      return;
    }
    const defaultName = suggestedServerName(catalog.id, existingNames());
    stack.push({kind: 'catalog-install', catalog, recipe, name: defaultName});
  };

  const handleSpaceToggleServer = (serverName: string) => {
    if (task.busy() || actions.pendingServers().has(serverName)) return;
    const server = serverByName(serverName);
    if (!server) return;
    const kind = serverStatus(server, tr).kind;
    if (kind === 'connecting') return;
    if (kind === 'auth') {
      openAuthFor(server.name, false);
      return;
    }
    if (kind === 'connected') {
      actions.run({type: 'disable', name: server.name});
      return;
    }
    if (kind === 'failed') {
      actions.run({type: 'reconnect', name: server.name});
      return;
    }
    // disabled or stopped
    actions.run({type: server.enabled ? 'reconnect' : 'enable', name: server.name});
  };

  const handleEnterServer = (serverName: string) => {
    const server = serverByName(serverName);
    if (!server) return;
    setMessage('');
    setReturnServerName(server.name);
    const kind = serverStatus(server, tr).kind;
    if (kind === 'auth') {
      openAuthFor(server.name, false);
      return;
    }
    if (kind === 'failed') {
      stack.push({kind: 'server-error', serverName: server.name});
      return;
    }
    stack.push({kind: 'server-actions', serverName: server.name});
  };

  const handleRawPasteOnRoot = (raw: string): boolean => {
    if (activeQuery().length > 0) return false;
    if (!looksLikeMcpSnippet(raw)) return false;
    openPaste(raw.replace(/\r\n?/g, '\n'), true);
    return true;
  };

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

  const installedKeybinds = createMemo<readonly OpenDialogSelectKeybind<InstalledOptionValue>[]>(() => [
    {
      id: 'browse',
      chord: 'ctrl+b',
      title: tr('browse', 'khám phá'),
      onTrigger: () => switchRootTab('Browse'),
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: tr('add', 'thêm'),
      onTrigger: () => {
        setMessage('');
        stack.push({kind: 'add-method'});
      },
    },
    {
      id: 'import',
      chord: 'ctrl+i',
      title: tr('import', 'nhập'),
      onTrigger: () => switchRootTab('Import'),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: tr('paste', 'dán'),
      onTrigger: triggerQuickPaste,
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: tr('refresh', 'làm mới'),
      onTrigger: () => actions.refresh(),
    },
  ]);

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

  const browseKeybinds = createMemo<readonly OpenDialogSelectKeybind<BrowseOptionValue>[]>(() => [
    {
      id: 'search-registry',
      chord: 'ctrl+s',
      title: tr('search', 'tìm'),
      hidden: () => !browseQuery().trim() || browseQuery().trim() === lastQuery(),
      onTrigger: () => {
        const q = browseQuery().trim();
        if (q) actions.run({type: 'search', query: q});
      },
    },
    {
      id: 'import',
      chord: 'ctrl+i',
      title: tr('import', 'nhập'),
      onTrigger: () => switchRootTab('Import'),
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: tr('add', 'thêm'),
      onTrigger: () => stack.push({kind: 'add-method'}),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: tr('paste', 'dán'),
      onTrigger: triggerQuickPaste,
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: tr('refresh', 'làm mới'),
      onTrigger: () => actions.run(lastQuery() ? {type: 'search', query: lastQuery()} : {type: 'recommended'}),
    },
  ]);

  const importOptions = createMemo(() => buildImportOptions(sources(), tr));

  const importKeybinds = createMemo<readonly OpenDialogSelectKeybind<ImportOptionValue>[]>(() => [
    {
      id: 'browse',
      chord: 'ctrl+b',
      title: tr('browse', 'khám phá'),
      onTrigger: () => switchRootTab('Browse'),
    },
    {
      id: 'rescan',
      chord: 'ctrl+r',
      title: tr('rescan', 'quét lại'),
      onTrigger: rescan,
    },
    {
      id: 'add',
      chord: 'ctrl+a',
      title: tr('add', 'thêm'),
      onTrigger: () => stack.push({kind: 'add-method'}),
    },
    {
      id: 'paste',
      chord: '',
      keybindLabel: 'ctrl+v',
      title: tr('paste', 'dán'),
      onTrigger: triggerQuickPaste,
    },
  ]);

  const setupCallbacks = {
    get width() {
      return size.width;
    },
    get embedded() {
      return props.embedded;
    },
    get snapshot() {
      return snapshot();
    },
    get readClipboard() {
      return props.readClipboard;
    },
    onSnapshot: (latest: McpManagerSnapshot) => {
      const names = new Set(snapshot()?.servers.map(server => server.name));
      setJustAdded(previous => [
        ...previous,
        ...latest.servers.filter(server => !names.has(server.name) && !server.enabled).map(server => server.name),
      ]);
      acceptSnapshot(latest);
    },
    onAdded: (server: McpManagedServer, opts?: {connectAttempted?: boolean}) => {
      setPasteDraftText('');
      if (opts?.connectAttempted) {
        handlePostConnect(server);
      } else {
        stack.reset({kind: 'root'});
        setRootTab('Installed');
        setReturnServerName(server.name);
        setNoticeTone('info');
        setMessage(
          tr(
            `Saved ${server.name}. Press Space to connect or Enter for actions.`,
            `Đã lưu ${server.name}. Nhấn Space để kết nối hoặc Enter để xem thao tác.`,
          ),
        );
      }
    },
  };

  const updateCurrentForm = (updater: (current: McpForm | undefined) => McpForm | undefined) => {
    const step = stack.current();
    if (step.kind !== 'server-form') return;
    const next = updater(step.form);
    if (!next) {
      stack.pop();
    } else {
      stack.replace({kind: 'server-form', form: next});
    }
  };

  const submitCurrentForm = () => {
    const step = stack.current();
    if (step.kind !== 'server-form' || task.busy()) return;
    const submittedForm = step.form;
    submitMcpFormStep(submittedForm, {
      existingNames,
      setForm: next => {
        if (next) stack.replace({kind: 'server-form', form: next});
        else stack.pop();
      },
      setNoticeTone,
      setMessage,
      hasConfirmation: () => stack.current().kind === 'confirm',
      onConfirmedForm: saved => {
        const cur = stack.current();
        if (cur.kind === 'confirm') {
          stack.replace({...cur, returnForm: saved});
        }
      },
    });
  };

  const cancelCurrentForm = () => {
    const step = stack.current();
    if (step.kind !== 'server-form') return;
    const currentForm = step.form;
    if (currentForm.at > 0) {
      setMessage('');
      stack.replace({kind: 'server-form', form: {...currentForm, at: currentForm.at - 1}});
      return;
    }
    const dirty = currentForm.values.some((value, at) => value !== (currentForm.initial?.[at] ?? ''));
    if (dirty) {
      setDiscardFormOpen(true);
    } else {
      setMessage('');
      stack.pop();
    }
  };

  const embeddedTabStrip = () =>
    yieldTabToParent() ? (
      <OpenDialogTabs
        tabs={openTabs()}
        selected={rootTab()}
        onSelect={switchRootTab}
        width={size.width}
        isActive={!task.busy()}
      />
    ) : undefined;

  // Focus the returning server automatically when it is connected (keeps ● marker semantically true).
  const rootCurrentConnected = createMemo<InstalledOptionValue | undefined>(() => {
    const name = returnServerName();
    if (!name) return undefined;
    const srv = serverByName(name);
    if (!srv || serverStatus(srv, tr).kind !== 'connected') return undefined;
    return installedOptions().find(opt => opt.value.kind === 'server' && opt.value.name === name)?.value;
  });

  const renderRoot = () => (
    <Switch>
      <Match when={rootTab() === 'Installed'}>
        <OpenDialogSelect<InstalledOptionValue, McpOpenTab>
          width={size.width}
          embedded={props.embedded}
          isActive={!task.busy()}
          title={tr('MCP servers', 'Máy chủ MCP')}
          subtitle={formatMcpOverviewSummary(servers(), justAdded(), tr)}
          searchInTitle
          placeholder={tr('Search MCP servers…', 'Tìm máy chủ MCP…')}
          tabs={yieldTabToParent() ? undefined : openTabs()}
          selectedTab={yieldTabToParent() ? undefined : rootTab()}
          onSelectTab={yieldTabToParent() ? undefined : switchRootTab}
          subheader={embeddedTabStrip()}
          options={installedOptions()}
          current={rootCurrentConnected()}
          query={installedQuery()}
          onQueryChange={setInstalledQuery}
          loading={!snapshot() && !loadError()}
          loadingText={tr('Loading MCP servers…', 'Đang tải máy chủ MCP…')}
          emptyText={tr('No MCP servers configured.', 'Chưa cấu hình máy chủ MCP nào.')}
          notice={rootNotice()}
          spaceMode="always"
          spaceLabel={active => {
            if (!active || active.value.kind !== 'server') return undefined;
            const srv = serverByName(active.value.name);
            return mcpServerSpaceLabel(srv, actions.pendingServers().has(active.value.name), tr);
          }}
          onSpace={opt => {
            if (opt.value.kind === 'server') handleSpaceToggleServer(opt.value.name);
          }}
          selectLabel={active => {
            if (!active) return tr('select', 'chọn');
            if (active.value.kind === 'server') return mcpServerSelectLabel(serverByName(active.value.name), tr);
            if (active.value.kind === 'problems') return tr('inspect', 'xem chi tiết');
            if (active.value.kind === 'refresh') return tr('retry', 'thử lại');
            return tr('open', 'mở');
          }}
          onHighlight={opt => {
            if (opt?.value.kind === 'server') setReturnServerName(opt.value.name);
          }}
          onSelect={opt => {
            const val = opt.value;
            if (val.kind === 'server') return handleEnterServer(val.name);
            if (val.kind === 'problems') return stack.push({kind: 'problems'});
            if (val.kind === 'browse') return switchRootTab('Browse');
            if (val.kind === 'paste') return openPaste('', false);
            if (val.kind === 'add-manual') return stack.push({kind: 'add-method'});
            if (val.kind === 'import') {
              if (importNewCount() > 0) openImportReview();
              else switchRootTab('Import');
              return;
            }
            if (val.kind === 'recommended-entry') return chooseCatalogEntry(val.entry);
            if (val.kind === 'refresh') return actions.refresh();
          }}
          onRawPaste={handleRawPasteOnRoot}
          keybinds={installedKeybinds()}
          readClipboard={props.readClipboard}
          onClose={closeDialog}
        />
      </Match>

      <Match when={rootTab() === 'Browse'}>
        <OpenDialogSelect<BrowseOptionValue, McpOpenTab>
          width={size.width}
          embedded={props.embedded}
          isActive={!task.busy()}
          title={tr('Browse MCP registry', 'Khám phá danh mục MCP')}
          searchInTitle
          skipFilter
          placeholder={tr('Search MCP registry…', 'Tìm trong danh mục MCP…')}
          tabs={openTabs()}
          selectedTab={rootTab()}
          onSelectTab={switchRootTab}
          options={browseOptions()}
          query={browseQuery()}
          onQueryChange={setBrowseQuery}
          loading={entries().length === 0 && task.busy()}
          loadingText={tr('Loading MCP directory…', 'Đang tải danh mục MCP…')}
          emptyText={
            lastQuery()
              ? tr(`No MCP servers matched "${lastQuery()}".`, `Không tìm thấy máy chủ MCP khớp với "${lastQuery()}".`)
              : tr('No popular MCP servers available.', 'Chưa có máy chủ MCP phổ biến.')
          }
          notice={rootNotice()}
          spaceMode="off"
          selectLabel={active => {
            if (!active) return tr('select', 'chọn');
            if (active.value.kind === 'search') return tr('search', 'tìm');
            if (active.value.kind === 'next-page') return tr('load more', 'tải thêm');
            if (active.value.kind === 'reset-popular') return 'reset';
            const installed = catalogInstalledServer(active.value.entry, servers());
            return installed ? 'manage' : tr('install', 'cài');
          }}
          onSelect={opt => {
            const val = opt.value;
            if (val.kind === 'entry') return chooseCatalogEntry(val.entry);
            if (val.kind === 'search') return actions.run({type: 'search', query: val.query});
            if (val.kind === 'next-page')
              return actions.run({type: 'search', query: lastQuery(), cursor: nextCursor()});
            if (val.kind === 'reset-popular') {
              setBrowseQuery('');
              actions.run({type: 'recommended'});
            }
          }}
          onRawPaste={handleRawPasteOnRoot}
          keybinds={browseKeybinds()}
          readClipboard={props.readClipboard}
          closeLabel={
            browseQuery()
              ? tr('esc clear', 'esc xóa')
              : lastQuery()
                ? tr('esc popular', 'esc máy chủ phổ biến')
                : tr('esc back', 'esc quay lại')
          }
          onClose={() => {
            if (lastQuery()) {
              setBrowseQuery('');
              actions.run({type: 'recommended'});
              return;
            }
            switchRootTab('Installed');
          }}
        />
      </Match>

      <Match when={rootTab() === 'Import'}>
        <OpenDialogSelect<ImportOptionValue, McpOpenTab>
          width={size.width}
          embedded={props.embedded}
          isActive={!task.busy()}
          title={tr('Import MCP servers', 'Nhập máy chủ MCP')}
          searchInTitle
          placeholder={tr('Filter detected apps…', 'Lọc các ứng dụng đã phát hiện…')}
          tabs={openTabs()}
          selectedTab={rootTab()}
          onSelectTab={switchRootTab}
          options={importOptions()}
          query={importQuery()}
          onQueryChange={setImportQuery}
          notice={rootNotice()}
          spaceMode="off"
          selectLabel={active => {
            if (!active) return tr('select', 'chọn');
            if (active.value.kind === 'rescan') return 'scan';
            if (active.value.kind === 'review-all' || active.value.kind === 'source') return tr('review', 'kiểm tra');
            return tr('open', 'mở');
          }}
          onSelect={opt => {
            const val = opt.value;
            if (val.kind === 'review-all') return openImportReview();
            if (val.kind === 'source') return openImportReview(val.sourceId);
            if (val.kind === 'rescan') return rescan();
            if (val.kind === 'browse') return switchRootTab('Browse');
            if (val.kind === 'paste') return openPaste('', false);
            if (val.kind === 'add-manual') return stack.push({kind: 'add-method'});
          }}
          onRawPaste={handleRawPasteOnRoot}
          keybinds={importKeybinds()}
          readClipboard={props.readClipboard}
          closeLabel={importQuery() ? tr('esc clear', 'esc xóa') : tr('esc back', 'esc quay lại')}
          onClose={() => switchRootTab('Installed')}
        />
      </Match>
    </Switch>
  );

  return (
    <Show when={!isFallback()} fallback={props.fallback}>
      <Show
        when={!discardFormOpen()}
        fallback={
          <DiscardForm
            width={size.width}
            embedded={props.embedded}
            title={tr('Discard this draft?', 'Bỏ bản nháp này?')}
            keep={() => setDiscardFormOpen(false)}
            discard={() => {
              setDiscardFormOpen(false);
              setMessage('');
              if (stack.current().kind === 'server-form') stack.pop();
            }}
          />
        }
      >
        <Switch fallback={renderRoot()}>
          <Match when={stack.current().kind === 'root'}>{renderRoot()}</Match>

          <Match when={stack.current().kind === 'server-actions' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'server-actions'}>;
              const srv = () => serverByName(stepData().serverName);
              return (
                <Show when={srv()}>
                  {server => (
                    <McpServerActionsView
                      server={server()}
                      configPath={snapshot()?.configPath ?? ''}
                      staged={justAdded().includes(server().name) && !server().enabled}
                      pending={actions.pendingServers().has(server().name)}
                      width={size.width}
                      embedded={props.embedded}
                      busy={task.busy()}
                      notice={rootNotice()}
                      onRun={action => actions.run(action)}
                      onConfirm={request => openConfirm(request)}
                      onOpenTools={() => stack.push({kind: 'server-tools', serverName: server().name})}
                      onOpenEnv={initialKey => openEnvFor(server().name, initialKey)}
                      onOpenAuth={() => openAuthFor(server().name, false)}
                      onEdit={() => buildEditServerForm(server(), formCallbacks, tr)}
                      onClose={() => {
                        setMessage('');
                        stack.pop();
                      }}
                    />
                  )}
                </Show>
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'server-error' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'server-error'}>;
              const srv = () => serverByName(stepData().serverName);
              return (
                <Show when={srv()}>
                  {server => (
                    <McpServerErrorView
                      server={server()}
                      configPath={snapshot()?.configPath ?? ''}
                      width={size.width}
                      embedded={props.embedded}
                      busy={task.busy()}
                      progress={actions.progress() || undefined}
                      notice={message() || undefined}
                      noticeTone={noticeTone()}
                      onRetry={() => actions.run({type: 'reconnect', name: server().name})}
                      onOpenEnv={initialKey => openEnvFor(server().name, initialKey)}
                      onOpenAuth={() => openAuthFor(server().name, false)}
                      onOpenActions={() => stack.push({kind: 'server-actions', serverName: server().name})}
                      onClose={() => {
                        setMessage('');
                        stack.pop();
                      }}
                    />
                  )}
                </Show>
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'server-tools' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'server-tools'}>;
              const srv = () => serverByName(stepData().serverName);
              return (
                <Show when={srv()}>
                  {server => (
                    <McpServerToolsView
                      server={server()}
                      width={size.width}
                      embedded={props.embedded}
                      readClipboard={props.readClipboard}
                      onClose={() => stack.pop()}
                    />
                  )}
                </Show>
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'server-env' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'server-env'}>;
              const srv = () => serverByName(stepData().serverName);
              return (
                <Show when={srv()}>
                  {server => (
                    <EnvEditor
                      width={size.width}
                      embedded={props.embedded}
                      server={server()}
                      initialKey={stepData().initialKey}
                      readClipboard={props.readClipboard}
                      onSnapshot={acceptSnapshot}
                      onBack={() => {
                        const name = server().name;
                        stack.pop();
                        const latest = serverByName(name);
                        if (
                          latest &&
                          latest.transport === 'http' &&
                          (latest.connection === 'needs-auth' || ['needs-login', 'expired'].includes(latest.auth.state))
                        ) {
                          openAuthFor(latest.name, false);
                        }
                      }}
                    />
                  )}
                </Show>
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'server-auth' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'server-auth'}>;
              const srv = () => serverByName(stepData().serverName);
              return (
                <Show when={srv()}>
                  {server => (
                    <AuthWizard
                      width={size.width}
                      embedded={props.embedded}
                      server={server()}
                      autoTriggered={stepData().autoTriggered}
                      readClipboard={props.readClipboard}
                      onSnapshot={acceptSnapshot}
                      onDone={msg => {
                        setReturnServerName(server().name);
                        stack.pop();
                        if (msg) {
                          setNoticeTone('success');
                          setMessage(msg);
                        }
                      }}
                      onBack={() => {
                        setReturnServerName(server().name);
                        stack.pop();
                      }}
                    />
                  )}
                </Show>
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'server-form' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'server-form'}>;
              return (
                <OpenMcpFormDialog
                  form={stepData().form}
                  width={size.width}
                  embedded={props.embedded}
                  error={message() || undefined}
                  noticeTone={noticeTone()}
                  busy={task.busy()}
                  readClipboard={props.readClipboard}
                  setForm={updateCurrentForm}
                  setMessage={setMessage}
                  onSubmit={submitCurrentForm}
                  onCancel={cancelCurrentForm}
                />
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'add-method'}>
            <OpenDialogSelect<AddMethodOptionValue>
              width={size.width}
              embedded={props.embedded}
              filterable={false}
              title={tr('Add MCP server', 'Thêm máy chủ MCP')}
              subtitle={tr('Choose setup method', 'Chọn cách thiết lập')}
              closeLabel={tr('esc back', 'esc quay lại')}
              options={buildAddMethodOptions(importNewCount(), tr)}
              onSelect={opt => {
                if (opt.value === 'paste') return openPaste('', false);
                if (opt.value === 'http') return buildManualServerForm('http', formCallbacks, tr);
                if (opt.value === 'stdio') return buildManualServerForm('stdio', formCallbacks, tr);
                if (opt.value === 'browse') {
                  stack.reset({kind: 'root'});
                  switchRootTab('Browse');
                  return;
                }
                if (opt.value === 'import') {
                  stack.reset({kind: 'root'});
                  switchRootTab('Import');
                }
              }}
              onClose={() => stack.pop()}
            />
          </Match>

          <Match when={stack.current().kind === 'paste' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'paste'}>;
              return (
                <PasteSetup
                  {...setupCallbacks}
                  initialSnippet={stepData().initialSnippet}
                  autoParse={stepData().autoParse}
                  draftText={pasteDraftText}
                  onDraftTextChange={setPasteDraftText}
                  onOpenManual={transport => buildManualServerForm(transport, formCallbacks, tr)}
                  onOpenReview={(candidates: McpImportCandidate[], problems: string[]) => {
                    stack.replace({...stepData(), autoParse: false});
                    stack.push({
                      kind: 'review',
                      mode: 'paste',
                      groups: [
                        {
                          items: candidates.map(candidate => ({
                            candidate,
                            alreadyConfigured:
                              snapshot()?.servers.some(
                                server =>
                                  server.name === candidate.name ||
                                  (candidate.config.transport === 'http' && server.endpoint === candidate.config.url),
                              ) ?? false,
                          })),
                        },
                      ],
                      problems,
                    });
                  }}
                  onBack={() => {
                    setPasteDraftText('');
                    stack.pop();
                  }}
                />
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'review' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'review'}>;
              return (
                <CandidateReview
                  {...setupCallbacks}
                  mode={stepData().mode}
                  groups={stepData().groups}
                  problems={stepData().problems}
                  onBack={() => stack.pop()}
                />
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'catalog-recipes' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'catalog-recipes'}>;
              return (
                <McpCatalogRecipesView
                  catalog={stepData().catalog}
                  installedServer={catalogInstalledServer(stepData().catalog, servers())}
                  existingNames={existingNames}
                  width={size.width}
                  embedded={props.embedded}
                  onChooseRecipe={recipe => chooseCatalogRecipe(stepData().catalog, recipe)}
                  onClose={() => stack.pop()}
                />
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'catalog-install' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'catalog-install'}>;
              return (
                <McpCatalogInstallView
                  catalog={stepData().catalog}
                  recipe={stepData().recipe}
                  name={stepData().name}
                  existingNames={existingNames}
                  width={size.width}
                  embedded={props.embedded}
                  busy={task.busy()}
                  notice={rootNotice()}
                  readClipboard={props.readClipboard}
                  onUpdateName={name => stack.replace({...stepData(), name})}
                  onRun={action => actions.run(action)}
                  onClose={() => stack.pop()}
                />
              );
            }}
          </Match>

          <Match when={stack.current().kind === 'problems'}>
            <McpProblemsView
              problems={snapshot()?.problems ?? []}
              configPath={snapshot()?.configPath ?? ''}
              width={size.width}
              embedded={props.embedded}
              busy={task.busy()}
              onRefresh={() => actions.refresh()}
              onClose={() => stack.pop()}
            />
          </Match>

          <Match when={stack.current().kind === 'confirm' ? stack.current() : undefined}>
            {step => {
              const stepData = () => step() as Extract<McpStep, {kind: 'confirm'}>;
              return (
                <OpenDialogConfirm
                  width={size.width}
                  embedded={props.embedded}
                  title={stepData().request.title}
                  message={stepData().request.message}
                  details={stepData().request.details}
                  confirmLabel={stepData().request.confirmLabel}
                  cancelLabel={tr('Cancel', 'Hủy')}
                  confirmTone={stepData().request.confirmTone ?? 'accent'}
                  defaultFocus={stepData().request.defaultFocus ?? 'confirm'}
                  busy={task.busy()}
                  busyText={actions.progress() || tr('Working…', 'Đang xử lý…')}
                  onConfirm={() => actions.run(stepData().request.action)}
                  onCancel={() => {
                    const restore = stepData().returnForm;
                    stack.pop();
                    if (restore) stack.push({kind: 'server-form', form: restore});
                  }}
                />
              );
            }}
          </Match>
        </Switch>
      </Show>
    </Show>
  );
}
