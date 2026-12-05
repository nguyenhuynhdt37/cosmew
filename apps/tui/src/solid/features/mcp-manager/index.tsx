/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {McpManagementError} from '@cosmew/sdk';
import type {McpCatalogItem, McpManagedServer, McpManagementAction, McpManagerSnapshot} from '@cosmew/sdk';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  DialogBody,
  DialogFrame,
  KeyHint,
  Panel,
  SearchBox,
  TextLine,
  safeText,
  useDialogRows,
  wrapText,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {Overview, ServerDetails, ServerLabel, ProblemLines} from './components';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import {importLabel, setupNameError} from '../../../core/features/mcp-manager/setup';
import {useMcpImportSources} from './discovery';
import {PasteSetup} from './paste';
import {ImportSetup} from './import';
import {EnvEditor} from './env-editor';
import {DiscardForm} from './setup-ui';
import {remoteUrlError, serverRow, suggestedServerName} from './presentation';

type Choice = {id: string; label: string; content?: JSX.Element | (() => JSX.Element); choose: () => void};
type Form = {
  labels: string[];
  values: string[];
  at: number;
  secret?: boolean;
  finish: (values: string[]) => void;
  hints?: string[];
  validate?: (values: string[], at: number) => string | undefined;
  suggestName?: boolean;
  initial?: string[];
};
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
  const client = useClient();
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
  const openValues = (key?: string) => {
    setInitialKey(key);
    setFlow('values');
  };
  const acceptSnapshot = (latest: McpManagerSnapshot) => {
    setSnapshot(latest);
    setSelected(current => latest.servers.find(server => server.name === current?.name));
  };
  const openedAfterSetup = (server: McpManagedServer) => {
    setSelected(server);
    setFlow(undefined);
    setCursor(0);
    setMessage('');
  };
  const [problemsView, setProblemsView] = createSignal(false);
  const [cursor, setCursor] = createSignal(0);
  const [form, setForm] = createSignal<Form>();
  const [discardForm, setDiscardForm] = createSignal(false);
  let formBeforeConfirm: Form | undefined;
  const [confirmation, setConfirmation] = createSignal<{action: McpManagementAction; summary: string}>();
  const [message, setMessage] = createSignal('');
  const [noticeTone, setNoticeTone] = createSignal<'info' | 'success' | 'error'>('info');
  const [query, setQuery] = createSignal('');
  const [filtering, setFiltering] = createSignal(false);
  const [progress, setProgress] = createSignal('');

  let controller: AbortController | null = null;
  let mounted = true;

  onMount(() => {
    void client
      .mcpManager()
      .then(result => {
        if (mounted) setSnapshot(result);
      })
      .catch(() => {
        if (mounted) setLoadError(true);
      });
  });

  onCleanup(() => {
    mounted = false;
    controller?.abort();
  });

  const run = (action: McpManagementAction) => {
    if (controller) return;
    setMessage('');
    if (action.type === 'search') setLastQuery(action.query);
    setProgress(`${action.type}…`);
    const operation = new AbortController();
    controller = operation;
    void task.run(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        const result = await client.manageMcp(action, operation.signal);
        if (!mounted) return;
        // Snapshot remains authoritative even after cancellation: the operation may have completed.
        acceptSnapshot(result.snapshot);
        if (operation.signal.aborted) {
          setMessage('Cancelled. Check current state before retrying.');
          return;
        }
        setNoticeTone('success');
        setMessage(result.message ?? 'Done.');
        if (result.entries) {
          setEntries(result.entries);
          setNextCursor(result.nextCursor);
          setCursor(0);
          setCatalog(undefined);
        }
        if (result.logout)
          setMessage(
            `Local credentials: ${result.logout.localCleared ? 'cleared' : 'not cleared'}; remote revocation: ${result.logout.remoteStatus}.`,
          );
        if (action.type === 'add' || action.type === 'install') setAdding(false);
        if (action.type === 'add' || action.type === 'install' || action.type === 'remove') {
          setAdvanced(false);
          setToolsView(false);
          setQuery('');
          setFiltering(false);
        }
        setSelected(current =>
          result.snapshot.servers.find(
            server =>
              server.name === (action.type === 'add' || action.type === 'install' ? action.name : current?.name),
          ),
        );
      } catch (error) {
        if (action.type === 'login' && !operation.signal.aborted && mounted) {
          const latest = await client.mcpManager().catch(() => undefined);
          if (latest && mounted && !operation.signal.aborted) {
            setSnapshot(latest);
            setSelected(current => latest.servers.find(server => server.name === current?.name));
          }
        }
        if (mounted) {
          setNoticeTone('error');
          setMessage(
            operation.signal.aborted
              ? 'Cancelled. Check current state before retrying.'
              : error instanceof McpManagementError
                ? safeText(error.message)
                : 'MCP action failed. Open Connection diagnostics for details.',
          );
        }
      } finally {
        signal.removeEventListener('abort', abort);
        controller = null;
        if (mounted) setProgress('');
      }
    });
  };

  const refresh = () => {
    if (controller) return;
    const operation = new AbortController();
    controller = operation;
    setProgress('Refreshing status…');
    setMessage('');
    void task.run(async () => {
      try {
        const latest = await client.mcpManager();
        if (!mounted) return;
        acceptSnapshot(latest);
        setLoadError(false);
        setNoticeTone('info');
        setMessage(
          operation.signal.aborted
            ? 'Cancelled. Check current state before retrying.'
            : 'Status refreshed. Use Connect or Reconnect to check a live connection.',
        );
      } catch {
        if (mounted) {
          setNoticeTone('error');
          setMessage('Could not refresh status. Try again.');
        }
      } finally {
        controller = null;
        if (mounted) setProgress('');
      }
    });
  };

  const ask = (action: McpManagementAction, summary: string) => {
    setConfirmation({action, summary});
    setCursor(0);
  };

  const openForm = (
    labels: string[],
    finish: Form['finish'],
    secret = false,
    initial?: string[],
    guidance?: Pick<Form, 'hints' | 'validate' | 'suggestName'>,
  ) => {
    setMessage('');
    setNoticeTone('info');
    setForm({labels, values: initial ?? labels.map(() => ''), initial, at: 0, finish, secret, ...guidance});
    setCursor(0);
  };

  const switchView = (next: View) => {
    if (task.busy()) return;
    setToolsView(false);
    setProblemsView(false);
    setQuery('');
    setFiltering(false);
    setAdvanced(false);
    setAdding(false);
    setView(next);
    setSelected(undefined);
    setCatalog(undefined);
    setEntries([]);
    setNextCursor(undefined);
    setCursor(0);
    setMessage('');
    if (next === 'Recommended') run({type: 'recommended'});
    if (next === 'Discover') openForm(['Search official registry'], values => run({type: 'search', query: values[0]!}));
  };

  const nameError = (name: string) => {
    return setupNameError(name, snapshot()?.servers.map(server => server.name) ?? []);
  };

  const manual = (transport: 'http' | 'stdio') => {
    if (transport === 'http') {
      openForm(
        ['Server URL', 'Server name'],
        values => {
          const url = new URL(values[0]!).href;
          ask(
            {type: 'add', name: values[1]!, config: {transport, url}},
            `Add remote ${values[1]} at ${url}? No download.`,
          );
        },
        false,
        undefined,
        {
          hints: [
            'Paste the MCP endpoint, for example https://developers.openai.com/mcp',
            'A local label for this connection. A name is suggested from the URL; you can change it.',
          ],
          suggestName: true,
          validate: (values, at) => (at === 0 ? remoteUrlError(values[0]!) : nameError(values[1]!)),
        },
      );
    } else {
      openForm(
        ['Server name', 'Local executable', 'Arguments as JSON array (or empty)'],
        values => {
          const args = values[2] ? (JSON.parse(values[2]) as string[]) : [];
          ask(
            {type: 'add', name: values[0]!, config: {transport, command: values[1]!, args}},
            `Add local ${values[0]}: ${values[1]} ${args.join(' ')}? Connecting starts this executable.`,
          );
        },
        false,
        undefined,
        {
          hints: [
            'A short label, for example local-docs',
            'The program to start, for example node or npx',
            'For example ["/path/to/server.js"]. Leave empty for no arguments.',
          ],
          validate: (values, at) => {
            if (at === 0) return nameError(values[0]!);
            if (at === 1 && !values[1]?.trim()) return 'Enter the executable to start.';
            if (at === 2) {
              try {
                const args: unknown = values[2] ? JSON.parse(values[2]) : [];
                if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error();
              } catch {
                return 'Arguments must be a JSON array of strings, for example ["--port", "3000"].';
              }
            }
          },
        },
      );
    }
  };

  const edit = (server: McpManagedServer) => {
    let endpoint = '';
    if (server.transport === 'http' && server.endpoint) {
      try {
        const url = new URL(server.endpoint);
        if (!url.username && !url.password && !url.search && !url.hash) endpoint = url.href;
      } catch {
        /* Redacted or unavailable endpoint: request explicit replacement. */
      }
    }
    openForm(
      server.transport === 'http'
        ? ['Replacement HTTP endpoint (no credentials)']
        : ['Replacement local executable', 'Replacement arguments as JSON array (or empty)'],
      values => {
        try {
          if (server.transport === 'http') {
            const url = new URL(values[0]!);
            if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
              throw new Error();
            ask(
              {type: 'edit', name: server.name, config: {transport: 'http', url: url.href, enabled: server.enabled}},
              `Replace ${server.name} endpoint with ${url.href}? Old headers are cleared; stored credential handling follows host policy.`,
            );
          } else {
            const args: unknown = values[1] ? JSON.parse(values[1]) : [];
            if (!values[0] || !Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error();
            ask(
              {
                type: 'edit',
                name: server.name,
                config: {transport: 'stdio', command: values[0]!, args, enabled: server.enabled},
              },
              `Replace ${server.name} with ${values[0]} ${args.join(' ')}? Existing environment variables are kept. Connecting starts this executable.`,
            );
          }
        } catch {
          setMessage('Invalid replacement. Use a credential-free HTTP URL or executable and JSON string arguments.');
        }
      },
      false,
      server.transport === 'http' ? [endpoint] : ['', ''],
    );
  };

  const bearerChoice = (server: McpManagedServer): Choice => ({
    id: 'credential',
    label: 'Set bearer credential (masked)',
    choose: () =>
      openForm(
        ['Bearer credential'],
        values =>
          ask(
            {
              type: 'credentials',
              name: server.name,
              bearer: values[0]!,
              ...(server.endpoint ? {expectedEndpoint: server.endpoint} : {}),
            },
            `Replace secure credential for ${server.name}?`,
          ),
        true,
      ),
  });

  const authenticationChoice = (server: McpManagedServer): Choice => ({
    id: 'authenticate',
    label:
      server.auth.method === 'github-pat' ? 'Set GitHub personal access token' : 'Sign in (authenticate in browser)',
    choose: () => {
      if (server.auth.method !== 'github-pat') {
        run({type: 'login', name: server.name});
        return;
      }
      openForm(
        ['GitHub personal access token'],
        values => ask({type: 'login', name: server.name, bearer: values[0]!}, `Save GitHub token for ${server.name}?`),
        true,
      );
    },
  });

  const browserSignInAvailable = (server: McpManagedServer) =>
    !['metadata-unavailable', 'metadata-invalid', 'client-registration-required', 'unsupported-flow'].some(
      issue => issue === server.auth.issue,
    );
  const fixProblem = (server: McpManagedServer) => {
    switch (describeMcpProblem(server)?.fixAction) {
      case 'retry':
        run({type: 'reconnect', name: server.name});
        return;
      case 'sign-in':
        (server.auth.method === 'github-pat' || browserSignInAvailable(server)
          ? authenticationChoice(server)
          : bearerChoice(server)
        ).choose();
        return;
      case 'values':
        openValues(/^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1]);
        return;
      case 'endpoint':
        edit(server);
    }
  };

  const advancedChoices = (server: McpManagedServer): Choice[] => [
    ...(server.transport === 'http'
      ? [
          authenticationChoice(server),
          {id: 'logout', label: 'Log out', choose: () => run({type: 'logout', name: server.name})},
          ...(server.auth.method === 'github-pat' ? [] : [bearerChoice(server)]),
          {
            id: 'clear',
            label: 'Clear bearer credential',
            choose: () =>
              ask(
                {type: 'credentials', name: server.name, bearer: null},
                `Clear secure credential for ${server.name}?`,
              ),
          },
        ]
      : []),
    ...(server.installation.id
      ? []
      : [
          {
            id: 'edit',
            label: server.transport === 'http' ? 'Edit remote endpoint' : 'Replace local executable / arguments',
            choose: () => edit(server),
          },
        ]),
    {id: 'doctor', label: 'Check connection / diagnostics', choose: () => run({type: 'doctor', name: server.name})},
    {
      id: 'remove',
      label: 'Remove server',
      choose: () =>
        ask(
          {type: 'remove', name: server.name},
          [
            `Remove ${server.name}?`,
            'Its saved secrets are deleted from your keychain.',
            server.installation.state === 'ready' || server.installation.state === 'missing'
              ? 'The package Cosmew installed for it is removed too.'
              : '',
            server.transport === 'http' ? 'Cosmew also tries to sign you out of this server.' : '',
          ]
            .filter(Boolean)
            .join(' '),
        ),
    },
  ];

  const normalizedQuery = () => query().trim().toLocaleLowerCase();
  const matches = (...values: (string | undefined)[]) =>
    !normalizedQuery() || values.some(value => value?.toLocaleLowerCase().includes(normalizedQuery()));
  const filteredServers = createMemo(() =>
    (snapshot()?.servers ?? []).filter(server =>
      matches(server.name, server.endpoint, server.transport, server.source),
    ),
  );
  const filteredTools = createMemo(() =>
    (selected()?.tools ?? []).filter(tool => matches(tool.name, tool.description)),
  );
  const canFilter = () =>
    view() === 'Configured' &&
    !adding() &&
    !advanced() &&
    !problemsView() &&
    !form() &&
    !confirmation() &&
    (!selected() || toolsView());

  const configuredChoices = (): Choice[] => {
    const sel = selected();
    if (sel) {
      if (advanced()) return advancedChoices(sel);
      const staged = justAdded().includes(sel.name) && !sel.enabled;
      const connection: Choice = {
        id: 'reconnect',
        label: staged || sel.connection === 'stopped' ? 'Connect' : 'Reconnect',
        choose: () => run({type: staged ? 'enable' : 'reconnect', name: sel.name}),
      };
      const problem = describeMcpProblem(sel);
      return [
        ...(staged ? [connection] : []),
        {
          id: 'tools',
          label: `View tools (${sel.toolCount})`,
          choose: () => {
            setToolsView(true);
            setQuery('');
            setFiltering(false);
            setCursor(0);
          },
        },
        ...(!staged
          ? [
              connection,
              {
                id: 'enabled',
                label: sel.enabled ? 'Disable' : 'Enable',
                choose: () => run({type: sel.enabled ? 'disable' : 'enable', name: sel.name}),
              },
            ]
          : []),
        {
          id: 'values',
          label:
            sel.transport === 'http'
              ? `HTTP headers (${sel.headers?.length ?? 0})`
              : `Environment variables (${sel.env?.length ?? 0})`,
          choose: () => openValues(),
        },
        ...(problem?.fixLabel && problem.fixAction !== 'sign-in' && problem.fixAction !== 'retry'
          ? [{id: 'fix', label: problem.fixLabel, choose: () => fixProblem(sel)}]
          : []),
        ...(sel.transport === 'http' && !staged && problem?.fixAction === 'sign-in'
          ? sel.auth.method === 'github-pat'
            ? [authenticationChoice(sel)]
            : [...(browserSignInAvailable(sel) ? [authenticationChoice(sel)] : []), bearerChoice(sel)]
          : []),
        {
          id: 'diagnostics',
          label: 'Connection diagnostics',
          choose: () => run({type: 'doctor', name: sel.name}),
        },
        {
          id: 'advanced',
          label: 'Advanced settings',
          choose: () => {
            setAdvanced(true);
            setCursor(0);
            setMessage('');
          },
        },
      ];
    }
    if (adding()) {
      return [
        {id: 'remote', label: 'Remote server (HTTP URL)', choose: () => manual('http')},
        {id: 'local', label: 'Local server (stdio executable)', choose: () => manual('stdio')},
      ];
    }
    if (!snapshot() && !loadError()) return [];
    const list = filteredServers();
    const maxNameWidth = Math.min(32, Math.max(0, ...list.map(item => item.name.length)));
    const empty = !snapshot()?.servers.length;
    const incoming = importLabel(sources());
    const manualChoice: Choice = {
      id: 'manual',
      label: 'Set up manually…',
      choose: () => {
        setAdding(true);
        setCursor(0);
        setMessage('');
      },
    };
    return [
      ...(empty && !query()
        ? [
            {
              id: 'add',
              label: 'Paste a link or setup command…',
              choose: () => setFlow('paste'),
            },
            ...(incoming
              ? [
                  {
                    id: 'import',
                    label: incoming,
                    choose: () => {
                      setFlow('import');
                    },
                  },
                ]
              : []),
          ]
        : []),
      ...list.map(server => ({
        id: `server:${server.name}`,
        label: serverRow(server),
        content: () => (
          <ServerLabel
            server={server}
            nameWidth={maxNameWidth}
            staged={justAdded().includes(server.name) && !server.enabled}
          />
        ),
        choose: () => {
          setSelected(server);
          setQuery('');
          setFiltering(false);
          setAdvanced(false);
          setCursor(0);
          setMessage('');
        },
      })),
      ...(!query()
        ? [
            ...(!empty
              ? [
                  {id: 'add', label: 'Add server…', choose: () => setFlow('paste')},
                  ...(incoming
                    ? [
                        {
                          id: 'import',
                          label: incoming,
                          choose: () => {
                            setFlow('import');
                          },
                        },
                      ]
                    : []),
                  {id: 'discover', label: 'Browse MCP registry…', choose: () => switchView('Discover')},
                ]
              : []),
            {
              id: 'recommended',
              label: empty ? 'Browse recommended servers…' : 'Recommended servers…',
              choose: () => switchView('Recommended'),
            },
            manualChoice,
            ...(loadError() ? [{id: 'refresh', label: 'Refresh status', choose: refresh}] : []),
          ]
        : []),
      ...(snapshot()?.problems.length
        ? [
            {
              id: 'problems',
              label: `Configuration diagnostics (${snapshot()!.problems.length})`,
              choose: () => {
                setProblemsView(true);
                setCursor(0);
                setQuery('');
                setFiltering(false);
                setMessage('');
              },
            },
          ]
        : []),
    ];
  };

  const choices = createMemo<Choice[]>(() => {
    if (problemsView()) {
      return (snapshot()?.problems ?? []).map((problem, index) => ({
        id: String(index),
        label: problem,
        choose: () => {
          setNoticeTone('error');
          setMessage(problem);
        },
      }));
    }
    const conf = confirmation();
    if (toolsView() && selected() && !conf) {
      return filteredTools().map(tool => ({
        id: tool.name,
        label: tool.name,
        choose: () => {
          setNoticeTone('info');
          setMessage(tool.description.slice(0, 2000) || 'No description supplied.');
        },
      }));
    }
    if (conf) {
      return [
        {
          id: 'cancel',
          label: 'Cancel',
          choose: () => {
            setConfirmation(undefined);
            setForm(formBeforeConfirm);
            formBeforeConfirm = undefined;
            setCursor(0);
          },
        },
        {
          id: 'confirm',
          label: 'Confirm',
          choose: () => {
            const action = conf.action;
            formBeforeConfirm = undefined;
            setConfirmation(undefined);
            setCursor(0);
            run(action);
          },
        },
      ];
    }
    if (view() === 'Configured') return configuredChoices();
    const cat = catalog();
    if (cat) {
      return cat.recipes.map((recipe, index) => ({
        id: String(index),
        label:
          recipe.kind === 'npm'
            ? `Install ${recipe.packageName}@${recipe.version}`
            : recipe.kind === 'remote'
              ? `Add remote ${recipe.url}`
              : `Manual setup: ${recipe.reason}`,
        choose: () => {
          if (recipe.kind === 'manual') {
            setMessage('Open MCP servers and choose Set up manually.');
            return;
          }
          openForm(['Server name'], values => {
            const name = values[0]!;
            if (!/^[a-zA-Z0-9_-]{1,32}$/.test(name)) {
              setMessage('Invalid server name. Use 1–32 letters, digits, underscores or hyphens.');
              return;
            }
            if (recipe.kind === 'remote')
              ask(
                {
                  type: 'add',
                  name,
                  config: {transport: 'http', url: recipe.url},
                  source: view() === 'Recommended' ? 'recommended' : 'registry',
                  catalogId: cat.id,
                },
                `Add ${name} at ${recipe.url}? No download.`,
              );
            else
              ask(
                {
                  type: 'install',
                  name,
                  packageName: recipe.packageName,
                  version: recipe.version,
                  ...(recipe.integrity ? {integrity: recipe.integrity} : {}),
                  ...(recipe.bin ? {bin: recipe.bin} : {}),
                  catalogId: cat.id,
                },
                `Install ${recipe.packageName}@${recipe.version} as ${name} in the private managed area? Integrity: ${recipe.integrity ?? 'host must resolve and verify'}. This downloads and may start the local server.`,
              );
          });
        },
      }));
    }
    return [
      ...(view() === 'Discover'
        ? [
            {
              id: 'search',
              label: 'Search registry',
              choose: () => openForm(['Search official registry'], values => run({type: 'search', query: values[0]!})),
            },
          ]
        : []),
      ...entries().map(entry => ({
        id: entry.id,
        label: `${entry.name} · ${entry.tested ? 'Cosmew-tested' : 'Not compatibility tested'}`,
        choose: () => {
          setCatalog(entry);
          setCursor(0);
        },
      })),
      ...(view() === 'Recommended' && !snapshot()?.servers.length
        ? [{id: 'registry', label: 'Browse MCP registry…', choose: () => switchView('Discover')}]
        : []),
      ...(view() === 'Discover' && nextCursor()
        ? [
            {
              id: 'next-page',
              label: 'Next page',
              choose: () => run({type: 'search', query: lastQuery(), cursor: nextCursor()}),
            },
          ]
        : []),
    ];
  });

  const close = () => {
    if (controller) {
      controller.abort();
      setProgress('Cancelling… waiting for cleanup');
      return;
    }
    if (filtering() || query()) {
      setFiltering(false);
      setQuery('');
      setCursor(0);
      return;
    }
    if (problemsView()) {
      setProblemsView(false);
      setCursor(0);
      setMessage('');
      return;
    }
    const currentForm = form();
    if (currentForm) {
      if (currentForm.at > 0) setForm({...currentForm, at: currentForm.at - 1});
      else if (currentForm.values.some((value, at) => value !== (currentForm.initial?.[at] ?? ''))) {
        setDiscardForm(true);
        setCursor(0);
      } else setForm(undefined);
      return;
    }
    if (confirmation()) {
      setConfirmation(undefined);
      setForm(formBeforeConfirm);
      formBeforeConfirm = undefined;
      setCursor(0);
      return;
    }
    if (toolsView()) {
      setToolsView(false);
      setCursor(0);
      setMessage('');
      return;
    }
    if (advanced()) {
      setAdvanced(false);
      setCursor(0);
      setMessage('');
      return;
    }
    if (adding()) {
      setAdding(false);
      setCursor(0);
      setMessage('');
      return;
    }
    if (selected() || catalog()) {
      setSelected(undefined);
      setCatalog(undefined);
      setCursor(0);
      return;
    }
    if (view() !== 'Configured') {
      switchView('Configured');
      return;
    }
    router.close();
  };

  const focusedServer = () =>
    selected() ?? snapshot()?.servers.find(server => choices()[cursor()]?.id === `server:${server.name}`);
  const isFallback = () => Boolean(snapshot() && !snapshot()!.supported && props.fallback);

  useKeymap(
    {
      previous: () => {
        if (!task.busy() && !form()) setCursor(n => Math.max(0, n - 1));
      },
      next: () => {
        if (!task.busy() && !form()) setCursor(n => Math.max(0, Math.min(choices().length - 1, n + 1)));
      },
      close,
      submit: () => {
        if (task.busy()) return;
        if (filtering()) {
          setFiltering(false);
          return;
        }
        const currentForm = form();
        if (currentForm) {
          const error = currentForm.validate?.(currentForm.values, currentForm.at);
          if (error) {
            setNoticeTone('error');
            setMessage(error);
            return;
          }
          setMessage('');
          if (currentForm.at + 1 < currentForm.labels.length) {
            const values = [...currentForm.values];
            if (currentForm.suggestName && currentForm.at === 0 && !values[1])
              values[1] = suggestedServerName(values[0]!, snapshot()?.servers.map(server => server.name) ?? []);
            setForm({...currentForm, values, at: currentForm.at + 1});
          } else {
            for (let at = 0; at < currentForm.labels.length; at++) {
              const fieldError = currentForm.validate?.(currentForm.values, at);
              if (fieldError) {
                setForm({...currentForm, at});
                setNoticeTone('error');
                setMessage(fieldError);
                return;
              }
            }
            setForm(undefined);
            currentForm.finish(currentForm.values);
            if (confirmation()) formBeforeConfirm = currentForm;
          }
        } else choices()[cursor()]?.choose();
      },
    },
    {isActive: () => !isFallback() && !flow() && !discardForm()},
  );

  createKeybindings(
    {},
    {
      isActive: () => !isFallback() && !flow() && !discardForm(),
      onKey: (text, key) => {
        if (task.busy() || key.eventType === 'release' || key.ctrl || key.meta || key.escape || key.return) return;
        const currentForm = form();
        if (currentForm) {
          if (key.tab) {
            setMessage('');
            setForm(current =>
              current
                ? {...current, at: (current.at + (key.shift ? current.labels.length - 1 : 1)) % current.labels.length}
                : current,
            );
            return true;
          }
          if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
          setForm(current => {
            if (!current) return current;
            const values = [...current.values];
            values[current.at] =
              key.backspace || key.delete
                ? Array.from(values[current.at]!).slice(0, -1).join('')
                : (values[current.at] + safeText(text).replace(/\n/g, '')).slice(0, 4096);
            return {...current, values};
          });
          return true;
        }
        if (!confirmation()) {
          if (filtering() && canFilter()) {
            if (key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
            setQuery(value =>
              key.backspace || key.delete
                ? Array.from(value).slice(0, -1).join('')
                : (value + safeText(text).replace(/\n/g, '')).slice(0, 256),
            );
            setCursor(0);
            return true;
          }
          if (text === '/' && canFilter()) {
            setFiltering(true);
            setCursor(0);
            return true;
          }
          if (text === 'f') {
            refresh();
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
            setCursor(0);
            fixProblem(server);
            return true;
          }
          if (key.tab) {
            if (props.embedded) return;
            switchView(view() === 'Configured' ? 'Discover' : view() === 'Discover' ? 'Recommended' : 'Configured');
            return true;
          }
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
      },
    },
  );

  const hasFocusedProblem = () => {
    const server = focusedServer();
    return !!server && !!describeMcpProblem(server);
  };
  createEffect(() => {
    props.onSubflowChange?.(
      Boolean(
        selected() ||
        adding() ||
        problemsView() ||
        form() ||
        confirmation() ||
        flow() ||
        discardForm() ||
        filtering() ||
        view() !== 'Configured',
      ),
    );
    props.onFullscreenChange?.(Boolean(flow() || confirmation() || discardForm()));
  });
  const room = () => {
    const narrow = size.width < 64;
    const short = (availableRows() ?? 24) <= 16;
    const embeddedDelta = props.embedded ? 1 : 0;
    const limit = narrow
      ? Math.max(1, (selected() || hasFocusedProblem() ? 3 : 6) - embeddedDelta)
      : short
        ? 4
        : selected()
          ? 6
          : 10;
    return Math.max(1, Math.min(size.visibleRows, limit));
  };
  const first = () => Math.max(0, cursor() - room() + 1);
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

  const confirmationRows = () =>
    wrapText(safeText(confirmation()?.summary ?? ''), size.width - 2).map(line => line.trimEnd());
  const enterAction = () => {
    const id = choices()[cursor()]?.id;
    if (id?.startsWith('server:')) return 'view';
    if (id === 'add') return 'select';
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
    onAdded: openedAfterSetup,
    onBack: () => setFlow(undefined),
  };

  const inner = () => {
    const atRoot = !selected() && !adding() && !problemsView() && !form() && view() === 'Configured';
    const compactFooter = size.width < 64 || (availableRows() ?? 24) <= 16;
    return (
      <>
        <Show when={!props.embedded || !atRoot}>
          <Show when={props.embedded} fallback={null}>
            <TextLine bold color={theme.color('accent')}>
              {title()}
            </TextLine>
          </Show>
        </Show>
        <Show when={!snapshot()}>
          <TextLine color={theme.color(loadError() ? 'error' : 'info')}>
            {loadError() ? 'Could not load MCP servers. Press f to retry.' : 'Loading servers…'}
          </TextLine>
        </Show>
        <Show when={snapshot()?.supported === false}>
          <TextLine>Management unsupported by this backend.</TextLine>
        </Show>
        <Show when={!problemsView() && (snapshot()?.problems.length ?? 0) > 0}>
          <TextLine color={theme.color('warning')}>
            {`${snapshot()!.problems.length} configuration ${snapshot()!.problems.length === 1 ? 'issue' : 'issues'} — open Configuration diagnostics for details.`}
          </TextLine>
        </Show>
        <Show
          when={
            snapshot() &&
            !selected() &&
            !adding() &&
            !problemsView() &&
            !form() &&
            !confirmation() &&
            view() === 'Configured'
          }
        >
          <Overview servers={snapshot()?.servers ?? []} width={size.width} staged={justAdded()} />
          <Show when={focusedServer()}>{server => <ProblemLines server={server()} />}</Show>
          <Show when={query()}>
            <TextLine color={theme.color('foregroundMuted')}>
              {`${filteredServers().length} of ${snapshot()?.servers.length ?? 0} servers`}
            </TextLine>
          </Show>
        </Show>
        <Show when={selected() && !form() && !confirmation() ? selected() : undefined}>
          {sel => (
            <>
              <ServerDetails
                server={sel()}
                advanced={advanced()}
                configPath={snapshot()?.configPath ?? ''}
                staged={justAdded().includes(sel().name) && !sel().enabled}
                compact={size.width < 64}
              />
              <Show when={toolsView() && sel().tools.length === 0}>
                <TextLine>No tools discovered. Go back and connect the server first.</TextLine>
              </Show>
              <TextLine> </TextLine>
            </>
          )}
        </Show>
        <Show when={catalog() && !form() && !confirmation() ? catalog() : undefined}>
          {cat => (
            <>
              <TextLine>{cat().description}</TextLine>
              <TextLine>
                {`Source: ${cat().sourceUrl ?? cat().id} · Registry-listed: ${cat().registryListed} · Cosmew-tested: ${cat().tested}`}
              </TextLine>
              <TextLine>Registry publication is not a security or compatibility certificate.</TextLine>
            </>
          )}
        </Show>

        <Show when={canFilter() && (filtering() || query())}>
          <SearchBox
            value={query()}
            placeholder={
              toolsView() ? 'Filter tools by name or description…' : 'Filter servers by name, URL or source…'
            }
            width={size.width - 4}
            focused={filtering()}
          />
        </Show>
        <Show when={toolsView() && query()}>
          <TextLine color={theme.color('foregroundMuted')}>
            {`${filteredTools().length} of ${selected()?.tools.length ?? 0} tools`}
          </TextLine>
        </Show>
        <Show
          when={canFilter() && query() && (toolsView() ? filteredTools().length === 0 : filteredServers().length === 0)}
        >
          <TextLine color={theme.color('warning')}>No matches. Press Esc to clear the filter.</TextLine>
        </Show>
        <Show
          when={form()}
          fallback={
            <OptionList
              width={size.width - 4}
              items={choices()
                .slice(first(), first() + room())
                .map(choice => ({...choice, numbered: !!confirmation()}))}
              cursor={cursor() - first()}
              onCursorChange={n => setCursor(first() + n)}
              isActive={!task.busy()}
            />
          }
        >
          {currentForm => (
            <>
              <For each={currentForm().labels}>
                {(label, index) => (
                  <TextLine>
                    {`${index() === currentForm().at ? '❯' : ' '} ${label}: ${currentForm().secret ? '•'.repeat(Math.min(currentForm().values[index()]!.length, 48)) : currentForm().values[index()]}${index() === currentForm().at ? '▏' : ''}`}
                  </TextLine>
                )}
              </For>
              <Show when={currentForm().hints?.[currentForm().at]}>{hint => <TextLine>{hint()}</TextLine>}</Show>
            </>
          )}
        </Show>
        <Show when={!form() && choices().length > first() + room()}>
          <TextLine>{`  ↓ ${choices().length - first() - room()} more`}</TextLine>
        </Show>
        <Show when={message()}>{msg => <TextLine color={theme.color(noticeTone())}>{msg()}</TextLine>}</Show>
        <Show when={progress()}>{prog => <TextLine color={theme.color('info')}>{prog()}</TextLine>}</Show>
        <Show
          when={
            !compactFooter &&
            !form() &&
            !confirmation() &&
            !task.busy() &&
            !selected() &&
            view() === 'Configured' &&
            snapshot()?.servers.length
          }
        >
          <TextLine color={theme.color('foregroundMuted')}>
            {'a add · d registry · r recommended · f refresh · / filter'}
          </TextLine>
        </Show>
        <TextLine color={theme.color('foregroundMuted')}>
          {filtering()
            ? 'Type to filter · Enter finish · Esc clear'
            : form()
              ? `Enter ${form()!.at + 1 === form()!.labels.length ? 'review' : 'next'} · Tab switch fields · Esc back`
              : compactFooter && !selected() && view() === 'Configured' && snapshot()?.servers.length
                ? `Enter ${enterAction()} · a add · Esc close`
                : `↑/↓ move · Enter ${enterAction()} · Esc ${task.busy() ? 'cancel' : atRoot && !adding() && !catalog() && !problemsView() ? 'close' : 'back'}`}
        </TextLine>
      </>
    );
  };

  const main = () => {
    return (
      <Show
        when={!confirmation()}
        fallback={
          <DialogFrame
            width={size.width}
            header={{title: title()}}
            subject={
              <TextLine bold color={theme.color('warning')}>
                {confirmationRows()[0] ?? ''}
              </TextLine>
            }
            body={
              <DialogBody>
                <TextLine>{confirmationRows().slice(1).join('\n')}</TextLine>
              </DialogBody>
            }
            options={<OptionList items={choices()} cursor={cursor()} onCursorChange={setCursor} />}
            footer={<KeyHint keys="Enter" label="select · Esc back" essential />}
          />
        }
      >
        <Show
          when={!props.embedded}
          fallback={
            <Box flexDirection="column" width="100%" minWidth={0}>
              {inner()}
            </Box>
          }
        >
          <Panel width={size.width} title={title()} accent={theme.color('accent')}>
            {inner()}
          </Panel>
        </Show>
      </Show>
    );
  };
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
