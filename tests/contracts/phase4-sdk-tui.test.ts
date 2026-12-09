import {describe, expect, test} from 'bun:test';
import {PassThrough, Writable} from 'node:stream';
import {
  CosmewError,
  effectiveAutoCompactThreshold,
  type BackgroundTask,
  type HookManagementAction,
  type HooksManagerSnapshot,
  type ModelEvent,
  type ModelInfo,
  type PluginCatalogItem,
  type PluginSnapshot,
  type ScheduledJobView,
} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  FutrynClient,
  RemoteCosmewClient,
  SLASH_COMMANDS,
  isSlashCommandInput,
  parseSlashCommand,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteClientTransport,
  type RemoteHostTransport,
} from '@cosmew/sdk';
import {callClient} from '../../apps/tui/src/client-call';
import {routeCommand, type CommandHost} from '../../apps/tui/src/core/features/commands';
import {dialogFixture, model, selection} from '../../apps/tui/src/core/features/picker/test-fixture';
import {contextBlock, reportRows} from '../../apps/tui/src/core/features/usage/logic';
import {LEAVE_ALTERNATE_SCREEN, RESET_TERMINAL, restoreTerminal} from '../../apps/tui/src/input/terminal-exit';
import {AgentConversation} from '../../apps/tui/src/solid/features/background-tasks/conversation';
import {ExtensionsDialog} from '../../apps/tui/src/solid/features/extensions';
import {HooksManagerDialog} from '../../apps/tui/src/solid/features/hooks-manager';
import {McpManagerDialog} from '../../apps/tui/src/solid/features/mcp-manager';
import {PluginsDialog} from '../../apps/tui/src/solid/features/panels/plugins-dialog';
import {contextLeft} from '../../apps/tui/src/solid/features/status/logic';
import {installRemotePrompts} from '../../apps/tui/src/solid/hooks/remote-prompts';
import {watchOutputResize} from '../../apps/tui/src/solid/runtime';
import {SolidShell} from '../../apps/tui/src/solid/shell';
import {openCommandChoiceDialog} from '../../apps/tui/src/solid/shell/command-choice-dialog';
import {createComponent, createSignal, renderSolid} from '../../apps/tui/src/solid/testing/render-solid';
import {LiveDialog} from '../../apps/tui/src/solid/ui/dialog-layout';
import {OpenDialogConfirm} from '../../apps/tui/src/solid/ui/open-dialog-confirm';
import {OpenDialogPrompt} from '../../apps/tui/src/solid/ui/open-dialog-prompt';
import {OpenDialogSelect} from '../../apps/tui/src/solid/ui/open-dialog-select';

const sessionPort = () => ({
  startSession: () => ({id: 'phase4-session', selection, messages: []}),
});

function createIpcPair(
  host: CosmewIpcHost,
  options: {throwOnSend?: () => boolean} = {},
): {
  connect: () => Promise<RemoteCosmewClient>;
  dropFromClient: () => void;
  sentToHost: RemoteClientMessage[];
} {
  const toHost = new Set<(message: RemoteClientMessage) => void>();
  const toClient = new Set<(message: RemoteBackendMessage) => void>();
  const hostDisconnect = new Set<() => void>();
  const clientExit = new Set<(event: {exitCode: number | null; signalCode: string | null; reason: string}) => void>();
  const sentToHost: RemoteClientMessage[] = [];
  let closed = false;

  const hostTransport: RemoteHostTransport = {
    send(message) {
      if (closed) throw new Error('transport closed');
      for (const listener of [...toClient]) listener(message);
    },
    onMessage(listener) {
      toHost.add(listener);
      return () => toHost.delete(listener);
    },
    onDisconnect(listener) {
      hostDisconnect.add(listener);
      return () => hostDisconnect.delete(listener);
    },
    close() {
      closed = true;
      toClient.clear();
    },
  };

  const clientTransport: RemoteClientTransport = {
    send(message) {
      if (options.throwOnSend?.() || closed) throw new Error('socket closed');
      sentToHost.push(message);
      for (const listener of [...toHost]) listener(message);
    },
    onMessage(listener) {
      toClient.add(listener);
      return () => toClient.delete(listener);
    },
    onExit(listener) {
      clientExit.add(listener);
      return () => clientExit.delete(listener);
    },
    close() {
      closed = true;
      for (const listener of [...hostDisconnect]) listener();
      toHost.clear();
      toClient.clear();
    },
  };

  host.attachTransport(hostTransport);

  return {
    connect: () => RemoteCosmewClient.connect(clientTransport),
    dropFromClient: () => {
      closed = true;
      for (const listener of [...hostDisconnect]) listener();
      for (const listener of [...clientExit]) listener({exitCode: null, signalCode: null, reason: 'disconnected'});
    },
    sentToHost,
  };
}

