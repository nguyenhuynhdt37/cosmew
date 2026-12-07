/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, onCleanup, Show} from 'solid-js';
import {usePaste, type JSX} from '@opentui/solid';
import type {
  McpCatalogItem,
  McpCatalogRecipe,
  McpImportCandidate,
  McpManagedServer,
  McpManagementAction,
  McpManagerSnapshot,
} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  backspaceUnicode,
  Box,
  ClickableFooterBar,
  Panel,
  useDialogFullScreen,
  useDialogRows,
  useFilterableList,
  type FooterActionItem,
} from '../../ui';
import {sanitizePastedEntry, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {AuthWizard} from './auth-wizard';
import {useMcpImportSources} from './discovery';
import {EnvEditor} from './env-editor';
import {ImportSetup} from './import';
import {buildMcpDialogChoices, McpManagerBody, useMcpManagerActions, type InstallPrompt} from './manager-views';
import {MCP_STUDIO_TABS, type McpStudioTab} from './mcp-studio-tabs';
import {PasteSetup} from './paste';
import {CandidateReview} from './review';
import {
  buildSelectedServerChoices,
  fixMcpProblem,
  McpConfirmationDialog,
  type McpChoice,
  type McpServerActionContext,
} from './server-detail';
import {
  appendMcpFormText,
  buildManualServerForm,
  handleMcpFormKey,
  submitMcpFormStep,
  type McpForm,
} from './server-form';
import {DiscardForm} from './setup-ui';

const mcpPasteDecoder = new TextDecoder();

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
  },
) {
  const theme = useTheme();
  const router = useOverlay();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();

  const [snapshot, setSnapshot] = createSignal<McpManagerSnapshot>();
  const [loadError, setLoadError] = createSignal(false);
  const [tab, setTab] = createSignal<McpStudioTab>(props.initialTab ?? (props.initialAdd ? 'Add' : 'Installed'));
  const [entries, setEntries] = createSignal<McpCatalogItem[]>([]);
  const [nextCursor, setNextCursor] = createSignal<string>();
  const [lastQuery, setLastQuery] = createSignal('');
  const [browseQuery, setBrowseQuery] = createSignal('');
  const [browseSearching, setBrowseSearching] = createSignal(false);
  const [recommendedLoaded, setRecommendedLoaded] = createSignal(false);

  const [selected, setSelected] = createSignal<McpManagedServer>();
  const [detailFocused, setDetailFocused] = createSignal(false);
  const [actionCursor, setActionCursor] = createSignal(0);

  const [catalog, setCatalog] = createSignal<McpCatalogItem>();
  const [installPrompt, setInstallPrompt] = createSignal<InstallPrompt>();
  const [toolsView, setToolsView] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  const [flow, setFlow] = createSignal<'paste' | 'import' | 'values' | 'auth' | undefined>();
  const [pastePreset, setPastePreset] = createSignal<{snippet: string; autoParse: boolean}>({
    snippet: '',
    autoParse: false,
  });
  const [pasteDraftText, setPasteDraftText] = createSignal('');
  const [pasteReviewState, setPasteReviewState] = createSignal<
    {candidates: McpImportCandidate[]; problems: string[]} | undefined
  >();
  const [pasteDiscardOpen, setPasteDiscardOpen] = createSignal(false);
  const pasteInReview = () => Boolean(pasteReviewState());
  const pasteHasDraft = () => Boolean(pasteDraftText());
  const [initialKey, setInitialKey] = createSignal<string>();
  const [authServer, setAuthServer] = createSignal<McpManagedServer>();
  const [authAutoTriggered, setAuthAutoTriggered] = createSignal(false);
  const [justAdded, setJustAdded] = createSignal<string[]>([]);
  const {sources, rescan} = useMcpImportSources(() => snapshot()?.servers);
  const [problemsView, setProblemsView] = createSignal(false);
  const [form, setForm] = createSignal<McpForm>();
  const [discardForm, setDiscardForm] = createSignal(false);
  let formBeforeConfirm: McpForm | undefined;
  const [confirmation, setConfirmation] = createSignal<{action: McpManagementAction; summary: string}>();
  const [message, setMessage] = createSignal('');
  const [noticeTone, setNoticeTone] = createSignal<'info' | 'success' | 'error'>('info');

  const acceptSnapshot = (latest: McpManagerSnapshot) => {
    setSnapshot(latest);
    setSelected(current => latest.servers.find(server => server.name === current?.name));
    setAuthServer(current => (current ? latest.servers.find(server => server.name === current.name) : undefined));
  };

  const openValues = (key?: string) => {
    setInitialKey(key);
    setFlow('values');
  };

  const openAuth = (server: McpManagedServer, autoTriggered = false) => {
    setSelected(server);
    setAuthServer(server);
    setAuthAutoTriggered(autoTriggered);
    setFlow('auth');
  };

  const handlePostConnect = (server: McpManagedServer | undefined, fallbackMsg?: string) => {
    setTab('Installed');
    setAdding(false);
    setCatalog(undefined);
    setInstallPrompt(undefined);
    setFlow(undefined);
    if (!server) return;
    setSelected(server);
    setDetailFocused(splitColumns());
    setActionCursor(0);

    const problem = describeMcpProblem(server);
    if (problem?.fixAction === 'values') {
      const missingKey = /^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1];
      openValues(missingKey);
      return;
    }
    if (
      server.transport === 'http' &&
      (server.connection === 'needs-auth' ||
        ['needs-login', 'expired'].includes(server.auth.state) ||
        problem?.fixAction === 'sign-in')
    ) {
      openAuth(server, true);
      return;
    }
    if (server.connection === 'connected') {
      setNoticeTone('success');
      setMessage(`✔ ${server.name} is connected (${server.toolCount} tools ready).`);
    } else if (fallbackMsg) {
      setNoticeTone('info');
      setMessage(fallbackMsg);
    }
  };

  const actions = useMcpManagerActions({
    taskRun: task.run,
    acceptSnapshot,
    setSnapshot,
    setSelected,
    setLoadError,
    setEntries,
    setNextCursor,
    setCatalog,
    setLastQuery,
    setAdding,
    setToolsView,
    setQuery: value => list.setQuery(value),
    setFiltering: value => list.setFiltering(value),
    setCursor: index => list.setIndex(index),
    setMessage,
    setNoticeTone,
    onActionSettled: (action, latest, server) => {
      if (action.type === 'recommended') setRecommendedLoaded(true);
      if (action.type === 'add' || action.type === 'install') {
        const added = latest.servers.find(item => item.name === action.name);
        if (added) {
          if (!added.enabled) {
            setJustAdded(prev => (prev.includes(added.name) ? prev : [...prev, added.name]));
          }
          const connectAttempted = action.type === 'install' || action.config.enabled !== false;
          if (connectAttempted) handlePostConnect(added);
          else {
            setTab('Installed');
            setSelected(added);
            setDetailFocused(splitColumns());
            setInstallPrompt(undefined);
            setCatalog(undefined);
          }
        } else {
          setTab('Installed');
          setInstallPrompt(undefined);
          setCatalog(undefined);
        }
      } else if ((action.type === 'enable' || action.type === 'reconnect') && server) {
        if (server.enabled) {
          setJustAdded(prev => prev.filter(name => name !== server.name));
        }
        handlePostConnect(server);
      }
    },
  });

  const existingNames = () => snapshot()?.servers.map(server => server.name) ?? [];
  const matchesQuery = (q: string, ...values: (string | undefined)[]) =>
    !q || values.some(value => value?.toLocaleLowerCase().includes(q));

  const ask = (action: McpManagementAction, summary: string) => {
    setConfirmation({action, summary});
    list.setIndex(0);
  };
  const openForm = (
    labels: string[],
    finish: McpForm['finish'],
    secret = false,
    initial?: string[],
    guidance?: Pick<McpForm, 'hints' | 'validate' | 'suggestName'>,
  ) => {
    setMessage('');
    setNoticeTone('info');
    setForm({labels, values: initial ?? labels.map(() => ''), initial, at: 0, finish, secret, ...guidance});
    list.setIndex(0);
  };

  const switchTab = (next: McpStudioTab) => {
    if (task.busy() || form() || confirmation() || installPrompt() || pasteInReview() || pasteHasDraft()) return;
    setToolsView(false);
    setProblemsView(false);
    list.clearFilter();
    setBrowseSearching(false);
    setAdding(false);
    setDetailFocused(false);
    setSelected(undefined);
    setCatalog(undefined);
    setInstallPrompt(undefined);
    setMessage('');
    setTab(next);
    list.setIndex(0);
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
    if (tab() === 'Browse' && snapshot() && !recommendedLoaded() && !task.busy() && !lastQuery()) {
      setRecommendedLoaded(true);
      actions.run({type: 'recommended'});
    }
  });

  const formCallbacks = {openForm, ask, existingNames, setMessage, setNoticeTone};
  const actionContext: McpServerActionContext = {
    run: actions.run,
    ask,
    openForm,
    openValues,
    openAuth: server => openAuth(server, false),
    existingNames,
    setToolsView,
    clearFilter: () => list.clearFilter(),
    setCursor: index => list.setIndex(index),
    setMessage,
    setNoticeTone,
    justAdded,
  };

  const splitColumns = () =>
    tab() === 'Installed' &&
    !toolsView() &&
    !problemsView() &&
    !form() &&
    !confirmation() &&
    !adding() &&
    (snapshot()?.servers.length ?? 0) > 0 &&
    size.width >= 84;

  const canFilter = () =>
    (tab() === 'Installed' || toolsView()) &&
    !adding() &&
    !problemsView() &&
    !form() &&
    !confirmation() &&
    !installPrompt() &&
    !detailFocused() &&
    (!selected() || toolsView() || splitColumns());

  const filterServers = (rawQuery: string) => {
    const q = rawQuery.trim().toLocaleLowerCase();
    return (snapshot()?.servers ?? []).filter(server =>
      matchesQuery(q, server.name, server.endpoint, server.transport, server.source),
    );
  };
  const filterTools = (rawQuery: string) => {
    const q = rawQuery.trim().toLocaleLowerCase();
    return (selected()?.tools ?? []).filter(tool => matchesQuery(q, tool.name, tool.description));
  };

  const serverForChoice = (choice: McpChoice | undefined) =>
    selected() ?? snapshot()?.servers.find(server => choice?.id === `server:${server.name}`);

  const roomForChoice = (choice: McpChoice | undefined) => {
    const narrow = size.width < 64;
    const rowsBudget = availableRows() ?? 24;
    const short = rowsBudget <= 16;
    const embeddedDelta = props.embedded ? 1 : 0;
    const focusedProblem = (() => {
      const server = serverForChoice(choice);
      return !!server && !!describeMcpProblem(server);
    })();
    if (fullScreen() && !props.embedded && rowsBudget >= 20) {
      const topLevel =
        !toolsView() &&
        !problemsView() &&
        !form() &&
        !confirmation() &&
        !installPrompt() &&
        !adding() &&
        !catalog() &&
        !pasteInReview() &&
        (!selected() || splitColumns());
      const headerAndFooter = 4;
      const tabsRows = topLevel ? (size.width >= 56 ? 2 : 1) : 0;
      const contentChrome =
        tab() === 'Browse' && topLevel
          ? 3
          : tab() === 'Installed' && topLevel
            ? 4 + ((snapshot()?.problems.length ?? 0) > 0 ? 1 : 0) + (!splitColumns() && focusedProblem ? 4 : 0)
            : !splitColumns() && selected()
              ? 6
              : 2;
      const statusRows = (message() || actions.progress() ? 1 : 0) + 1;
      const chromeRows = headerAndFooter + tabsRows + contentChrome + statusRows;
      const dynamicLimit = Math.max(8, Math.min(28, rowsBudget - chromeRows));
      return Math.max(1, Math.min(size.visibleRows, dynamicLimit));
    }
    if (rowsBudget >= 20) {
      const chromeRows = narrow ? (selected() || focusedProblem ? 10 : 8) : 11;
      const expanded = Math.max(8, rowsBudget - chromeRows - (props.embedded ? 2 : 0));
      return Math.max(1, Math.min(size.visibleRows, expanded));
    }
    const limit = narrow
      ? Math.max(1, (selected() || focusedProblem ? 3 : 6) - embeddedDelta)
      : short
        ? 4
        : selected()
          ? 7
          : 10;
    return Math.max(1, Math.min(size.visibleRows, limit));
  };

  const list = useFilterableList<McpChoice>({
    items: rawQuery =>
      buildMcpDialogChoices({
        tab: tab(),
        width: size.width,
        splitColumns: splitColumns(),
        rawQuery,
        problemsView: problemsView(),
        snapshot: snapshot(),
        loadError: loadError(),
        toolsView: toolsView(),
        selected: selected(),
        adding: adding(),
        confirmation: confirmation(),
        installPrompt: installPrompt(),
        catalog: catalog(),
        entries: entries(),
        lastQuery: lastQuery(),
        nextCursor: nextCursor(),
        sources: sources(),
        justAdded: justAdded(),
        filterServers,
        filterTools,
        actionContext,
        formCallbacks,
        onCancelConfirmation: () => {
          setConfirmation(undefined);
          setForm(formBeforeConfirm);
          formBeforeConfirm = undefined;
          list.setIndex(0);
        },
        onConfirmAction: action => {
          formBeforeConfirm = undefined;
          setConfirmation(undefined);
          list.setIndex(0);
          actions.run(action);
        },
        onCancelInstallPrompt: () => {
          setInstallPrompt(undefined);
          list.setIndex(0);
        },
        onUpdateInstallPromptName: name => {
          setInstallPrompt(current => (current ? {...current, name} : undefined));
          list.setIndex(0);
        },
        onRunCatalogAction: action => {
          setInstallPrompt(undefined);
          actions.run(action);
        },
        onChooseRecipe: (item: McpCatalogItem, recipe: McpCatalogRecipe, name: string) => {
          setInstallPrompt({catalog: item, recipe, name});
          list.setIndex(0);
        },
        onOpenInstalled: server => {
          setTab('Installed');
          setSelected(server);
          setDetailFocused(splitColumns());
          setActionCursor(0);
          const idx = snapshot()?.servers.findIndex(s => s.name === server.name) ?? 0;
          if (idx >= 0) list.setIndex(idx + (snapshot()?.problems.length ? 1 : 0));
        },
        onOpenSnippet: snippet => {
          setPastePreset({snippet, autoParse: Boolean(snippet)});
          setFlow('paste');
        },
        onResetPopular: () => {
          setBrowseQuery('');
          setBrowseSearching(false);
          actions.run({type: 'recommended'});
        },
        onSetNoticeTone: setNoticeTone,
        onSetMessage: setMessage,
        onSetFlow: nextFlow => {
          if (nextFlow === 'paste') setPastePreset({snippet: '', autoParse: false});
          setFlow(nextFlow);
        },
        onRescanImport: rescan,
        onSelectServer: server => {
          setSelected(server);
          setActionCursor(0);
          if (splitColumns()) {
            setDetailFocused(true);
          } else {
            list.clearFilter();
            setMessage('');
          }
        },
        onStartAdding: () => {
          setAdding(true);
          list.setIndex(0);
          setMessage('');
        },
        onSwitchTab: switchTab,
        onRefresh: actions.refresh,
        onOpenProblems: () => {
          setProblemsView(true);
          list.clearFilter();
          setMessage('');
        },
        onSetCatalog: setCatalog,
        onSetCursor: index => list.setIndex(index),
      }),
    pageSize: roomForChoice,
  });

  const filteredServers = createMemo(() => filterServers(list.query()));
  const filteredTools = createMemo(() => filterTools(list.query()));
  const focusedServer = () => serverForChoice(list.selected());
  const isFallback = () => Boolean(snapshot() && !snapshot()!.supported && props.fallback);
  const activeDetailServer = () => (splitColumns() ? (selected() ?? focusedServer()) : selected());
  const detailChoices = createMemo(() =>
    activeDetailServer() ? buildSelectedServerChoices(activeDetailServer()!, actionContext) : [],
  );

  const invokeDetailAction = (server: McpManagedServer, index: number, choice: McpChoice) => {
    setSelected(server);
    setActionCursor(index);
    setDetailFocused(true);
    choice.choose();
  };

  const importNewCount = createMemo(() =>
    sources().reduce((sum, src) => sum + src.candidates.filter(c => !c.alreadyConfigured).length, 0),
  );

  const close = () => {
    if (actions.cancelInFlight()) return;
    if (browseSearching()) {
      setBrowseSearching(false);
      if (browseQuery()) {
        setBrowseQuery('');
        if (lastQuery()) actions.run({type: 'recommended'});
      }
      return;
    }
    if (list.filtering() || list.query()) {
      list.clearFilter();
      return;
    }
    if (problemsView()) {
      setProblemsView(false);
      list.setIndex(0);
      setMessage('');
      return;
    }
    const currentForm = form();
    if (currentForm) {
      if (currentForm.at > 0) setForm({...currentForm, at: currentForm.at - 1});
      else if (currentForm.values.some((value, at) => value !== (currentForm.initial?.[at] ?? ''))) {
        setDiscardForm(true);
        list.setIndex(0);
      } else setForm(undefined);
      return;
    }
    if (confirmation()) {
      setConfirmation(undefined);
      setForm(formBeforeConfirm);
      formBeforeConfirm = undefined;
      list.setIndex(0);
      return;
    }
    if (installPrompt()) {
      setInstallPrompt(undefined);
      list.setIndex(0);
      return;
    }
    if (toolsView()) {
      setToolsView(false);
      list.setIndex(0);
      setMessage('');
      return;
    }
    if (detailFocused()) {
      setDetailFocused(false);
      setSelected(undefined);
      return;
    }
    if (adding()) {
      setAdding(false);
      list.setIndex(0);
      setMessage('');
      return;
    }
    if (selected() || catalog()) {
      setSelected(undefined);
      setCatalog(undefined);
      list.setIndex(0);
      return;
    }
    if (tab() === 'Browse' && lastQuery()) {
      setBrowseQuery('');
      actions.run({type: 'recommended'});
      return;
    }
    if (tab() !== 'Installed') {
      switchTab('Installed');
      return;
    }
    (props.onClose ?? router.close)();
  };

  const detailActionsActive = () => splitColumns() && detailFocused() && !installPrompt();

  const dialogActive = () => !isFallback() && !flow() && !discardForm() && !pasteReviewState() && !pasteDiscardOpen();

  useKeymap(
    {
      previous: () => {
        if (task.busy() || form() || browseSearching() || (tab() === 'Add' && isTopLevel())) return;
        if (detailActionsActive()) {
          setActionCursor(idx => Math.max(0, idx - 1));
          return;
        }
        list.move(-1);
      },
      next: () => {
        if (task.busy() || form() || browseSearching() || (tab() === 'Add' && isTopLevel())) return;
        if (detailActionsActive()) {
          setActionCursor(idx => Math.min(Math.max(0, detailChoices().length - 1), idx + 1));
          return;
        }
        list.move(1);
      },
      close,
      submit: () => {
        if (task.busy()) return;
        if (browseSearching()) {
          setBrowseSearching(false);
          const q = browseQuery().trim();
          if (q) actions.run({type: 'search', query: q});
          else actions.run({type: 'recommended'});
          return;
        }
        if (list.filtering()) {
          list.setFiltering(false);
          return;
        }
        const currentForm = form();
        if (currentForm) {
          submitMcpFormStep(currentForm, {
            existingNames,
            setForm,
            setNoticeTone,
            setMessage,
            hasConfirmation: () => Boolean(confirmation()),
            onConfirmedForm: submitted => {
              formBeforeConfirm = submitted;
            },
          });
          return;
        }
        if (detailActionsActive()) {
          detailChoices()[actionCursor()]?.choose();
          return;
        }
        if (tab() === 'Add' && isTopLevel()) return;
        list.selected()?.choose();
      },
    },
    {isActive: () => dialogActive() && !(tab() === 'Add' && isTopLevel())},
  );

  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const pasteEnabled = useInputEnabled(() => dialogActive() && !task.busy());
  usePaste(event => {
    if (!pasteEnabled() || form() || (!list.filtering() && !browseSearching())) return;
    if (event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    const clean = sanitizePastedEntry(mcpPasteDecoder.decode(event.bytes), false);
    if (!clean) return;
    if (browseSearching()) setBrowseQuery(prev => (prev + clean).slice(0, 128));
    else if (canFilter() && list.filtering()) list.appendQuery(clean);
  });

  const isTopLevel = () =>
    !toolsView() &&
    !problemsView() &&
    !form() &&
    !confirmation() &&
    !installPrompt() &&
    !adding() &&
    !catalog() &&
    !detailFocused() &&
    (!selected() || splitColumns());

  createKeybindings(
    {},
    {
      isActive: dialogActive,
      onKey: (text, key) => {
        if (task.busy() || key.eventType === 'release' || key.escape || key.return) return;
        if (form()) {
          return handleMcpFormKey(text, key, setForm, setMessage, {
            isActive: () => dialogActive() && !task.busy() && Boolean(form()),
            isMounted: () => mounted,
          });
        }
        if (browseSearching()) {
          if (key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
          if ((key.ctrl || key.super || key.meta) && text.toLowerCase() === 'v') {
            void readClipboardText()
              .then(clip => {
                if (mounted && browseSearching() && clip) {
                  setBrowseQuery(prev => (prev + sanitizePastedEntry(clip, false)).slice(0, 128));
                }
              })
              .catch(() => undefined);
            return true;
          }
          if (key.ctrl && text.toLowerCase() === 'u') {
            setBrowseQuery('');
            return true;
          }
          if (key.ctrl || key.meta || key.super) return;
          if (key.backspace || key.delete) {
            setBrowseQuery(prev => backspaceUnicode(prev));
            return true;
          }
          if (text) {
            setBrowseQuery(prev => (prev + safeTextFallback(text)).slice(0, 128));
            return true;
          }
          return;
        }
        if ((key.ctrl || key.super || key.meta) && text.toLowerCase() === 'v' && list.filtering() && canFilter()) {
          void readClipboardText()
            .then(clipboard => {
              if (
                !mounted ||
                !dialogActive() ||
                task.busy() ||
                form() ||
                !list.filtering() ||
                !canFilter() ||
                !clipboard
              )
                return;
              const clean = sanitizePastedEntry(clipboard, false);
              if (clean) list.appendQuery(clean);
            })
            .catch(() => undefined);
          return true;
        }
        if (key.ctrl || key.meta || key.super) return;
        if (!confirmation() && !installPrompt()) {
          if (list.filtering() && canFilter()) {
            if (key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
            return list.handleFilterKey(text, key);
          }
          if (tab() === 'Add' && isTopLevel()) {
            return;
          }
          if (splitColumns() && !detailFocused() && key.rightArrow && focusedServer()) {
            setSelected(focusedServer());
            setActionCursor(0);
            setDetailFocused(true);
            return true;
          }
          if (splitColumns() && detailFocused() && !installPrompt() && key.leftArrow) {
            setDetailFocused(false);
            setSelected(undefined);
            return true;
          }
          if (text === '/' && canFilter()) {
            list.setFiltering(true);
            list.setIndex(0);
            return true;
          }
          if (text === '/' && tab() === 'Browse' && isTopLevel()) {
            setBrowseSearching(true);
            return true;
          }
          if (text === 'f' && !detailFocused()) {
            if (tab() === 'Import') rescan();
            else if (tab() === 'Browse')
              actions.run(lastQuery() ? {type: 'search', query: lastQuery()} : {type: 'recommended'});
            else actions.refresh();
            return true;
          }
          if (text === 'a' && tab() === 'Installed' && isTopLevel() && !detailFocused()) {
            switchTab('Add');
            return true;
          }
          const server = focusedServer();
          const problem = server && !toolsView() && !adding() ? describeMcpProblem(server) : undefined;
          const fix = problem?.fixAction;
          if (
            server &&
            ((text === 'r' && fix === 'retry') ||
              (text === 's' && fix === 'sign-in') ||
              (text === 'e' && (fix === 'values' || fix === 'endpoint')))
          ) {
            setSelected(server);
            list.setIndex(0);
            fixMcpProblem(server, actionContext);
            return true;
          }
          if (isTopLevel() && !list.filtering() && !list.query()) {
            if (text === '1') return (void switchTab('Installed'), true);
            if (text === '2') return (void switchTab('Browse'), true);
            if (text === '3') return (void switchTab('Add'), true);
            if (text === '4') return (void switchTab('Import'), true);
          }
        }
      },
    },
  );

  const canSwitchTabsByKey = () =>
    dialogActive() &&
    !task.busy() &&
    !props.embedded &&
    isTopLevel() &&
    !list.filtering() &&
    !list.query() &&
    !browseSearching() &&
    !pasteInReview() &&
    !pasteHasDraft();

  const rotateTab = (delta: 1 | -1) => {
    const idx = MCP_STUDIO_TABS.indexOf(tab());
    switchTab(MCP_STUDIO_TABS[(idx + delta + MCP_STUDIO_TABS.length) % MCP_STUDIO_TABS.length]!);
  };

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => (stroke.key === 'right' ? false : void rotateTab(1)),
        'tabs:previous': stroke => (stroke.key === 'left' ? false : void rotateTab(-1)),
      },
    },
    {isActive: canSwitchTabsByKey},
  );

  function safeTextFallback(value: string): string {
    return sanitizePastedEntry(value, false);
  }

  createEffect(() => {
    props.onSubflowChange?.(
      Boolean(
        (selected() && !splitColumns()) ||
        detailFocused() ||
        catalog() ||
        installPrompt() ||
        adding() ||
        problemsView() ||
        form() ||
        confirmation() ||
        flow() ||
        discardForm() ||
        pasteInReview() ||
        pasteHasDraft() ||
        list.filtering() ||
        list.query() ||
        browseSearching() ||
        tab() !== 'Installed',
      ),
    );
    props.onFullscreenChange?.(Boolean(flow() || pasteInReview() || confirmation() || discardForm()));
  });

  const title = () =>
    problemsView()
      ? 'MCP configuration diagnostics'
      : form()
        ? adding()
          ? 'Add MCP tool'
          : 'MCP settings'
        : confirmation()
          ? 'Confirm change'
          : installPrompt()
            ? `Add ${installPrompt()!.catalog.name}`
            : selected() && !splitColumns()
              ? toolsView()
                ? `${selected()!.name} · Tools`
                : selected()!.name
              : toolsView() && selected()
                ? `${selected()!.name} · Tools`
                : adding()
                  ? 'Add MCP tool'
                  : catalog()
                    ? catalog()!.name
                    : 'MCP Studio';

  const enterAction = () => {
    const id = list.selected()?.id;
    if (id?.startsWith('server:')) return splitColumns() ? 'actions' : 'manage';
    if (id === 'refresh') return 'retry';
    return 'select';
  };

  const compactFooter = () => size.width < 64 || (availableRows() ?? 24) <= 16;

  const isTopLevelTabView = () =>
    !toolsView() &&
    !problemsView() &&
    !form() &&
    !confirmation() &&
    !installPrompt() &&
    !adding() &&
    !catalog() &&
    !pasteInReview() &&
    (!selected() || splitColumns());

  const refreshCurrentTab = () => {
    if (task.busy()) return;
    if (tab() === 'Import') rescan();
    else if (tab() === 'Browse')
      actions.run(lastQuery() ? {type: 'search', query: lastQuery()} : {type: 'recommended'});
    else actions.refresh();
  };

  const focusDetailActions = () => {
    if (task.busy() || !splitColumns() || detailFocused() || !focusedServer()) return;
    setSelected(focusedServer());
    setActionCursor(0);
    setDetailFocused(true);
  };

  const submitBrowseSearch = () => {
    if (task.busy() || !browseSearching()) return;
    setBrowseSearching(false);
    const q = browseQuery().trim();
    if (q) actions.run({type: 'search', query: q});
    else actions.run({type: 'recommended'});
  };

  const submitActiveForm = () => {
    const currentForm = form();
    if (task.busy() || !currentForm) return;
    submitMcpFormStep(currentForm, {
      existingNames,
      setForm,
      setNoticeTone,
      setMessage,
      hasConfirmation: () => Boolean(confirmation()),
      onConfirmedForm: submitted => {
        formBeforeConfirm = submitted;
      },
    });
  };

  const footerItems = createMemo<FooterActionItem[]>(() => {
    const busy = task.busy();
    const compact = compactFooter();
    const topLevel = isTopLevelTabView();
    const currentForm = form();

    if (tab() === 'Add' && topLevel) {
      if (compact) {
        return [
          {id: 'preview', keys: 'Enter', label: 'preview'},
          {id: 'close', keys: 'Esc', label: 'close', onTrigger: close},
        ];
      }
      return [
        {id: 'preview', keys: 'Enter', label: 'preview'},
        {id: 'actions', keys: '↓', label: 'actions'},
        {
          id: 'switch',
          keys: 'Tab',
          label: 'switch',
          disabled: !canSwitchTabsByKey(),
          onTrigger: () => {
            if (canSwitchTabsByKey()) rotateTab(1);
          },
        },
        {id: 'close', keys: 'Esc', label: 'close', onTrigger: close},
      ];
    }

    if (list.filtering()) {
      return [
        {id: 'type', label: 'Type to filter'},
        {
          id: 'finish',
          keys: 'Enter',
          label: 'finish',
          onTrigger: () => {
            list.setFiltering(false);
          },
        },
        {id: 'clear', keys: 'Esc', label: 'clear', onTrigger: close},
      ];
    }

    if (browseSearching()) {
      return [
        {id: 'type', label: 'Type to search registry'},
        {id: 'search', keys: 'Enter', label: 'search', disabled: busy, onTrigger: submitBrowseSearch},
        {id: 'clear', keys: 'Esc', label: 'clear', onTrigger: close},
      ];
    }

    if (currentForm) {
      return [
        {
          id: 'submit',
          keys: 'Enter',
          label: currentForm.at + 1 === currentForm.labels.length ? 'confirm' : 'next',
          disabled: busy,
          onTrigger: submitActiveForm,
        },
        {id: 'switch-fields', keys: 'Tab', label: 'switch fields'},
        {id: 'back', keys: 'Esc', label: 'back', onTrigger: close},
      ];
    }

    if (splitColumns() && detailFocused()) {
      return [
        {id: 'move', keys: '↑/↓', label: 'action'},
        {
          id: 'run',
          keys: 'Enter',
          label: 'run',
          disabled: busy || detailChoices().length === 0,
          onTrigger: () => {
            if (!task.busy()) detailChoices()[actionCursor()]?.choose();
          },
        },
        {id: 'back', keys: '←/Esc', label: 'back to list', onTrigger: close},
      ];
    }

    if (splitColumns()) {
      return [
        ...(compact ? [] : [{id: 'move', keys: '↑/↓', label: 'select'}]),
        {
          id: 'actions',
          keys: '→',
          label: 'actions',
          disabled: busy || !focusedServer(),
          onTrigger: focusDetailActions,
        },
        {
          id: 'filter',
          keys: '/',
          label: 'filter',
          disabled: busy || !canFilter(),
          onTrigger: () => {
            if (canFilter() && !task.busy()) {
              list.setFiltering(true);
              list.setIndex(0);
            }
          },
        },
        {id: 'refresh', keys: 'f', label: 'refresh', disabled: busy, onTrigger: refreshCurrentTab},
        {id: 'close', keys: 'Esc', label: busy ? 'cancel' : 'close', onTrigger: close},
      ];
    }

    if (compact) {
      return [
        {
          id: 'enter',
          keys: 'Enter',
          label: enterAction(),
          disabled: busy,
          onTrigger: () => {
            if (!task.busy()) list.selected()?.choose();
          },
        },
        {id: 'close', keys: 'Esc', label: busy ? 'cancel' : topLevel ? 'close' : 'back', onTrigger: close},
      ];
    }

    return [
      {id: 'move', keys: '↑/↓', label: 'move'},
      {
        id: 'enter',
        keys: 'Enter',
        label: enterAction(),
        disabled: busy,
        onTrigger: () => {
          if (!task.busy()) list.selected()?.choose();
        },
      },
      ...(tab() === 'Browse' && topLevel
        ? [
            {
              id: 'search',
              keys: '/',
              label: 'search',
              disabled: busy,
              onTrigger: () => {
                if (!task.busy()) setBrowseSearching(true);
              },
            },
          ]
        : []),
      {id: 'refresh', keys: 'f', label: 'refresh', disabled: busy, onTrigger: refreshCurrentTab},
      {id: 'close', keys: 'Esc', label: busy ? 'cancel' : topLevel ? 'close' : 'back', onTrigger: close},
    ];
  });

  const setup = {
    get width() {
      return size.width;
    },
    get snapshot() {
      return snapshot();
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
      setPasteReviewState(undefined);
      setPasteDraftText('');
      setFlow(undefined);
      list.setIndex(0);
      if (opts?.connectAttempted) {
        handlePostConnect(server);
      } else {
        setTab('Installed');
        setSelected(server);
        setDetailFocused(splitColumns());
        setMessage(`Saved ${server.name}. Choose Connect now whenever you're ready.`);
        setNoticeTone('info');
      }
    },
    onBack: () => {
      setPasteReviewState(undefined);
      setFlow(undefined);
    },
  };

  const body = () => (
    <McpManagerBody
      embedded={props.embedded}
      title={title()}
      width={size.width}
      availableRows={availableRows()}
      tab={tab()}
      onSelectTab={switchTab}
      importCount={importNewCount()}
      footerItems={footerItems()}
      footerActive={dialogActive()}
      showFooter={Boolean(props.embedded)}
      snapshot={snapshot()}
      loadError={loadError()}
      selected={selected()}
      detailFocused={detailFocused()}
      actionCursor={actionCursor()}
      onActionCursorChange={setActionCursor}
      onInvokeDetailAction={invokeDetailAction}
      actionContext={actionContext}
      adding={adding()}
      problemsView={problemsView()}
      form={form()}
      confirmation={confirmation()}
      installPrompt={installPrompt()}
      catalog={catalog()}
      entries={entries()}
      lastQuery={lastQuery()}
      browseQuery={browseQuery()}
      browseSearching={browseSearching()}
      onFocusBrowseSearch={() => setBrowseSearching(true)}
      justAdded={justAdded()}
      focusedServer={focusedServer()}
      filteredServersCount={filteredServers().length}
      filteredToolsCount={filteredTools().length}
      toolsView={toolsView()}
      canFilter={canFilter()}
      filtering={list.filtering()}
      query={list.query()}
      windowed={list.windowed()}
      cursor={list.index()}
      onCursorChange={index => list.setIndex(index)}
      busy={task.busy()}
      message={message()}
      noticeTone={noticeTone()}
      progress={actions.progress}
      onPasteForm={raw => {
        setMessage('');
        appendMcpFormText(raw, setForm, true);
      }}
      pasteProps={{
        draftText: pasteDraftText,
        onDraftTextChange: setPasteDraftText,
        onSnapshot: setup.onSnapshot,
        onAdded: setup.onAdded,
        onBack: () => switchTab('Installed'),
        onOpenManual: transport => buildManualServerForm(transport, formCallbacks),
        onOpenReview: (candidates, problems) => setPasteReviewState({candidates, problems}),
        onOpenDiscard: () => setPasteDiscardOpen(true),
        onReviewChange: () => {},
        onDraftChange: () => {},
        pasteInReview: pasteInReview(),
        pasteHasDraft: pasteHasDraft(),
      }}
    />
  );

  const main = () => (
    <Show
      when={!confirmation()}
      fallback={
        <McpConfirmationDialog
          width={size.width}
          title={title()}
          summary={confirmation()?.summary ?? ''}
          choices={list.filtered()}
          cursor={list.index()}
          onCursorChange={index => list.setIndex(index)}
          onClose={close}
        />
      }
    >
      <Show
        when={!props.embedded}
        fallback={
          <Box flexDirection="column" width="100%" minWidth={0}>
            {body()}
          </Box>
        }
      >
        <Panel
          width={size.width}
          title={title()}
          accent={theme.color('accent')}
          onClose={props.onClose}
          footer={<ClickableFooterBar items={footerItems()} isActive={dialogActive()} />}
        >
          {body()}
        </Panel>
      </Show>
    </Show>
  );

  return (
    <Show when={!isFallback()} fallback={props.fallback}>
      <Show when={flow() || discardForm() || pasteReviewState() || pasteDiscardOpen()} fallback={main()}>
        <Show when={pasteDiscardOpen()}>
          <DiscardForm
            width={size.width}
            title="Discard pasted setup?"
            keep={() => {
              setPasteDiscardOpen(false);
            }}
            discard={() => {
              setPasteDiscardOpen(false);
              setPasteDraftText('');
              switchTab('Installed');
            }}
          />
        </Show>
        <Show when={pasteReviewState()}>
          {state => (
            <CandidateReview
              {...setup}
              mode="paste"
              groups={[
                {
                  items: state().candidates.map(candidate => ({
                    candidate,
                    alreadyConfigured:
                      snapshot()?.servers.some(
                        server =>
                          server.name === candidate.name ||
                          (candidate.config.transport === 'http' && server.endpoint === candidate.config.url),
                      ) ?? false,
                  })),
                },
              ]}
              problems={state().problems}
              onAdded={(server, opts) => {
                setPasteReviewState(undefined);
                setPasteDraftText('');
                setup.onAdded(server, opts);
              }}
              onBack={() => setPasteReviewState(undefined)}
            />
          )}
        </Show>
        <Show when={flow() === 'paste'}>
          <PasteSetup {...setup} initialSnippet={pastePreset().snippet} autoParse={pastePreset().autoParse} />
        </Show>
        <Show when={flow() === 'import'}>
          <ImportSetup {...setup} sources={sources()} />
        </Show>
        <Show when={flow() === 'values' ? activeDetailServer() : undefined}>
          {server => (
            <EnvEditor
              width={size.width}
              server={server()}
              initialKey={initialKey()}
              onSnapshot={acceptSnapshot}
              onBack={() => {
                setFlow(undefined);
                const latest = snapshot()?.servers.find(item => item.name === server().name);
                if (
                  latest &&
                  latest.transport === 'http' &&
                  (latest.connection === 'needs-auth' || ['needs-login', 'expired'].includes(latest.auth.state))
                ) {
                  openAuth(latest, false);
                }
              }}
            />
          )}
        </Show>
        <Show when={flow() === 'auth' ? (authServer() ?? activeDetailServer()) : undefined}>
          {server => (
            <AuthWizard
              width={size.width}
              server={server()}
              autoTriggered={authAutoTriggered()}
              onSnapshot={acceptSnapshot}
              onDone={msg => {
                setFlow(undefined);
                setAuthAutoTriggered(false);
                setTab('Installed');
                const latest = snapshot()?.servers.find(item => item.name === server().name);
                if (latest) setSelected(latest);
                if (msg) {
                  setNoticeTone('success');
                  setMessage(msg);
                }
              }}
              onBack={() => {
                setFlow(undefined);
                setAuthAutoTriggered(false);
              }}
            />
          )}
        </Show>
        <Show when={discardForm()}>
          <DiscardForm
            width={size.width}
            keep={() => {
              setDiscardForm(false);
            }}
            discard={() => {
              setDiscardForm(false);
              setForm(undefined);
            }}
          />
        </Show>
      </Show>
    </Show>
  );
}
