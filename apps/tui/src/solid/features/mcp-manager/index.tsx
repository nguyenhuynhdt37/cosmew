/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, onCleanup, Show} from 'solid-js';
import {usePaste, type JSX} from '@opentui/solid';
import type {McpCatalogItem, McpManagedServer, McpManagementAction, McpManagerSnapshot} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {Box, Panel, useDialogRows, useFilterableList} from '../../ui';
import {sanitizePastedEntry, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import {useMcpImportSources} from './discovery';
import {PasteSetup} from './paste';
import {ImportSetup} from './import';
import {EnvEditor} from './env-editor';
import {DiscardForm} from './setup-ui';
import {appendMcpFormText, handleMcpFormKey, submitMcpFormStep, type McpForm} from './server-form';
import {fixMcpProblem, McpConfirmationDialog, type McpChoice, type McpServerActionContext} from './server-detail';
import {buildMcpDialogChoices, McpManagerBody, useMcpManagerActions} from './manager-views';

const mcpPasteDecoder = new TextDecoder();

type View = 'Configured' | 'Discover' | 'Recommended';

/** Presentation only: all operations use the injected SDK manager, never a process launcher. */
export function McpManagerDialog(
  props: DialogProps & {
    fallback?: JSX.Element;
    initialAdd?: boolean;
    embedded?: boolean;
    onSubflowChange?: (locked: boolean) => void;
    onFullscreenChange?: (fullscreen: boolean) => void;
  },
) {
  const theme = useTheme();
  const router = useOverlay();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();

  const [snapshot, setSnapshot] = createSignal<McpManagerSnapshot>();
  const [loadError, setLoadError] = createSignal(false);
  const [view, setView] = createSignal<View>('Configured');
  const [entries, setEntries] = createSignal<McpCatalogItem[]>([]);
  const [nextCursor, setNextCursor] = createSignal<string>();
  const [lastQuery, setLastQuery] = createSignal('');
  const [selected, setSelected] = createSignal<McpManagedServer>();
  const [catalog, setCatalog] = createSignal<McpCatalogItem>();
  const [toolsView, setToolsView] = createSignal(false);
  const [advanced, setAdvanced] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  const [flow, setFlow] = createSignal<'paste' | 'import' | 'values' | undefined>(
    props.initialAdd ? 'paste' : undefined,
  );
  const [initialKey, setInitialKey] = createSignal<string>();
  const [justAdded, setJustAdded] = createSignal<string[]>([]);
  const sources = useMcpImportSources(() => snapshot()?.servers);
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
    setAdvanced,
    setToolsView,
    setQuery: value => list.setQuery(value),
    setFiltering: value => list.setFiltering(value),
    setCursor: index => list.setIndex(index),
    setMessage,
    setNoticeTone,
  });

  const existingNames = () => snapshot()?.servers.map(server => server.name) ?? [];
  const matchesQuery = (q: string, ...values: (string | undefined)[]) =>
    !q || values.some(value => value?.toLocaleLowerCase().includes(q));
  const openValues = (key?: string) => {
    setInitialKey(key);
    setFlow('values');
  };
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

  const switchView = (next: View) => {
    if (task.busy()) return;
    setToolsView(false);
    setProblemsView(false);
    list.clearFilter();
    setAdvanced(false);
    setAdding(false);
    setView(next);
    setSelected(undefined);
    setCatalog(undefined);
    setEntries([]);
    setNextCursor(undefined);
    setMessage('');
    if (next === 'Recommended') actions.run({type: 'recommended'});
    if (next === 'Discover')
      openForm(['Search official registry'], values => actions.run({type: 'search', query: values[0]!}));
  };

  const formCallbacks = {openForm, ask, existingNames, setMessage, setNoticeTone};
  const actionContext: McpServerActionContext = {
    run: actions.run,
    ask,
    openForm,
    openValues,
    existingNames,
    setToolsView,
    setAdvanced,
    clearFilter: () => list.clearFilter(),
    setCursor: index => list.setIndex(index),
    setMessage,
    setNoticeTone,
    justAdded,
  };

  const canFilter = () =>
    view() === 'Configured' &&
    !adding() &&
    !advanced() &&
    !problemsView() &&
    !form() &&
    !confirmation() &&
    (!selected() || toolsView());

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
    const short = (availableRows() ?? 24) <= 16;
    const embeddedDelta = props.embedded ? 1 : 0;
    const focusedProblem = (() => {
      const server = serverForChoice(choice);
      return !!server && !!describeMcpProblem(server);
    })();
    const limit = narrow
      ? Math.max(1, (selected() || focusedProblem ? 3 : 6) - embeddedDelta)
      : short
        ? 4
        : selected()
          ? 6
          : 10;
    return Math.max(1, Math.min(size.visibleRows, limit));
  };

  const list = useFilterableList<McpChoice>({
    items: rawQuery =>
      buildMcpDialogChoices({
        rawQuery,
        problemsView: problemsView(),
        snapshot: snapshot(),
        loadError: loadError(),
        toolsView: toolsView(),
        selected: selected(),
        advanced: advanced(),
        adding: adding(),
        confirmation: confirmation(),
        view: view(),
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
        onSetNoticeTone: setNoticeTone,
        onSetMessage: setMessage,
        onSetFlow: setFlow,
        onSelectServer: server => {
          setSelected(server);
          list.clearFilter();
          setAdvanced(false);
          setMessage('');
        },
        onStartAdding: () => {
          setAdding(true);
          list.setIndex(0);
          setMessage('');
        },
        onSwitchView: switchView,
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

  const close = () => {
    if (actions.cancelInFlight()) return;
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
    if (toolsView()) {
      setToolsView(false);
      list.setIndex(0);
      setMessage('');
      return;
    }
    if (advanced()) {
      setAdvanced(false);
      list.setIndex(0);
      setMessage('');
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
    if (view() !== 'Configured') {
      switchView('Configured');
      return;
    }
    router.close();
  };

  useKeymap(
    {
      previous: () => {
        if (!task.busy() && !form()) list.move(-1);
      },
      next: () => {
        if (!task.busy() && !form()) list.move(1);
      },
      close,
      submit: () => {
        if (task.busy()) return;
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
        } else list.selected()?.choose();
      },
    },
    {isActive: () => !isFallback() && !flow() && !discardForm()},
  );

  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const dialogActive = () => !isFallback() && !flow() && !discardForm();
  const pasteEnabled = useInputEnabled(() => dialogActive() && !task.busy());
  usePaste(event => {
    if (!pasteEnabled() || form() || !list.filtering() || !canFilter()) return;
    if (event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    const clean = sanitizePastedEntry(mcpPasteDecoder.decode(event.bytes), false);
    if (clean) list.appendQuery(clean);
  });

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
        if (!confirmation()) {
          if (list.filtering() && canFilter()) {
            if (key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
            return list.handleFilterKey(text, key);
          }
          if (text === '/' && canFilter()) {
            list.setFiltering(true);
            list.setIndex(0);
            return true;
          }
          if (text === 'f') {
            actions.refresh();
            return true;
          }
          if (text === 'a' && view() === 'Configured' && !selected() && !adding() && !problemsView()) {
            setFlow('paste');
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
          if (key.tab) {
            if (props.embedded) return;
            switchView(view() === 'Configured' ? 'Discover' : view() === 'Discover' ? 'Recommended' : 'Configured');
            return true;
          }
          const atTopLevelList =
            !selected() &&
            !catalog() &&
            !adding() &&
            !problemsView() &&
            !toolsView() &&
            !advanced() &&
            !list.filtering() &&
            !list.query();
          if (atTopLevelList) {
            if (text === 'c') {
              switchView('Configured');
              return true;
            }
            if (text === 'd') {
              switchView('Discover');
              return true;
            }
            if (text === 'r') {
              switchView('Recommended');
              return true;
            }
          }
        }
      },
    },
  );

  createEffect(() => {
    props.onSubflowChange?.(
      Boolean(
        selected() ||
        catalog() ||
        adding() ||
        problemsView() ||
        form() ||
        confirmation() ||
        flow() ||
        discardForm() ||
        list.filtering() ||
        list.query() ||
        view() !== 'Configured',
      ),
    );
    props.onFullscreenChange?.(Boolean(flow() || confirmation() || discardForm()));
  });

  const title = () =>
    problemsView()
      ? 'MCP configuration diagnostics'
      : form()
        ? adding()
          ? 'Add MCP server'
          : 'MCP setup'
        : confirmation()
          ? 'Confirm MCP change'
          : selected()
            ? toolsView()
              ? `${selected()!.name} tools`
              : advanced()
                ? `${selected()!.name} · Advanced settings`
                : selected()!.name
            : adding()
              ? 'Add MCP server'
              : view() === 'Configured'
                ? 'MCP servers'
                : view() === 'Discover'
                  ? 'MCP registry'
                  : 'Recommended MCP servers';

  const enterAction = () => {
    const id = list.selected()?.id;
    if (id?.startsWith('server:')) return 'view';
    if (id === 'refresh') return 'refresh';
    return 'select';
  };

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
        ...latest.servers.filter(server => !names.has(server.name)).map(server => server.name),
      ]);
      acceptSnapshot(latest);
    },
    onAdded: (server: McpManagedServer) => {
      setSelected(server);
      setFlow(undefined);
      list.setIndex(0);
      setMessage('');
    },
    onBack: () => setFlow(undefined),
  };

  const body = () => (
    <McpManagerBody
      embedded={props.embedded}
      title={title()}
      width={size.width}
      atRoot={!selected() && !adding() && !problemsView() && !form() && view() === 'Configured'}
      compactFooter={size.width < 64 || (availableRows() ?? 24) <= 16}
      snapshot={snapshot()}
      loadError={loadError()}
      view={view()}
      selected={selected()}
      adding={adding()}
      problemsView={problemsView()}
      form={form()}
      confirmation={confirmation()}
      catalog={catalog()}
      justAdded={justAdded()}
      focusedServer={focusedServer()}
      filteredServersCount={filteredServers().length}
      filteredToolsCount={filteredTools().length}
      toolsView={toolsView()}
      advanced={advanced()}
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
      enterAction={enterAction()}
      onPasteForm={raw => {
        setMessage('');
        appendMcpFormText(raw, setForm, true);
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
        <Panel width={size.width} title={title()} accent={theme.color('accent')}>
          {body()}
        </Panel>
      </Show>
    </Show>
  );

  return (
    <Show when={!isFallback()} fallback={props.fallback}>
      <Show when={flow() || discardForm()} fallback={main()}>
        <Show when={flow() === 'paste'}>
          <PasteSetup {...setup} />
        </Show>
        <Show when={flow() === 'import'}>
          <ImportSetup {...setup} sources={sources()} />
        </Show>
        <Show when={flow() === 'values' ? selected() : undefined}>
          {server => (
            <EnvEditor
              width={size.width}
              server={server()}
              initialKey={initialKey()}
              onSnapshot={acceptSnapshot}
              onBack={setup.onBack}
            />
          )}
        </Show>
        <Show when={discardForm()}>
          <DiscardForm
            width={size.width}
            keep={() => setDiscardForm(false)}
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