describe('Phase 4D — SDK Remote IPC, Commands & Auto-Compaction', () => {
  test('RemoteCosmewClient.shutdown() closes activeStreams, detaches AbortSignal listeners, and clears metadataRefreshes', async () => {
    let streamStarted!: () => void;
    const started = new Promise<void>(resolve => {
      streamStarted = resolve;
    });
    const fixture = dialogFixture({
      ...sessionPort(),
      sendTurn: async function* (_sid, _text, signal): AsyncIterable<ModelEvent> {
        yield {type: 'started', requestId: 'req-dispose'};
        streamStarted();
        await new Promise<void>(resolve => {
          if (signal?.aborted) resolve();
          else signal?.addEventListener('abort', () => resolve(), {once: true});
        });
      },
    });
    fixture.client.createSession();
    const host = new CosmewIpcHost(fixture.client, undefined, {detachOnDisconnect: true});
    const pair = createIpcPair(host);
    const remote = await pair.connect();

    const abortController = new AbortController();
    let activeAbortListeners = 0;
    const origAdd = abortController.signal.addEventListener.bind(abortController.signal);
    const origRemove = abortController.signal.removeEventListener.bind(abortController.signal);
    abortController.signal.addEventListener = ((...args: Parameters<AbortSignal['addEventListener']>) => {
      activeAbortListeners++;
      return origAdd(...args);
    }) as AbortSignal['addEventListener'];
    abortController.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
      activeAbortListeners = Math.max(0, activeAbortListeners - 1);
      return origRemove(...args);
    }) as AbortSignal['removeEventListener'];

    const stream = remote.sendMessage('Long running stream', {signal: abortController.signal});
    const first = await stream.next();
    expect(first.value?.type).toBe('started');
    await started;
    expect(activeAbortListeners).toBeGreaterThan(0);

    const nextPending = stream.next();
    await remote.shutdown(200);

    // Stream must terminate cleanly with TRANSPORT / CANCELLED error (never hang) and clean up AbortSignal listener.
    let streamErr: unknown;
    try {
      await nextPending;
    } catch (error) {
      streamErr = error;
    }
    expect(streamErr).toBeInstanceOf(CosmewError);
    expect(['TRANSPORT', 'CANCELLED']).toContain((streamErr as CosmewError).code);
    expect(activeAbortListeners).toBe(0);
    await host.dispose();
  });

  test('Ctrl+B split-process backgroundCurrentTaskAsync & callClient return real backend result', async () => {
    const movedTask: BackgroundTask = {
      id: 'shell-42',
      kind: 'shell',
      description: 'bun test',
      status: 'running',
      startedAt: new Date(0).toISOString(),
      outputTail: '',
      tty: true,
    };
    let calls = 0;
    const fixture = dialogFixture({
      ...sessionPort(),
      backgroundCurrentTask: () => {
        calls++;
        return calls === 1 ? movedTask : undefined;
      },
    });
    fixture.client.createSession();
    const host = new CosmewIpcHost(fixture.client, undefined, {detachOnDisconnect: true});
    const pair = createIpcPair(host);
    const remote = await pair.connect();
    try {
      const first = await remote.backgroundCurrentTaskAsync();
      expect(first).toEqual(movedTask);
      const second = await callClient(remote, 'backgroundCurrentTask');
      expect(second).toBeUndefined();
      expect(calls).toBe(2);
    } finally {
      await remote.shutdown(200);
      await host.dispose();
    }
  });

  test('autoCompactThresholdTokens stays synchronized across SDK context(), TUI usage/logic, and status/logic', () => {
    const prevPct = process.env.COSMEW_AUTO_COMPACT_PCT;
    const prevLimit = process.env.COSMEW_AUTO_COMPACT_TOKEN_LIMIT;
    try {
      process.env.COSMEW_AUTO_COMPACT_PCT = '50';
      delete process.env.COSMEW_AUTO_COMPACT_TOKEN_LIMIT;

      const fixture = dialogFixture({
        ...sessionPort(),
        getWorkspaceDiff: () => ({
          workspace: '/fixture',
          gitAvailable: true,
          state: 'ready',
          branch: 'main',
          files: [],
          totalAdditions: 0,
          totalDeletions: 0,
          truncated: false,
        }),
        previewContext: () => ({
          estimateTokens: 10_000,
          limitTokens: 100_000,
          outputReserve: 20_000,
          messages: 4,
        }),
      });
      fixture.client.createSession();
      const ctx = fixture.client.context();
      // Usable window = 100_000 - 20_000 = 80_000; 50% of usable = 40_000.
      expect(ctx.autoCompactThresholdTokens).toBe(effectiveAutoCompactThreshold(80_000));
      expect(ctx.autoCompactThresholdTokens).toBe(40_000);

      const rows = reportRows(fixture.client, 'context', '', true);
      expect(rows.join('\n')).toContain('40,000 tokens (50% of usable window)');

      const block = contextBlock(fixture.client);
      const bufferCat = block.categories.find(c => c.kind === 'buffer');
      // Limit 100k - threshold 40k = 60k buffer (includes reserve + autocompact margin).
      expect(bufferCat?.tokens).toBe(60_000);

      // status/logic contextLeft uses autoCompactThresholdTokens (40_000) instead of hardcoded 80%.
      const remaining = contextLeft({
        ...ctx,
        measuredCurrentHistory: true,
        lastMeasured: {
          usedTokens: 36_000,
          limitTokens: 100_000,
          source: 'provider',
          measuredAt: new Date().toISOString(),
        },
      });
      // (40_000 - 36_000) / 40_000 = 10% (< 20%, so warning triggers with 10%).
      expect(remaining).toBe(10);
    } finally {
      if (prevPct === undefined) delete process.env.COSMEW_AUTO_COMPACT_PCT;
      else process.env.COSMEW_AUTO_COMPACT_PCT = prevPct;
      if (prevLimit === undefined) delete process.env.COSMEW_AUTO_COMPACT_TOKEN_LIMIT;
      else process.env.COSMEW_AUTO_COMPACT_TOKEN_LIMIT = prevLimit;
    }
  });

  test('setScheduledTurnExecutor forwards real AbortSignal through invokeReverse and cancels on backend abort', async () => {
    const fixture = dialogFixture({...sessionPort()});
    fixture.client.createSession();
    const host = new CosmewIpcHost(fixture.client);
    const pair = createIpcPair(host);
    const remote = await pair.connect();

    let executorStarted!: () => void;
    const started = new Promise<void>(resolve => {
      executorStarted = resolve;
    });
    let receivedAborted = false;

    try {
      remote.setScheduledTurnExecutor(async (_job, _iteration, signal) => {
        executorStarted();
        await new Promise<void>((_resolve, reject) => {
          if (signal.aborted) {
            receivedAborted = true;
            reject(new CosmewError('CANCELLED'));
            return;
          }
          signal.addEventListener(
            'abort',
            () => {
              receivedAborted = true;
              reject(new CosmewError('CANCELLED'));
            },
            {once: true},
          );
        });
        return {text: 'done'};
      });
      await Bun.sleep(10);

      const job: ScheduledJobView = {
        id: 'job-1',
        sessionId: fixture.client.activeSession()!.id,
        kind: 'loop',
        prompt: 'check build',
        status: 'active',
        intervalMs: 60_000,
        maxIterations: 10,
        completedIterations: 0,
        consecutiveErrors: 0,
        createdAt: new Date().toISOString(),
        nextRunAt: new Date().toISOString(),
      };
      const backendAbort = new AbortController();
      const running = fixture.client.executeScheduledTurn(job, 1, backendAbort.signal);
      await started;
      backendAbort.abort();
      await expect(running).rejects.toMatchObject({code: 'CANCELLED'});
      await Bun.sleep(10);
      expect(receivedAborted).toBe(true);
    } finally {
      await remote.shutdown(200);
      await host.dispose();
    }
  });

  test('setUiHandlers / setScheduledTurnExecutor / setGoalTurnExecutor never throw sync during teardown and clean up on UNSUPPORTED', async () => {
    const fixture = dialogFixture();
    const host = new CosmewIpcHost(fixture.client, undefined, {detachOnDisconnect: true});
    let failSend = false;
    const pair = createIpcPair(host, {throwOnSend: () => failSend});
    const remote = await pair.connect();
    try {
      // With detachOnDisconnect: true, host replies UNSUPPORTED and client cleans up callback entries.
      remote.setScheduledTurnExecutor(async () => ({text: 'ok'}));
      remote.setGoalTurnExecutor(async () => ({text: 'ok'}));
      await Bun.sleep(15);
      const callbacks = (remote as unknown as {callbacks: Map<string, unknown>}).callbacks;
      expect(callbacks.size).toBe(0);

      // During teardown with a broken socket, none of the reverse-RPC registration methods throw synchronously.
      failSend = true;
      expect(() => remote.setUiHandlers({})).not.toThrow();
      expect(() => remote.setScheduledTurnExecutor(undefined)).not.toThrow();
      expect(() => remote.setGoalTurnExecutor(undefined)).not.toThrow();
    } finally {
      failSend = false;
      await host.dispose();
    }
  });

  test('refreshModelMetadata deletes cache key on RPC failure (allowing retry) and caches completion on success', async () => {
    let attempts = 0;
    const unadvertised: ModelInfo = {
      ...model,
      id: 'meta-retry-model',
      reasoningEfforts: undefined,
      capabilities: {...model.capabilities, reasoning: 'unknown'},
    };
    const fixture = dialogFixture({
      cachedModels: () => [unadvertised],
      resolveSelection: () => ({...selection, modelId: unadvertised.id}),
    });
    fixture.client.refreshModelMetadata = (async () => {
      attempts++;
      if (attempts === 1) throw new CosmewError('TRANSPORT');
    }) as FutrynClient['refreshModelMetadata'];
    const host = new CosmewIpcHost(fixture.client, undefined, {detachOnDisconnect: true});
    const pair = createIpcPair(host);
    const remote = await pair.connect();
    try {
      await expect(remote.refreshModelMetadata()).rejects.toMatchObject({code: 'TRANSPORT'});
      expect(attempts).toBe(1);

      // Second attempt must retry because first attempt failed.
      await remote.refreshModelMetadata();
      expect(attempts).toBe(2);

      // Third attempt is deduplicated as completed.
      expect(remote.refreshModelMetadata()).toBeUndefined();
      expect(attempts).toBe(2);
    } finally {
      await remote.shutdown(200);
      await host.dispose();
    }
  });

  test('CosmewIpcHost detachOnDisconnect aborts activeCalls of disconnected client without affecting peers or background turns', async () => {
    let turnAborted = false;
    let connACallAborted = false;
    let connBCallAborted = false;
    let callAStarted!: () => void;
    let callBStarted!: () => void;
    let releaseCallB!: () => void;
    const aStarted = new Promise<void>(resolve => {
      callAStarted = resolve;
    });
    const bStarted = new Promise<void>(resolve => {
      callBStarted = resolve;
    });
    const bDone = new Promise<void>(resolve => {
      releaseCallB = resolve;
    });
    let diagSeq = 0;

    const fixture = dialogFixture({
      ...sessionPort(),
      sendTurn: async function* (_sid, _text, signal): AsyncIterable<ModelEvent> {
        yield {type: 'started', requestId: 'bg-turn'};
        await new Promise<void>(resolve => {
          signal?.addEventListener('abort', () => {
            turnAborted = true;
            resolve();
          });
          setTimeout(resolve, 60);
        });
        yield {type: 'textDelta', text: 'still alive'};
      },
    });
    const origDiagnose = fixture.client.diagnose.bind(fixture.client);
    fixture.client.diagnose = (async (signal?: AbortSignal) => {
      const idx = ++diagSeq;
      if (idx === 1) {
        callAStarted();
        await new Promise<void>(resolve =>
          signal?.addEventListener('abort', () => {
            connACallAborted = true;
            resolve();
          }),
        );
        return 'aborted-a';
      }
      if (idx === 2) {
        callBStarted();
        signal?.addEventListener('abort', () => {
          connBCallAborted = true;
        });
        await bDone;
        return 'ok-b';
      }
      return origDiagnose(signal);
    }) as FutrynClient['diagnose'];

    const host = new CosmewIpcHost(fixture.client, undefined, {detachOnDisconnect: true});
    const pairA = createIpcPair(host);
    const pairB = createIpcPair(host);
    const clientA = await pairA.connect();
    const clientB = await pairB.connect();

    try {
      const turn = clientA.sendMessage('keep running');
      expect((await turn.next()).value?.type).toBe('started');

      const acA = new AbortController();
      const acB = new AbortController();
      const pendingA = clientA.diagnose(acA.signal).catch(() => 'rejected');
      const pendingB = clientB.diagnose(acB.signal);
      await Promise.all([aStarted, bStarted]);

      // Disconnect client A: only client A's RPC aborts; client B's RPC and background turn survive.
      clientA.detach();
      await pendingA;
      await Bun.sleep(15);
      expect(connACallAborted).toBe(true);
      expect(connBCallAborted).toBe(false);
      expect(turnAborted).toBe(false);

      releaseCallB();
      expect(await pendingB).toBe('ok-b');
    } finally {
      await clientB.shutdown(200);
      await host.dispose();
    }
  });

  test('commands.ts registers /extensions, accepts tab/newline separators, and rejects extra args on /context', () => {
    const ext = SLASH_COMMANDS.find(cmd => cmd.command === '/extensions');
    expect(ext).toBeDefined();
    expect(ext?.overlay).toBe('extensions');
    expect(ext?.arguments).toBe('optional');
    expect(ext?.description).toMatch(/MCP/i);
    expect(ext?.description).toMatch(/plugins/i);
    expect(ext?.description).toMatch(/hooks/i);
    expect(ext?.description).toMatch(/skills/i);
    expect(ext?.description).toMatch(/agents/i);

    // Whitespace parity between isSlashCommandInput and parseSlashCommand (space, tab, newline).
    for (const raw of ['/model\tgpt-5', '/btw\nhello world', '/extensions\thooks', '/hooks\ntemplates']) {
      expect(isSlashCommandInput(raw)).toBe(true);
      const parsed = parseSlashCommand(raw);
      expect(parsed.error).toBeUndefined();
      expect(parsed.definition).toBeDefined();
      expect(parsed.args.length).toBeGreaterThan(0);
    }

    // /context no longer advertises unused optional arguments.
    const ctxDef = SLASH_COMMANDS.find(cmd => cmd.command === '/context');
    expect(ctxDef?.arguments).toBeUndefined();
    expect(parseSlashCommand('/context').error).toBeUndefined();
    expect(parseSlashCommand('/context extra').error).toBe('Usage: /context');
  });
});

describe('Phase 4D — Slash Commands, Runtime, Remote Prompts & TUI Fixes', () => {
  test('/hooks <subcommand>, /extensions <tab>, /config displayMode, /add-dir --save, /plugin install, and /update lock', async () => {
    const installedActions: unknown[] = [];
    const addedDirs: {dir: string; persist?: boolean}[] = [];
    const fixture = dialogFixture({
      managePlugin: async action => {
        installedActions.push(action);
        return {
          ok: true,
          message: `Installed ${'sourcePath' in action ? action.sourcePath : ''}`,
          snapshot: {supported: true, directory: '/tmp/p', plugins: [], untrustedCount: 0, diagnostics: []},
        };
      },
    });
    fixture.client.addAdditionalDirectory = ((dir: string, opts?: {persist?: boolean}) => {
      addedDirs.push({dir, persist: opts?.persist});
      return dir;
    }) as FutrynClient['addAdditionalDirectory'];

    const opened: string[] = [];
    const notices: string[] = [];
    let currentDisplayMode: 'fullscreen' | 'inline' = 'fullscreen';
    let releaseUpdate!: () => void;
    let updateCalls = 0;

    const host: CommandHost = {
      client: fixture.client,
      busy: () => false,
      open: (route, args) => opened.push(args ? `${route}:${args}` : route),
      notice: text => notices.push(text),
      reset: () => {},
      submit: () => false,
      exit: () => {},
      displayMode: () => currentDisplayMode,
      setDisplayMode: async mode => {
        currentDisplayMode = mode;
      },
      runUpdate: async () => {
        updateCalls++;
        await new Promise<void>(resolve => {
          releaseUpdate = resolve;
        });
        return {
          status: 'updated',
          currentVersion: '0.4.0',
          targetVersion: '0.5.0',
          installMethod: 'bun',
          message: 'Updated Cosmew.',
        };
      },
    };

    // /hooks subcommands forward args to open()
    for (const sub of ['templates', 'browse', 'search', 'add', 'import', 'events']) {
      await routeCommand(host, `/hooks ${sub}`);
    }
    expect(opened.slice(0, 6)).toEqual([
      'hooks:templates',
      'hooks:browse',
      'hooks:search',
      'hooks:add',
      'hooks:import',
      'hooks:events',
    ]);

    // /extensions opens hub with optional tab
    await routeCommand(host, '/extensions');
    await routeCommand(host, '/extensions plugins');
    await routeCommand(host, '/extensions bogus');
    expect(opened.slice(6)).toEqual(['extensions', 'extensions:plugins']);
    expect(notices.at(-1)).toContain('Usage: /extensions');

    // /config displayMode=inline|fullscreen
    await routeCommand(host, '/config displayMode=inline');
    expect(currentDisplayMode as string).toBe('inline');
    await routeCommand(host, '/config displayMode=fullscreen');
    expect(currentDisplayMode as string).toBe('fullscreen');
    await routeCommand(host, '/config displayMode=invalid');
    expect(notices.at(-1)).toContain('Invalid value for /config displayMode');

    // /add-dir --save without path reports usage and never passes "--save" as directory
    await routeCommand(host, '/add-dir --save');
    expect(addedDirs).toEqual([]);
    expect(notices.at(-1)).toBe('Usage: /add-dir [--save] <path>');

    // /plugin install supports quoted paths with spaces and rejects missing --scope / --marketplace values
    await routeCommand(host, '/plugin install "/Users/dev/My Plugins/demo" --ref main');
    await routeCommand(host, "/plugin install '/Users/dev/More Plugins/demo2' --subpath pkg");
    expect(installedActions).toEqual([
      {type: 'install', sourcePath: '/Users/dev/My Plugins/demo', ref: 'main'},
      {type: 'install', sourcePath: '/Users/dev/More Plugins/demo2', subpath: 'pkg'},
    ]);
    await routeCommand(host, '/plugin install demo --scope');
    expect(notices.at(-1)).toContain('Missing value for --scope');
    await routeCommand(host, '/plugin install demo --marketplace');
    expect(notices.at(-1)).toContain('Missing value for --marketplace');
    expect(installedActions).toHaveLength(2);

    // /update in-flight lock prevents concurrent self-updates
    const firstUpdate = routeCommand(host, '/update');
    await Bun.sleep(5);
    await routeCommand(host, '/update');
    expect(updateCalls).toBe(1);
    expect(notices.at(-1)).toContain('already in progress');
    releaseUpdate();
    await firstUpdate;
    expect(notices.at(-1)).toBe('Updated Cosmew.');
  });

  test('terminal-exit includes kitty pop, optional alternate-screen fallback, and watchOutputResize uses stdout resize event', async () => {
    expect(RESET_TERMINAL).toContain('\x1b[<u');
    expect(LEAVE_ALTERNATE_SCREEN).toBe('\x1b[?1049l');

    let written = '';
    const stdin = Object.assign(new PassThrough(), {isTTY: true});
    const stdout = Object.assign(
      new Writable({
        write(chunk, _enc, cb) {
          written += String(chunk);
          cb();
        },
      }),
      {isTTY: true},
    );
    await restoreTerminal(stdin, stdout);
    expect(written).toContain('\x1b[<u');
    expect(written).not.toContain('\x1b[?1049l');

    written = '';
    await restoreTerminal(stdin, stdout, {leaveAlternateScreen: true});
    expect(written).toContain('\x1b[?1049l');
    expect(written).toContain('\x1b[<u');

    // watchOutputResize registers and cleans up without leaking listeners on process.stdout / process.
    const resized: [number, number][] = [];
    const beforeResize = process.stdout.listenerCount('resize');
    const beforeWinch = process.listenerCount('SIGWINCH');
    const stop = watchOutputResize({requestResize: (cols, rows) => resized.push([cols, rows])}, process.stdout);
    if (process.stdout.isTTY) {
      expect(process.stdout.listenerCount('resize')).toBe(beforeResize + 1);
      process.stdout.emit('resize');
      expect(resized.length).toBe(1);
    } else if (process.platform !== 'win32') {
      expect(process.listenerCount('SIGWINCH')).toBe(beforeWinch + 1);
    }
    stop();
    expect(process.stdout.listenerCount('resize')).toBe(beforeResize);
    expect(process.listenerCount('SIGWINCH')).toBe(beforeWinch);
  });

  test('installRemotePrompts prevents concurrent prune RPC re-entrancy and disposes cleanly if transport throws', async () => {
    const fixture = dialogFixture();
    const host = new CosmewIpcHost(fixture.client);
    let failSend = false;
    const pair = createIpcPair(host, {throwOnSend: () => failSend});
    const remote = await pair.connect();
    let inFlight = 0;
    let maxInFlight = 0;
    const origCall = remote.call.bind(remote) as (method: string, ...args: unknown[]) => Promise<unknown>;
    remote.call = (async (method: string, ...args: unknown[]) => {
      if (method === 'listPendingPermissions') {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Bun.sleep(320);
        inFlight--;
        return [];
      }
      return origCall(method, ...args);
    }) as typeof remote.call;

    const dispose = installRemotePrompts(remote);
    try {
      // Trigger a reverse permission prompt so watch() starts the 250ms prune interval.
      const pending = fixture.client.requestPermission({
        capability: 'fs.write',
        action: 'write',
        target: 'a.txt',
        reason: 'test',
      });
      await Bun.sleep(600);
      expect(maxInFlight).toBeLessThanOrEqual(1);
      failSend = true;
      expect(() => dispose()).not.toThrow();
      pair.dropFromClient();
      await host.dispose();
      await pending.catch(() => {});
    } finally {
      failSend = false;
      await host.dispose();
    }
  });

  test('SolidShell opens /extensions with tab arg, ExtensionsDialog guards in-flight flush and flushes on closeHub', async () => {
    const {client} = dialogFixture({
      mcpManagerSnapshot: async () => ({supported: true, servers: [], problems: [], configPath: '/fixture/mcp.json'}),
      plugins: () => ({
        supported: true,
        directory: '/fixture/plugins',
        plugins: [],
        untrustedCount: 0,
        diagnostics: [],
      }),
      skills: () => ({
        skills: [
          {
            path: '/fixture/.cosmew/skills/demo/SKILL.md',
            directory: '/fixture/.cosmew/skills/demo',
            shortPath: 'skills/demo',
            name: 'demo',
            description: 'Demo skill',
            source: 'project',
            disableModelInvocation: false,
          },
        ],
        warnings: [],
        errors: [],
      }),
    });

    const shellView = await renderSolid(() => createComponent(SolidShell, {}), {client, width: 100, rows: 30});
    try {
      await shellView.press('/extensions skills\r');
      await shellView.flush();
      expect(shellView.frame()).toContain('MCP  Plugins  Hooks  [Skills]  Agents');
      expect(shellView.frame()).toContain('demo');
      await shellView.press('\x1b');
      await shellView.flush();
      expect(shellView.frame()).toContain('Closed extensions');
    } finally {
      await shellView.unmount();
    }

    // In-flight guard on tab switch + flush on closeHub (Esc button click on ExtensionsDialog header).
    let flushCount = 0;
    let releaseFlush!: () => void;
    let closedCount = 0;
    const hubView = await renderSolid(
      () =>
        createComponent(ExtensionsDialog, {
          width: 100,
          initialTab: 'Skills',
          onFlushSkills: async () => {
            flushCount++;
            await new Promise<void>(resolve => {
              releaseFlush = resolve;
            });
            return true;
          },
          onClose: () => {
            closedCount++;
          },
        }),
      {client, width: 100, rows: 30},
    );
    try {
      // Press Tab twice rapidly while onFlushSkills() is still awaiting -> must only invoke flush once.
      await hubView.press('\t');
      await hubView.press('\t');
      expect(flushCount).toBe(1);
      releaseFlush();
      await Bun.sleep(10);
      await hubView.flush();
      expect(hubView.frame()).toContain('[Agents]');

      // Switch back to Skills, click header `esc` -> closeHub must await onFlushSkills() before calling onClose().
      await hubView.press('\x1b4');
      await hubView.flush();
      expect(hubView.frame()).toContain('[Skills]');
      const lines = hubView.frame().split('\n');
      const headerRow = lines.findIndex(line => line.includes('[Skills]') && line.includes('esc'));
      expect(headerRow).toBeGreaterThanOrEqual(0);
      const escCol = Bun.stringWidth(lines[headerRow]!.slice(0, lines[headerRow]!.lastIndexOf('esc')));
      await hubView.mockMouse.click(escCol + 1, headerRow);
      await hubView.flush();
      expect(flushCount).toBe(2);
      expect(closedCount).toBe(0);
      releaseFlush();
      await Bun.sleep(10);
      await hubView.flush();
      expect(closedCount).toBe(1);
    } finally {
      await hubView.unmount();
    }
  });

  test('AgentConversation unregisters onReactiveEvent listener on unmount (no memory leak)', async () => {
    const fixture = dialogFixture({...sessionPort()});
    fixture.client.createSession();
    let activeListeners = 0;
    const origOnReactive = fixture.client.onReactiveEvent.bind(fixture.client);
    fixture.client.onReactiveEvent = listener => {
      activeListeners++;
      const off = origOnReactive(listener);
      return () => {
        activeListeners--;
        off();
      };
    };

    const view = await renderSolid(
      () =>
        createComponent(AgentConversation, {
          task: {
            id: 'agent-leak-test',
            kind: 'agent',
            status: 'running',
            description: 'Leak test',
            outputTail: '',
            startedAt: new Date(0).toISOString(),
          },
          width: 80,
          onBack: () => {},
          onStop: () => {},
        }),
      {client: fixture.client, width: 80, rows: 24},
    );
    expect(activeListeners).toBeGreaterThan(0);
    await view.unmount();
    expect(activeListeners).toBe(0);
  });

  test('HooksManagerDialog shows error + Retry on real failure (not legacy fallback) and forwards AbortSignal to validate/test/parse', async () => {
    const signals: {type: string; signal?: AbortSignal}[] = [];
    let managerCalls = 0;
    const snap: HooksManagerSnapshot = {
      supported: true,
      enabled: true,
      userConfigPath: '/fixture/.cosmew/settings.json',
      localConfigPath: '/fixture/repo/.cosmew/settings.local.json',
      projectConfigPath: '/fixture/repo/.cosmew/settings.json',
      hooks: [
        {
          id: 'h1',
          scope: 'user',
          status: 'active',
          enabled: true,
          editable: true,
          event: 'PreToolUse',
          matcher: 'Bash',
          handlerType: 'command',
          command: 'echo hi',
          definition: {type: 'command', command: 'echo hi'},
          timeoutMs: 5000,
          flags: [],
        },
      ],
      installedCounts: {PreToolUse: 1},
      activeCount: 1,
      disabledCount: 0,
      untrustedRepoCount: 0,
      untrustedPluginCount: 0,
      diagnostics: [],
    };
    const fixture = dialogFixture({
      hooksManagerSnapshot: async () => {
        managerCalls++;
        if (managerCalls === 1) throw new CosmewError('STORAGE');
        return snap;
      },
      manageHooks: async (action: HookManagementAction, signal?: AbortSignal) => {
        signals.push({type: action.type, signal});
        if (action.type === 'test') {
          return {
            ok: true,
            snapshot: snap,
            testResult: {
              mode: 'dry-run',
              matched: true,
              matchReason: 'Matched Bash',
              valid: true,
              executed: false,
              issues: [],
              sampleInput: {
                event: 'PreToolUse',
                sessionId: 's1',
                workspace: '/fixture',
                toolName: 'Bash',
              },
            },
          };
        }
        return {ok: true, snapshot: snap, issues: []};
      },
    });
    const view = await renderSolid(
      () =>
        createComponent(LiveDialog, {
          rows: 24,
          fullScreen: true,
          get children() {
            return createComponent(HooksManagerDialog, {width: 100, fallback: 'LEGACY_FALLBACK'});
          },
        }),
      {client: fixture.client, width: 100, rows: 24},
    );
    try {
      await Bun.sleep(20);
      await view.flush();
      expect(view.frame()).not.toContain('LEGACY_FALLBACK');
      expect(view.frame()).toContain('Retry loading hooks');

      // Press Enter to retry loading snapshot -> succeeds.
      await view.press('\r');
      await Bun.sleep(20);
      await view.flush();
      expect(view.frame()).toContain('PreToolUse');

      // Press Ctrl+T to run dry-run test -> passes an AbortSignal.
      await view.press('\x14');
      await Bun.sleep(20);
      await view.flush();
      const testCall = signals.find(entry => entry.type === 'test');
      expect(testCall?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      await view.unmount();
    }
  });

  test('PluginsDialog retries recommended catalog after initial network error instead of sticking recommendedLoaded=true', async () => {
    let recommendedCalls = 0;
    const item: PluginCatalogItem = {
      id: 'demo-pack@official',
      name: 'demo-pack',
      description: 'Recovered catalog entry',
      category: 'development',
      provides: ['skills'],
      sourceKind: 'curated',
      marketplace: 'official',
      installSpec: 'demo-pack@official',
      sourceSummary: './plugins/demo-pack',
      tested: false,
    };
    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      plugins: [
        {
          id: 'installed-one',
          name: 'installed-one',
          version: '1.0.0',
          description: 'Installed plugin',
          path: '/fixture/plugins/installed-one',
          trustedHash: '1111',
          installedAt: '2026-12-01T00:00:00Z',
          enabled: true,
          trustState: 'trusted',
          contentHash: '1111',
          counts: {skills: 1, commands: 0, agents: 0, hooks: 0, mcpServers: 0},
          grants: [],
          diagnostics: [],
        },
      ],
      untrustedCount: 0,
      diagnostics: [],
      marketplaces: [],
    };
    const fixture = dialogFixture({
      plugins: () => snap,
      managePlugin: async action => {
        if (action.type === 'recommended') {
          recommendedCalls++;
          if (recommendedCalls === 1) throw new Error('network down');
          return {ok: true, message: 'ok', entries: [item], snapshot: snap};
        }
        return {ok: true, message: 'ok', importSources: [], snapshot: snap};
      },
    });
    const view = await renderSolid(
      () =>
        createComponent(LiveDialog, {
          rows: 24,
          fullScreen: true,
          get children() {
            return createComponent(PluginsDialog, {width: 100, initialTab: 'Installed'});
          },
        }),
      {client: fixture.client, width: 100, rows: 24},
    );
    try {
      await Bun.sleep(20);
      await view.flush();
      expect(recommendedCalls).toBe(1);

      // Switching to Browse retries recommended automatically because first fetch failed.
      await view.press('\t');
      await Bun.sleep(20);
      await view.flush();
      expect(recommendedCalls).toBe(2);
      expect(view.frame()).toContain('demo-pack');
    } finally {
      await view.unmount();
    }
  });

  test('OpenDialogConfirm, OpenDialogSelect, OpenDialogPrompt, McpManagerDialog, and openCommandChoiceDialog regressions', async () => {
    // 1. OpenDialogConfirm: busy traps Esc, and footer Enter follows focused button (Cancel for warning tone).
    let confirmed = 0;
    let cancelled = 0;
    const [busy, setBusy] = createSignal(true);
    const confirmView = await renderSolid(
      () =>
        createComponent(LiveDialog, {
          rows: 20,
          fullScreen: true,
          get children() {
            return createComponent(OpenDialogConfirm, {
              title: 'Delete Item',
              message: 'Confirm dangerous action.',
              confirmLabel: 'Delete',
              cancelLabel: 'Keep',
              confirmTone: 'warning',
              get busy() {
                return busy();
              },
              width: 80,
              onConfirm: () => confirmed++,
              onCancel: () => cancelled++,
            });
          },
        }),
      {width: 80, rows: 20},
    );
    try {
      await confirmView.press('\x1b');
      expect(cancelled).toBe(0);
      expect(confirmed).toBe(0);

      setBusy(false);
      await confirmView.flush();
      expect(confirmView.frame()).toContain('keep enter');
      const lines = confirmView.frame().split('\n');
      const footerRow = lines.findIndex(line => line.includes('keep enter'));
      expect(footerRow).toBeGreaterThanOrEqual(0);
      const col = Bun.stringWidth(lines[footerRow]!.slice(0, lines[footerRow]!.indexOf('keep enter')));
      await confirmView.mockMouse.click(col + 1, footerRow);
      await confirmView.flush();
      expect(cancelled).toBe(1);
      expect(confirmed).toBe(0);
    } finally {
      await confirmView.unmount();
    }

    // 2. OpenDialogSelect: Ctrl+Shift+R must NOT trigger ctrl+r keybind.
    let refreshed = 0;
    const selectView = await renderSolid(
      () =>
        createComponent(LiveDialog, {
          rows: 20,
          fullScreen: true,
          get children() {
            return createComponent(OpenDialogSelect, {
              title: 'List',
              width: 80,
              options: [{value: 'a', title: 'Alpha'}],
              keybinds: [{id: 'refresh', chord: 'ctrl+r', title: 'refresh', onTrigger: () => refreshed++}],
            });
          },
        }),
      {width: 80, rows: 20},
    );
    try {
      // Kitty CSI u for Ctrl+Shift+R (`R` = 82, modifier 1 + shift(1) + ctrl(4) = 6).
      await selectView.press('\x1b[82;6u');
      expect(refreshed).toBe(0);
      // Plain Ctrl+R still triggers.
      await selectView.press('\x12');
      expect(refreshed).toBe(1);
    } finally {
      await selectView.unmount();
    }

    // 3. OpenDialogPrompt: syncs initialValue updates while untouched and scrolls multiline viewport with cursor.
    const [initial, setInitial] = createSignal('');
    const promptView = await renderSolid(
      () =>
        createComponent(LiveDialog, {
          rows: 24,
          fullScreen: true,
          get children() {
            return createComponent(OpenDialogPrompt, {
              title: 'Multiline',
              multiline: true,
              get initialValue() {
                return initial();
              },
              width: 80,
              onConfirm: () => {},
              onCancel: () => {},
            });
          },
        }),
      {width: 80, rows: 24},
    );
    try {
      const fifteenLines = Array.from({length: 15}, (_, i) => `line-${i + 1}`).join('\n');
      setInitial(fifteenLines);
      await promptView.flush();
      const frame = promptView.frame();
      expect(frame).toContain('line-15▏');
      expect(frame).toContain('5 lines above');
      expect(frame).not.toContain('line-1\n');
    } finally {
      await promptView.unmount();
    }

    // 4. McpManagerDialog: Ctrl+V pastes plain search text into search box instead of hijacking to PasteSetup.
    const mcpFixture = dialogFixture({
      mcpManagerSnapshot: async () => ({
        supported: true,
        servers: [],
        problems: [],
        configPath: '/fixture/mcp.json',
      }),
    });
    const mcpView = await renderSolid(
      () =>
        createComponent(LiveDialog, {
          rows: 24,
          fullScreen: true,
          get children() {
            return createComponent(McpManagerDialog, {
              width: 100,
              readClipboard: async () => 'postgres',
            });
          },
        }),
      {client: mcpFixture.client, width: 100, rows: 24},
    );
    try {
      await Bun.sleep(20);
      await mcpView.flush();
      await mcpView.press('\x16');
      await Bun.sleep(20);
      await mcpView.flush();
      expect(mcpView.frame()).toContain('postgres▏');
      expect(mcpView.frame()).not.toContain('Paste MCP setup');
    } finally {
      await mcpView.unmount();
    }

    // 5. openCommandChoiceDialog closes overlay when AbortSignal aborts.
    let activeOverlayId: string | undefined;
    let closeCalls = 0;
    const fakeOverlay = {
      get active() {
        return activeOverlayId ? {id: activeOverlayId} : undefined;
      },
      open(id: string) {
        activeOverlayId = id;
      },
      close() {
        closeCalls++;
        activeOverlayId = undefined;
      },
    } as unknown as Parameters<typeof openCommandChoiceDialog>[0];

    const ac = new AbortController();
    const choicePromise = openCommandChoiceDialog(
      fakeOverlay,
      ac.signal,
      'Pick one',
      [{id: 'a', label: 'A'}],
      false,
      () => 80,
    );
    expect(activeOverlayId).toBe('command-choice');
    ac.abort();
    expect(await choicePromise).toBeUndefined();
    expect(closeCalls).toBe(1);
    expect(activeOverlayId).toBeUndefined();
  });
});
