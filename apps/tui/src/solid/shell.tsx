/** @jsxImportSource @opentui/solid */
import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  on,
  onMount,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useRenderer} from '@opentui/solid';
import {basename} from 'node:path';
import {formatResumeVerificationNotice, type ToolCall, type VerificationFreshness} from '@cosmew/contracts';
import {parseMemoryCitations, parseSlashCommand, type RemoteCosmewClient} from '@cosmew/sdk';
import {useStatus, useClientState, useClientEvents, type CosmewClient} from './contexts/client';
import {InputScope} from './contexts/input-scope';
import {routeCommand, type CommandHost, type CommandChoice} from '../core/features/commands';
import {useFeatureDialogs} from './features/picker/shell-dialogs';
import {CommandPaletteDialog} from './features/palette';
import {StartupGate, useStartupGate} from './features/startup-gate';
import {useSubmission} from './features/startup-gate/submission';
import {Plan, usePlan} from './features/plan';
import {usePermissions} from './features/permissions';
import {createKeybindings, useKeyRouter, useBindingLabel} from './contexts/keymap';
import {useOverlay} from './contexts/overlay';
import {useTerminalSize} from './contexts/terminal-size';
import {useTheme} from './contexts/theme';
import {Box, TextLine, safeText, LiveDialog, Spinner, spinnerTip} from './ui';
import {keymapStore} from '../core/hooks/keymap/store';
import {ensureKeybindingsFile, keybindingsPath, loadKeybindings} from '../core/hooks/keymap/user-config';
import {
  useTranscript,
  useDetailedTranscript,
  isThinking,
  taskNotificationSummary,
  transcriptPlainText,
} from './features/transcript';
import {TranscriptViewport} from './features/transcript/viewport';
import {Welcome, WelcomeHero} from './features/welcome';
import {heroLayout, selectRecentSessions} from '../core/features/welcome/hero-logic';
import {ComposerView, useComposer, editorName} from './features/composer';
import {createPasteState} from './features/paste';
import {NoticeLine, Notices, useNotices} from './features/notices';
import {DiffSidePanel, useDiff, diffPanelLayout, DIFF_PANEL_RESIZE_MESSAGE, changeReceipt} from './features/diff';
import {TaskNotifications} from '../core/features/background-tasks/notifications';
import {contextBlock} from './features/usage';
import {sessionDisplayCost} from './features/usage/logic';
import {cancelledResult, closedResult, commandResult, RESULT_PREFIX} from './features/panels';
import {PickerDialog} from './features/picker';
import {copyToClipboard, readClipboardImage} from '../clipboard';
import {readDroppedImages} from '../image-drop';
import {paintsCanvas} from '../theme/theme';
import {callClient, isRemoteClient} from '../client-call';
import {createExternalEditor} from './editor';
import {onSelectionCopied} from './selection-copy';
import {installRemotePrompts} from './hooks/remote-prompts';
import {verificationChipLabel} from '../core/features/status/verification';
import {verificationDriftNotice} from '../core/features/verification/logic';
import type {TuiUpdateCheck, TuiUpdateResult} from '../types';

export interface SolidAppSlots {
  transcript?: JSX.Element;
  plan?: JSX.Element;
  composer?: JSX.Element;
  status?: JSX.Element;
}
export interface SolidShellProps {
  slots?: SolidAppSlots;
  client?: CosmewClient;
  initialCommand?: string;
  /** Zero selects natural-height inline rendering. */
  rows?: number;
  onExit?: () => void;
  onEdit?: (draft: string) => Promise<string | undefined>;
  onEditPlan?: (plan: string) => Promise<string | undefined>;
  planEditorLabel?: string;
  onSuspend?: () => void | Promise<void>;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
  writeTranscript?: (text: string) => void;
  setTerminalTitle?: (title: string) => void;
  detachOnExit?: boolean;
  registerShutdown?: (shutdown: () => Promise<void>) => void;
  checkForUpdate?: (options?: {force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateCheck | null>;
  runUpdate?: (options?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateResult>;
}

const SHELL_SHUTDOWN_TIMEOUT_MS = 300;

function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function titlePart(text: string, limit: number): string {
  const characters = [
    ...safeText(text)
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
      .trim(),
  ];
  return characters.length <= limit ? characters.join('') : `${characters.slice(0, limit - 1).join('')}…`;
}

function dismissalResult(route: string, raw: string) {
  switch (route) {
    case 'sessions':
      return cancelledResult(raw, 'Resume');
    case 'models':
      return cancelledResult(raw, 'Model picker');
    case 'effort':
      return cancelledResult(raw, 'Effort');
    case 'themes':
      return cancelledResult(raw, 'Theme picker');
    case 'rewind':
      return cancelledResult(raw, 'Rewind');
    case 'undo':
      return cancelledResult(raw, 'Undo');
    case 'connect':
    case 'accounts':
    case 'logout':
      return cancelledResult(raw, 'Account');
    case 'diff':
      return commandResult(raw, 'Diff panel hidden');
    default:
      return closedResult(raw, route === 'settings' ? 'config' : route);
  }
}
function CommandChoiceDialog(props: {
  title: string;
  choices: readonly CommandChoice[];
  writeKey?: boolean;
  width: number;
  finish(selection?: {id: string; write: boolean}): void;
}) {
  let highlighted = props.choices[0]?.id;
  onCleanup(() => props.finish());
  return (
    <PickerDialog
      title={props.title}
      items={props.choices}
      width={props.width}
      message={props.writeKey ? 'Enter to copy · w to save to a file' : undefined}
      onHighlight={item => {
        highlighted = item.id;
      }}
      onSelect={item => props.finish({id: item.id, write: false})}
      onTextKey={
        props.writeKey
          ? key => {
              if (key !== 'w' || !highlighted) return false;
              props.finish({id: highlighted, write: true});
              return true;
            }
          : undefined
      }
    />
  );
}

/** Sole owner of turns, command tasks and shutdown; feature dialogs only mediate SDK operations. */
export function SolidShell(props: SolidShellProps) {
  const theme = useTheme();
  const status = useStatus();
  const overlay = useOverlay();
  const nativeTerminal = useTerminalSize();
  const terminal = createMemo(() => ({...nativeTerminal(), rows: props.rows ?? nativeTerminal().rows}));
  const fullscreen = () => terminal().rows > 0;
  const renderer = useRenderer();
  const previousActivityKey = useBindingLabel('Transcript', 'transcript:focusPrevious');
  const nextActivityKey = useBindingLabel('Transcript', 'transcript:focusNext');
  const toggleActivityKey = useBindingLabel('Transcript', 'transcript:toggleItem');
  const [focusedActivity, setFocusedActivity] = createSignal<string>();
  const [scrollBack, setScrollBack] = createSignal(0);
  const router = useKeyRouter();
  const state = useClientState();
  const client = state.client;
  if (props.setTerminalTitle) {
    const workspace = createMemo(() => titlePart(basename(status().workspace), 24));
    const sessionTitle = createMemo(() => titlePart(status().sessionTitle ?? '', 64));
    const attention = createMemo(() => {
      if (status().pendingPermissions > 0) return 'Approval needed';
      state.revision();
      if (client.listPendingQuestions().length > 0) return 'Input needed';
      if (client.pendingPlanApproval()) return 'Plan review needed';
    });
    const terminalTitle = createMemo(() =>
      ['🐱 Cosmew', attention(), workspace(), sessionTitle()].filter(Boolean).join(' · '),
    );
    createEffect(() => props.setTerminalTitle?.(terminalTitle()));
  }
  const [activityTick, setActivityTick] = createSignal(Date.now());
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  let activityActive = false;
  const pulseActivity = () => {
    if (!activityActive) return;
    clearTimeout(heartbeat);
    const interval = theme.animate ? 125 : 1000;
    const now = Date.now();
    if (now - untrack(activityTick) >= interval) setActivityTick(now);
    // Streaming publishes drive the spinner when possible. Only a quiet
    // stream needs its own wakeup, and it only mutates the activity label.
    heartbeat = setTimeout(pulseActivity, interval);
  };
  const nextUsage = createMemo(
    () => {
      const usage = status().usage;
      return {context: usage?.responseContext, costUSD: sessionDisplayCost(usage)};
    },
    undefined,
    {
      equals: (a, b) =>
        a.costUSD === b.costUSD &&
        a.context?.usedTokens === b.context?.usedTokens &&
        a.context?.modelLimitTokens === b.context?.modelLimitTokens,
    },
  );
  const [sessionUsage, setSessionUsage] = createSignal(untrack(nextUsage));
  const transcript = useTranscript(
    () => Math.max(1, layout().mainWidth - 2),
    () => {
      setSessionUsage(untrack(nextUsage));
      pulseActivity();
    },
  );
  createComputed(
    on(
      nextUsage,
      usage => {
        if (client.isSending()) transcript.requestPublish();
        else setSessionUsage(usage);
      },
      {defer: true},
    ),
  );
  // The router can stop propagation after consuming a key. Flush before it so
  // the received tail and the key's visual change share the next frame.
  renderer.keyInput.prependListener('keypress', transcript.flush);
  onCleanup(() => renderer.keyInput.off('keypress', transcript.flush));
  createComputed(on(terminal, transcript.flush, {defer: true}));
  const preferences = createMemo(() => {
    state.revision();
    return client.userPreferences();
  });
  const verification = createMemo(() => {
    state.revision();
    return client.verification();
  });
  const verificationChip = createMemo(() => verificationChipLabel(verification()));
  const goalChip = createMemo(() => {
    state.revision();
    const goal = typeof client.goal === 'function' ? client.goal() : null;
    if (goal?.status === 'active') return {label: `◎ goal ${goal.turnsCompleted}/${goal.maxTurns}`, active: true};
    if (goal?.status === 'paused')
      return {label: `◎ goal paused ${goal.turnsCompleted}/${goal.maxTurns}`, active: false};
  });
  const [appliedVerbose, setAppliedVerbose] = createSignal(untrack(preferences).verbose);
  const [appliedShowTurnDuration, setAppliedShowTurnDuration] = createSignal(untrack(preferences).showTurnDuration);
  let deferredFromOverlay = false;
  createEffect(() => {
    const nextVerbose = preferences().verbose;
    const nextShowTurnDuration = preferences().showTurnDuration;
    const paused = !!overlay.active;
    if (untrack(appliedVerbose) === nextVerbose && untrack(appliedShowTurnDuration) === nextShowTurnDuration) {
      if (!paused) deferredFromOverlay = false;
      return;
    }
    // Defer transcript preference rebuilds while an overlay (e.g. /config) is open so
    // toggling Verbose or Show turn duration never blocks dialog input on long sessions.
    if (paused) {
      deferredFromOverlay = true;
      return;
    }
    let cancelled = false;
    const apply = () => {
      if (cancelled) return;
      deferredFromOverlay = false;
      batch(() => {
        setAppliedVerbose(nextVerbose);
        setAppliedShowTurnDuration(nextShowTurnDuration);
      });
    };
    if (deferredFromOverlay) {
      const timer = setTimeout(apply, 0);
      onCleanup(() => {
        cancelled = true;
        clearTimeout(timer);
      });
      return;
    }
    queueMicrotask(apply);
    onCleanup(() => {
      cancelled = true;
    });
  });
  const detail = useDetailedTranscript(false);
  const notices = useNotices(3, {subscribeSubagents: false, durationMs: 8000});
  const notifications = new TaskNotifications();
  const plan = usePlan();
  const permissions = usePermissions();
  const remote = props.detachOnExit && isRemoteClient(client) ? (client as RemoteCosmewClient) : undefined;
  const hostReady = props.client === undefined || (!!remote && remote.workspaceTrusted() && remote.toolsEnabled());
  const [ready, setReady] = createSignal(hostReady);
  let startupUpdateChecked = false;
  createEffect(() => {
    if (!ready() || startupUpdateChecked || !props.checkForUpdate) return;
    startupUpdateChecked = true;
    const check = props.checkForUpdate;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void check({force: false, signal: abort.signal})
        .then(result => {
          if (!mounted || closing || !result?.updateAvailable) return;
          notices.addNotice(
            `Cosmew v${result.latestVersion} available (current v${result.currentVersion}) — run /update or cosmew update.`,
          );
        })
        .catch(() => {});
    }, 1500);
    timer.unref?.();
    onCleanup(() => {
      clearTimeout(timer);
      abort.abort();
    });
  });
  const showHero = createMemo(() => fullscreen() && !detail.detailed && transcript.items.length === 0);
  const heroRows = () => Math.max(1, terminal().rows - 6 - (status().sessionTitle ? 1 : 0));
  const heroContext = createMemo(
    () => {
      if (!showHero() || !ready()) return;
      const {activeSessionId, messageCount, activeAccount, workspace} = status();
      return [activeSessionId, messageCount, activeAccount?.id, workspace] as const;
    },
    undefined,
    {
      equals: (previous, next) =>
        previous === next || (!!previous && !!next && previous.every((value, index) => value === next[index])),
    },
  );
  const heroMetadata = createMemo(
    on(heroContext, context => {
      if (!context) return;
      const read = <T,>(report: () => T): T | undefined => {
        try {
          return report();
        } catch {
          return undefined;
        }
      };
      const [activeSessionId, , , workspace] = context;
      const sessions = read(() => client.listSessions?.()) ?? [];
      const servers = read(() => client.mcpServers?.()?.servers) ?? [];
      return {
        recentSessions: selectRecentSessions(sessions, activeSessionId, workspace),
        skillCount: read(() => client.skills?.()?.skills.length) ?? 0,
        mcpConnected: servers.filter(server => server.status === 'connected').length,
        mcpTotal: servers.length,
      };
    }),
  );
  const [diffOpen, setDiffOpen] = createSignal(false);
  const [diffFocused, setDiffFocused] = createSignal(false);
  const [session, setSession] = createSignal(client.status().activeSessionId ?? undefined);
  const [viewerStatus, setViewerStatus] = createSignal<string>();
  createEffect(() => {
    if (viewerStatus()) {
      const timer = setTimeout(() => setViewerStatus(undefined), 4000);
      onCleanup(() => clearTimeout(timer));
    }
  });
  const [textSelection, setTextSelection] = createSignal(false);
  const [shellCall, setShellCall] = createSignal<ToolCall>();
  const diff = useDiff(() => diffOpen());
  const layout = () => diffPanelLayout(terminal().columns, diffOpen());
  const diffHasFocus = () => diffFocused() && layout().visible && !overlay.active && !detail.detailed;
  const commands = new Map<AbortController, Promise<unknown>>();
  let closing = false;
  let mounted = true;
  let routing: string | undefined;
  let opened: {id: string; route: string; raw: string} | undefined;
  let autoDiffOpened = false;
  let shutdownTask: Promise<void> | undefined;
  const externalEditor = createExternalEditor({suspend: props.suspend});
  const editPlan = props.onEditPlan ?? (text => externalEditor(text, true));
  // Report once per active session/turn/state when a resumed verdict's freshness settles as drifted.
  const driftReported = new Set<string>();
  const [driftResetTick, setDriftResetTick] = createSignal(0);
  let observedSessionId: string | undefined = untrack(() => client.status().activeSessionId) ?? undefined;
  let observedFreshness: {key: string; freshness?: VerificationFreshness} | undefined;
  const markResumeDriftNotice = (text: string) => {
    const freshness: VerificationFreshness | undefined = text.includes(
      'The workspace changed since the last verification.',
    )
      ? 'changed'
      : text.includes('Could not confirm that the workspace still matches.')
        ? 'unavailable'
        : undefined;
    if (!freshness) return;
    const sessionId = untrack(() => client.status().activeSessionId) ?? undefined;
    const turnId = untrack(verification).verdict?.turnId;
    if (!sessionId || !turnId) return;
    observedSessionId = sessionId;
    driftReported.add(`${sessionId}:${turnId}:${freshness}`);
  };
  const reset = () => {
    driftReported.clear();
    observedSessionId = client.status().activeSessionId ?? undefined;
    observedFreshness = undefined;
    transcript.reset();
    notifications.reset(client.status().activeSessionId ?? undefined);
    setSession(client.status().activeSessionId ?? undefined);
    setDiffOpen(false);
    setDiffFocused(false);
    autoDiffOpened = false;
    notices.clearNotices();
    // Re-evaluate drift after any synchronous resume notice emitted right after reset().
    queueMicrotask(() => {
      if (mounted) setDriftResetTick(tick => tick + 1);
    });
  };
  const changed = () => {
    if ((client.status().activeSessionId ?? undefined) !== session()) reset();
  };
  const submission = useSubmission({
    detachOnExit: props.detachOnExit,
    settled: () => setSession(client.status().activeSessionId ?? undefined),
    ready,
    transcript,
    notice: notices.addNotice,
    open: route => dialogs.open(route),
    event: event => {
      if (event.type === 'toolResult' && changeReceipt(event.result).changes.length) {
        if (terminal().columns >= 110 && !autoDiffOpened) {
          autoDiffOpened = true;
          setDiffOpen(true);
        }
        void diff.refresh();
      }
    },
  });
  const gate = hostReady
    ? undefined
    : useStartupGate({
        detachOnExit: props.detachOnExit,
        onReady: () => {
          setReady(true);
          void callClient(client, 'setUserInputAvailable', true).catch(() => {});
        },
        onExit: () => requestExit(),
      });
  const dialogs = useFeatureDialogs({
    detachOnExit: props.detachOnExit,
    width: () => terminal().columns,
    ready,
    busy: submission.busy,
    notice: text => {
      markResumeDriftNotice(text);
      notices.addNotice(text);
    },
    command: raw => {
      void command(raw);
    },
    changed,
    restoreDraft: text => composer.setDraft(createPasteState(safeText(text)), false),
    cancelTurn: submission.cancel,
    closePanel: () => closeOverlay(),
    edit: editPlan,
    editorLabel: props.planEditorLabel ?? editorName({...process.env, EDITOR: process.env.EDITOR || 'vi'}),
    opened: (id, route) => {
      transcript.flush();
      opened = routing ? {id, route, raw: routing} : undefined;
    },
  });
  const commandNotice = (text: string) => {
    if (routing && !submission.busy() && !shellCall()) transcript.addCommand(routing, safeText(text));
    else notices.addNotice(text);
  };
  const open = (route: string, args?: string) => {
    if (closing || (!ready() && route !== 'connect' && route !== 'models')) return;
    if (route === 'context' && !submission.busy() && !shellCall()) {
      transcript.addContext(routing ?? '/context', contextBlock(client));
      return;
    }
    if (route === 'diff') {
      if (terminal().columns < 110) commandNotice(DIFF_PANEL_RESIZE_MESSAGE);
      else {
        setDiffOpen(value => !value);
        if (!diffOpen()) commandNotice('Diff panel hidden');
      }
      return;
    }
    if (route === 'keybindings') {
      void (async () => {
        const file = keybindingsPath();
        if (ensureKeybindingsFile(file)) notices.addNotice(`Created ${file} from the template.`);
        // The editor adapter edits a private copy; publish only to this user-owned keybindings file.
        const {readFile, writeFile} = await import('node:fs/promises');
        const text = await readFile(file, 'utf8');
        let edited: string | undefined;
        if (props.onEdit)
          await runSuspended(async () => {
            edited = await props.onEdit!(text);
          });
        else edited = await externalEditor(text);
        if (edited !== undefined) await writeFile(file, edited, {mode: 0o600});
        keymapStore.set(loadKeybindings(file));
      })().catch(() => notices.addNotice('Could not open keybindings in the editor.'));
      return;
    }
    if (!dialogs.open(route, args)) commandNotice(`Not implemented: ${safeText(route)}`);
  };
  const commandBusy = () => submission.busy() || composer.busy || goalChip()?.active === true;
  const command = async (raw: string) => {
    if (!ready() || closing) return false;
    const abort = new AbortController();
    const value = raw.trim() === '?' ? '/help' : raw;
    routing = value.trim();
    let id: string | undefined;
    let commandSession: string | undefined;
    let resetToHero = false;
    const lines: string[] = [];
    const host: CommandHost = {
      client,
      signal: abort.signal,
      busy: commandBusy,
      open,
      notice: text => {
        markResumeDriftNotice(text);
        if (resetToHero) notices.addNotice(text);
        else if (id) lines.push(safeText(text));
        else commandNotice(text);
      },
      reset: () => {
        reset();
        resetToHero = showHero() && parseSlashCommand(value).definition?.handler === 'clear';
      },
      setTheme: id => theme.engine.setTheme(id),
      checkForUpdate: props.checkForUpdate,
      runUpdate: props.runUpdate,
      submit: submission.submit,
      exit: requestExit,
      exportTranscript: () => safeText(parseMemoryCitations(transcriptPlainText(transcript.snapshot())).content),
      editPlanFile: text => editPlan(text),
      responseText: index => {
        for (let i = transcript.items.length - 1; i >= 0; i--) {
          const item = transcript.items[i]!;
          if (item.role !== 'assistant' || item.streaming || item.interrupted || item.errorText || !item.parts?.length)
            continue;
          const text = safeText(parseMemoryCitations(item.content).content).trim();
          if (text && --index === 0) return text;
        }
      },
      copyText: async text =>
        !!text &&
        !!process.stdout.isTTY &&
        copyToClipboard(text, {terminal: sequence => process.stdout.write(sequence)}),
      choose: (title, choices, writeKey) =>
        new Promise(resolve => {
          const cancel = () => resolve(undefined);
          abort.signal.addEventListener('abort', cancel, {once: true});
          overlay.open('command-choice', () => (
            <CommandChoiceDialog
              title={title}
              choices={choices}
              writeKey={writeKey}
              width={terminal().columns}
              finish={selection => {
                abort.signal.removeEventListener('abort', cancel);
                resolve(selection);
                if (selection) overlay.close();
              }}
            />
          ));
        }),
      beforeWork: async () => {
        if (submission.busy() || shellCall()) return;
        commandSession = client.activeSession()?.id;
        id = transcript.beginCommand(safeText(value.trim()));
        await new Promise<void>(resolve => setImmediate(resolve));
        abort.signal.throwIfAborted();
      },
    };
    const task = routeCommand(host, value);
    if (closing) return;
    commands.set(abort, task);
    try {
      return await task;
    } finally {
      commands.delete(abort);
      if (id && mounted) {
        if (client.activeSession()?.id === commandSession)
          transcript.finishCommand(id, abort.signal.aborted ? ['Command cancelled.'] : lines);
        else if (abort.signal.aborted || lines.includes('Review cancelled: conversation changed.'))
          notices.addNotice('Command cancelled: conversation changed.');
      }
      if (routing === value.trim()) routing = undefined;
    }
  };
  const runSuspended = async (work: () => void | Promise<void>) => {
    try {
      if (props.suspend) await props.suspend(work);
      else await work();
      return true;
    } catch {
      notices.addNotice('Terminal action failed; try again.');
      return false;
    }
  };
  const editDraft = async () => {
    try {
      let edited: string | undefined;
      if (props.onEdit)
        await runSuspended(async () => {
          edited = await props.onEdit!(composer.content);
        });
      else edited = await externalEditor(composer.content);
      if (edited !== undefined) composer.setDraft(createPasteState(edited));
    } catch {
      notices.addNotice('Could not open the editor; the draft is unchanged.');
    }
  };
  const composer = useComposer({
    get transcriptItems() {
      return transcript.items.some(
        item => item.toolCalls?.length || item.parts?.some(part => part.kind === 'reasoning'),
      );
    },
    onSubmit: submission.submit,
    onCommand: command,
    get busy() {
      return submission.busy();
    },
    get workspaceAccess() {
      return ready();
    },
    get isActive() {
      return ready() && !overlay.active && !detail.detailed && !diffHasFocus();
    },
    get inputWidth() {
      return Math.max(1, terminal().columns - 3);
    },
    onToggleTasks: plan.toggleTodos,
    onRewind: () => open('rewind'),
    onEditor: () => {
      void editDraft();
    },
    onSuspend: () => {
      if (props.onSuspend) void runSuspended(() => props.onSuspend!());
    },
    onSendQueuedNow: () => {
      void submission.sendQueuedNow().catch(() => notices.addNotice('Could not send queued input.'));
    },
    onRedraw: () => {
      renderer.requestRender();
    },
    onOpenAgents: id => open('background-tasks', id),
    onOpenBackgroundTasks: id => open('background-tasks', id),
    onPasteFocus: () => {
      if (!ready() || !diffHasFocus()) return false;
      setDiffFocused(false);
      return true;
    },
    onReadClipboardImage: () => readClipboardImage(),
    onReadDroppedImages: readDroppedImages,

    onRemember: async content => {
      const result = await client.writeMemory({
        name: `note-${crypto.randomUUID().slice(0, 8)}`,
        description: content.replace(/\s+/g, ' ').slice(0, 300),
        type: 'feedback',
        content,
      });
      notices.addNotice(result.content);
      return result.status === 'ok';
    },
    onShellStart: command => {
      const call = {id: `shell-${crypto.randomUUID()}`, name: 'exec_command', input: {cmd: command}};
      setShellCall(call);
      transcript.begin(`!${command}`);
      transcript.applyEvent({type: 'toolCallComplete', call});
      return call.id;
    },
    onShellError: code => {
      if (shellCall()) transcript.finish({error: `Shell failed [${code}].`});
      setShellCall(undefined);
    },
    onShellOutput: chunk => {
      const call = shellCall();
      if (!call) return;
      transcript.applyEvent({
        type: 'toolOutputDelta',
        callId: call.id,
        name: 'exec_command',
        stream: chunk.stream,
        text: chunk.text,
      });
    },
    onShellResult: result => {
      const {learnedLesson, ...toolResult} = result;
      const call = shellCall() ?? {
        id: result.callId,
        name: 'exec_command',
        input: {cmd: composer.content.slice(1).trim()},
      };
      if (!shellCall()) {
        transcript.begin(composer.content);
        transcript.applyEvent({type: 'toolCallComplete', call});
      }
      transcript.applyEvent({type: 'toolResult', result: {...toolResult, callId: call.id}});
      if (learnedLesson) notices.addNotice(learnedLesson.message);
      transcript.finish();
      if (result.sessionId)
        notices.addNotice(
          `Shell session ${result.sessionId} is still running. Ask the agent to collect its final result with write_stdin.`,
        );
      setShellCall(undefined);
      setSession(client.status().activeSessionId ?? undefined);
    },
  });
  onCleanup(
    onSelectionCopied(renderer, text => {
      const count = text.split('\n').length;
      if (detail.detailed) setViewerStatus(count > 1 ? `copied ${count} lines` : 'copied to clipboard');
      else composer.flash(count > 1 ? `Copied ${count} lines to clipboard` : 'Copied to clipboard', 2000);
    }),
  );
  const shutdown = () => {
    shutdownTask ??= (async () => {
      closing = true;
      for (const abort of commands.keys()) abort.abort();
      for (const abort of overlay.tasks.keys()) abort.abort();
      composer.interrupt();
      if (props.detachOnExit) {
        submission.detach();
        if (theme.engine.isPreviewing()) theme.engine.cancelPreview();
        return;
      }
      const operations = [submission.shutdown(), composer.shutdown(), ...commands.values(), ...overlay.tasks.values()];
      for (const request of client.listPendingPermissions())
        operations.push(callClient(client, 'dismissPermissionDialog', request.approvalId));
      for (const request of client.listPendingQuestions())
        operations.push(callClient(client, 'dismissQuestion', request.questionId));
      operations.push(
        callClient(client, 'setUserInputAvailable', false),
        callClient(client, 'revokeToolGrants'),
        callClient(client, 'setToolsEnabled', false),
      );
      try {
        await settleWithin(Promise.allSettled(operations), SHELL_SHUTDOWN_TIMEOUT_MS);
      } finally {
        if (theme.engine.isPreviewing()) theme.engine.cancelPreview();
      }
    })();
    return shutdownTask;
  };
  const requestExit = () => {
    if (!closing) void shutdown().finally(() => props.onExit?.());
  };
  onMount(() => {
    if (!remote) onCleanup(installRemotePrompts(client));
    props.registerShutdown?.(shutdown);
    if (hostReady) void callClient(client, 'setUserInputAvailable', true).catch(() => {});
  });
  onCleanup(() => {
    mounted = false;
    void shutdown();
  });
  if (remote) {
    let lastStream = remote.activeStreamId();
    createEffect(() => {
      state.revision();
      if (!ready() || closing) return;
      const stream = remote.activeStreamId();
      if (stream && !submission.busy()) submission.attach(stream);
      else if (!stream && lastStream && !submission.busy()) transcript.reset();
      lastStream = stream;
    });
  }
  let started = false;
  createEffect(() => {
    if (ready() && !started) {
      started = true;
      if (props.initialCommand) void command(props.initialCommand);
      else {
        // A launcher may resume before mounting (e.g. --resume with --verify); only a resume sets these fields.
        const snapshot = untrack(verification);
        const resumed =
          snapshot.freshness || snapshot.resumedFromMode ? formatResumeVerificationNotice(snapshot) : null;
        if (resumed) {
          markResumeDriftNotice(resumed);
          notices.addNotice(resumed);
        }
      }
    }
  });
  createEffect(() => {
    driftResetTick();
    const snapshot = verification();
    const sessionId = untrack(() => client.status().activeSessionId) ?? undefined;
    if (sessionId !== observedSessionId) {
      driftReported.clear();
      observedSessionId = sessionId;
      observedFreshness = undefined;
    }
    const turnId = snapshot.verdict?.turnId;
    if (!sessionId || !turnId) {
      observedFreshness = undefined;
      return;
    }
    const key = `${sessionId}:${turnId}`;
    const previous = observedFreshness?.key === key ? observedFreshness.freshness : undefined;
    observedFreshness = {key, freshness: snapshot.freshness};
    // Sending a new turn also invalidates freshness; that is not workspace drift.
    if (previous === snapshot.freshness || untrack(() => client.isSending())) return;
    const text = verificationDriftNotice(snapshot.freshness);
    const reported = `${key}:${snapshot.freshness}`;
    if (!text || driftReported.has(reported)) return;
    driftReported.add(reported);
    notices.addNotice({text, severity: 'warning'});
  });
  createEffect(() => {
    if (diffOpen() && terminal().columns < 110) {
      setDiffOpen(false);
      setDiffFocused(false);
      notices.addNotice(DIFF_PANEL_RESIZE_MESSAGE);
    }
  });
  useClientEvents({
    interaction: () => transcript.flush(),
    plan: () => transcript.flush(),
    background: event => {
      const notice = notifications.background(client.status().activeSessionId ?? undefined, event);
      if (notice) transcript.addNotification(notice.id, notice.text);
    },
    subagent: notice => {
      const notification = notifications.subagent(client.status().activeSessionId ?? undefined, notice);
      if (notification) transcript.addNotification(notification.id, notification.text);
      if (
        notice.delivery === 'queued' &&
        ready() &&
        !closing &&
        !submission.busy() &&
        !shellCall() &&
        client.status().activeSessionId === notice.parentSessionId
      )
        void submission.drain();
    },
    reactive: event => {
      if (event.kind === 'idle' && !submission.busy() && !shellCall()) changed();
    },
  });
  onCleanup(
    client.observeScheduledJobs(event => {
      if (mounted && (event.type === 'scheduled.completed' || event.type === 'scheduled.failed'))
        notices.addNotice({
          text: `${(event.message ?? event.job.stopReason ?? event.job.status).replace(/^Warning:\s*/i, '')} · ${event.job.id}`,
          severity: event.type === 'scheduled.failed' ? 'warning' : 'success',
        });
    }),
  );
  if (typeof client.observeGoal === 'function')
    onCleanup(
      client.observeGoal(event => {
        if (!mounted) return;
        changed();
        const {goal} = event;
        if (event.type === 'goal.completed') {
          notices.addNotice({
            text: `◎ Goal completed in ${goal.turnsCompleted} turn${goal.turnsCompleted === 1 ? '' : 's'}.`,
            severity: 'success',
          });
        } else if (event.type === 'goal.stopped' && (goal.status === 'blocked' || goal.status === 'budget_limited')) {
          notices.addNotice({text: goal.stopReason ?? goal.status, severity: 'warning'});
        } else if (event.type === 'goal.paused') {
          notices.addNotice(goal.stopReason ?? 'Goal paused. Run /goal resume to continue.');
        }
      }),
    );
  const closeOverlay = () => {
    const info = opened;
    if (info && overlay.active?.id === info.id) {
      opened = undefined;
      const result = dismissalResult(info.route, info.raw);
      transcript.addCommand(
        result.prompt.replace(/^❯ /, ''),
        ...result.result.map(line =>
          line.startsWith(RESULT_PREFIX) ? line.slice(RESULT_PREFIX.length) : line.slice(5),
        ),
      );
    }
    void dialogs.close();
  };
  const canOpenPalette = () => ready() && !closing && !overlay.active && !detail.detailed;
  const canUseHero = () => canOpenPalette() && !commandBusy();
  createKeybindings(
    {
      Global: {
        'app:commandPalette': () => {
          overlay.open('palette', () => (
            <CommandPaletteDialog
              width={terminal().columns}
              busy={commandBusy()}
              onClose={closeOverlay}
              onSelect={selected => {
                closeOverlay();
                void command(selected);
              }}
            />
          ));
        },
      },
    },
    {isActive: canOpenPalette},
  );
  let dialogPress: {key: string; at: number} | undefined;
  const dialogExit = (key: 'Ctrl-C' | 'Ctrl-D') => {
    const now = Date.now();
    if (dialogPress?.key === key && now - dialogPress.at < 1500) {
      dialogPress = undefined;
      closeOverlay();
    } else {
      dialogPress = {key, at: now};
      notices.addNotice(`Press ${key} again to close`);
    }
  };
  const stopWork = () => {
    if (typeof client.goal === 'function' && client.goal()?.status === 'active')
      void callClient(client, 'pauseGoal', 'Paused on Esc; run /goal resume to continue.').catch(() => {});
    if (!composer.interrupt()) submission.cancel();
    if (!submission.busy() && !shellCall()) for (const abort of commands.keys()) abort.abort();
  };
  createKeybindings({
    Global: {
      'app:toggleTextSelection': () => {
        setTextSelection(value => !value);
        renderer.useMouse = !textSelection();
        if (!textSelection()) notices.addNotice('Mouse scrolling resumed.');
      },
      'app:interrupt': () => {
        if (overlay.active) dialogExit('Ctrl-C');
        else if (!ready()) gate?.exit();
        else if (detail.detailed) queueMicrotask(() => detail.setDetailed(false));
        else if (submission.busy() || shellCall() || composer.busy || commands.size) stopWork();
        else if (composer.confirmExit()) requestExit();
      },
      'app:exit': () => {
        if (overlay.active) dialogExit('Ctrl-D');
        else if (!ready()) gate?.exit();
        else if (!detail.detailed && composer.pressEof()) requestExit();
      },
      'app:toggleTodos': () => {
        if (!overlay.active && !detail.detailed) plan.toggleTodos();
      },
      'app:toggleTranscript': () => {
        if (composer.shortcuts) {
          composer.interrupt();
          return;
        }
        if (ready()) {
          transcript.sync();
          detail.toggleDetailed();
        }
      },
    },
    Chat: {
      'chat:cancel': () => {
        if (overlay.active) closeOverlay();
        else if (!ready()) gate?.exit();
        else if (detail.detailed) queueMicrotask(() => detail.setDetailed(false));
        else stopWork();
      },
      'chat:cycleMode': () => {
        if (composer.shortcuts) composer.interrupt();
        else if (ready() && !overlay.active && !composer.busy) permissions.cycleMode();
      },
    },
    DiffPanel: {
      'diff:focus': stroke => {
        if (!layout().visible || overlay.active || detail.detailed) return false;
        const plainTab = stroke.key === 'tab' && !stroke.ctrl && !stroke.alt && !stroke.shift && !stroke.super;
        if (plainTab && (composer.items.length || /^\s*\//.test(composer.draft.value))) return false;
        setDiffFocused(true);
      },
      'diff:blur': () => {
        if (!diffFocused()) return false;
        setDiffFocused(false);
      },
    },
    Select: {
      'select:cancel': () => {
        if (!overlay.active || overlay.active.fullScreen) return false;
        closeOverlay();
      },
    },
    // Fullscreen conversations and the agents menu own Select cancel; higher-ranked
    // dialog contexts must yield so Esc returns to the child menu before closing.
    Confirmation: {
      'confirm:no': () => {
        if (!overlay.active || overlay.active.fullScreen || overlay.active.id === 'agents') return false;
        closeOverlay();
      },
    },
    Settings: {
      'settings:close': () => {
        if (!overlay.active || overlay.active.fullScreen || overlay.active.id === 'agents') return false;
        closeOverlay();
      },
    },
    Help: {
      'help:dismiss': () => {
        if (!overlay.active || overlay.active.fullScreen || overlay.active.id === 'agents') return false;
        closeOverlay();
      },
    },
    EffortSlider: {
      'effort:cancel': () => {
        if (!overlay.active || overlay.active.fullScreen || overlay.active.id === 'agents') return false;
        closeOverlay();
      },
    },
    MessageSelector: {
      'rewind:cancel': () => {
        if (!overlay.active || overlay.active.fullScreen || overlay.active.id === 'agents') return false;
        closeOverlay();
      },
    },
    DiffDialog: {
      'diff:back': () => {
        if (!overlay.active || overlay.active.fullScreen || overlay.active.id === 'agents') return false;
        closeOverlay();
      },
    },
  });
  router?.configure({
    onNotice: text => composer.flash(text, 1500),
    onCommand: name => {
      if (!ready() || overlay.active || closing) return false;
      void command(`/${name}`);
    },
  });
  onMount(() => {
    let shown = '';
    const show = () => {
      const warnings = keymapStore.get().warnings;
      const key = warnings.join('\n');
      if (key === shown) return;
      shown = key;
      if (warnings.length)
        notices.addNotice(
          `Keybindings: ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more, see ~/.cosmew/debug/keybindings.log)` : ''} Defaults stay in effect for those keys.`,
        );
    };
    show();
    onCleanup(keymapStore.subscribe(show));
  });
  const toastInTranscript = () => !scrollBack() && !composer.search && !props.slots?.transcript;
  const activity = () =>
    submission.busy() || composer.busy || shellCall() ? transcript.items.findLast(item => item.streaming) : undefined;
  const activityVisible = createMemo(() => !!activity() && !detail.detailed && !overlay.active);
  const activityPhase = createMemo(() => status().phase);
  createEffect(() => {
    if (!activityVisible()) return;
    activityActive = true;
    setActivityTick(Date.now());
    pulseActivity();
    onCleanup(() => {
      activityActive = false;
      clearTimeout(heartbeat);
    });
  });
  const selectionMessage = () =>
    `Text selection enabled: drag to select, ${process.platform === 'darwin' ? 'Cmd+C' : 'Ctrl+Shift+C'} to copy. ctrl+q resumes mouse scrolling.`;
  const warning = () =>
    [
      textSelection() ? selectionMessage() : undefined,
      status().permissionMode === 'bypassPermissions' ? 'Bypass active · review with /permissions' : undefined,
      ready() && status().activeModel && !status().toolsEnabled
        ? 'Chat only: project tools are unavailable for this model. Choose /model or refresh model metadata.'
        : undefined,
    ]
      .filter(Boolean)
      .join('\n') || undefined;
  return (
    <Box
      flexDirection="column"
      width={terminal().columns}
      height={fullscreen() ? terminal().rows : undefined}
      backgroundColor={
        paintsCanvas(theme.appearance.theme, theme.engine.colorCapability) ? theme.color('background') : undefined
      }
    >
      <InputScope active={!overlay.active}>
        <Box
          flexDirection="row"
          flexGrow={fullscreen() ? 1 : 0}
          flexShrink={fullscreen() ? 1 : 0}
          minHeight={overlay.active ? (detail.detailed ? 3 : 1) : terminal().rows <= 10 ? 0 : 2}
          overflow={fullscreen() ? 'hidden' : undefined}
          visible={!overlay.active?.fullScreen}
        >
          {props.slots?.transcript ?? (
            <Box
              flexDirection="column"
              flexGrow={fullscreen() ? 1 : 0}
              flexShrink={fullscreen() ? 1 : 0}
              minHeight={terminal().rows <= 10 ? 0 : 1}
            >
              <Show when={ready()}>
                <TranscriptViewport
                  items={transcript.items}
                  tailStream={transcript.tail}
                  width={layout().mainWidth}
                  detailed={detail.detailed}
                  verbose={appliedVerbose()}
                  inline={!fullscreen()}
                  isActive={!overlay.active && !diffHasFocus()}
                  activityKeys={detail.detailed || (!composer.draft.value && !composer.shortcuts)}
                  showSpinner={false}
                  showTurnDuration={appliedShowTurnDuration()}
                  model={status().selection?.modelId}
                  onActivityFocus={setFocusedActivity}
                  onScrollBack={setScrollBack}
                  onScrollInput={transcript.sync}
                  footerPrefix={
                    detail.detailed && textSelection() && !overlay.active ? (
                      <TextLine width={terminal().columns} wrap="truncate-end" color={theme.color('info')}>
                        {selectionMessage()}
                      </TextLine>
                    ) : undefined
                  }
                  viewerStatus={viewerStatus()}
                  working={submission.busy() || composer.busy}
                  dialogWaiting={Boolean(
                    client.listPendingPermissions().length || client.listPendingQuestions().length,
                  )}
                  onExitDetailed={() => detail.setDetailed(false)}
                  editorName={
                    (process.env.VISUAL || process.env.EDITOR || '').trim().split(/\s+/)[0]?.split('/').pop() ||
                    undefined
                  }
                  onOpenEditor={() => {
                    if (!(process.env.VISUAL || process.env.EDITOR || '').trim()) {
                      setViewerStatus('no $VISUAL/$EDITOR set');
                      return;
                    }
                    void externalEditor(transcriptPlainText(transcript.snapshot()), true).catch(() =>
                      notices.addNotice('Could not open the editor.'),
                    );
                  }}
                  onDumpScrollback={() => {
                    if (!props.suspend) {
                      notices.addNotice('The conversation is already in the terminal scrollback.');
                      return;
                    }
                    void runSuspended(() => {
                      (
                        props.writeTranscript ??
                        (text => {
                          process.stdout.write(text);
                        })
                      )(`${transcriptPlainText(transcript.snapshot())}\n`);
                    }).then(success => {
                      if (success) notices.addNotice('Conversation written to the terminal scrollback.');
                    });
                  }}
                  trailing={
                    <>
                      <Notices notices={notices.notices()} width={layout().mainWidth} />
                      <Show when={toastInTranscript() && !composer.exitKey && composer.toast}>
                        {message => <NoticeLine text={message()} width={layout().mainWidth} />}
                      </Show>
                    </>
                  }
                >
                  <Show
                    when={
                      showHero() && !overlay.active && !composer.shortcuts && !composer.search && !composer.items.length
                    }
                    fallback={
                      <Box marginTop={1}>
                        <Welcome status={status()} width={layout().mainWidth} animate={false} />
                      </Box>
                    }
                  >
                    <Box marginTop={heroLayout(layout().mainWidth, heroRows()) === 'minimal' ? 1 : 0}>
                      <WelcomeHero
                        status={status()}
                        width={layout().mainWidth}
                        availableRows={heroRows()}
                        animate={false}
                        recentSessions={heroMetadata()?.recentSessions}
                        skillCount={heroMetadata()?.skillCount}
                        mcpConnected={heroMetadata()?.mcpConnected}
                        mcpTotal={heroMetadata()?.mcpTotal}
                        onCommand={canUseHero() ? raw => void command(raw) : undefined}
                        onResumeSession={canUseHero() ? sessionId => void command(`/resume ${sessionId}`) : undefined}
                      />
                    </Box>
                  </Show>
                </TranscriptViewport>
              </Show>
              <Show when={!ready() && !overlay.active}>
                <StartupGate state={gate!} width={terminal().columns} />
              </Show>
            </Box>
          )}
          <Show when={ready() && layout().visible && !overlay.active}>
            <DiffSidePanel
              report={diff.report()}
              width={layout().panelWidth}
              height={Math.max(1, terminal().rows - 6)}
              isActive={!overlay.active && !detail.detailed}
              focused={diffHasFocus()}
              onFocus={() => setDiffFocused(true)}
              onBlur={() => setDiffFocused(false)}
              onClose={() => {
                setDiffOpen(false);
                setDiffFocused(false);
              }}
              onNotice={notices.addNotice}
              onChangeBase={base => {
                void diff.refresh(base);
              }}
            />
          </Show>
        </Box>
        {props.slots?.plan}
        <Show when={ready()}>
          <InputScope active={!overlay.active && !detail.detailed}>
            <Box
              flexDirection="column"
              flexShrink={0}
              visible={!overlay.active && !detail.detailed}
              maxHeight={overlay.active || detail.detailed ? 0 : undefined}
              overflow="hidden"
            >
              <Show when={status().sessionTitle}>
                <TextLine color={theme.color('foregroundMuted')}>{status().sessionTitle ?? ''}</TextLine>
              </Show>
              {props.slots?.composer ?? (
                <ComposerView
                  controller={composer}
                  usage={sessionUsage()}
                  toastInTranscript={toastInTranscript()}
                  width={terminal().columns}
                  maxRows={fullscreen() && terminal().rows < 16 ? 1 : 6}
                  showHints={!fullscreen() || terminal().rows >= 12}
                  fullscreen={fullscreen()}
                  transcriptHint={
                    focusedActivity() || scrollBack()
                      ? `${previousActivityKey()}/${nextActivityKey()} focus · ${toggleActivityKey()} toggle`
                      : undefined
                  }
                  warning={warning()}
                  verificationChip={verificationChip()}
                  goalChip={goalChip()}
                  activity={
                    <Show when={activity()}>
                      {item => (
                        <Box flexDirection="column">
                          <Spinner
                            startedAt={item().startedAt}
                            animationTime={activityTick}
                            tokens={item().usage?.outputTokens ?? undefined}
                            effort={status().reasoningEffort ?? undefined}
                            thinking={activityPhase() === 'reasoning' || isThinking(item())}
                            verb={
                              activityPhase() === 'streaming'
                                ? 'Responding'
                                : activityPhase() === 'reasoning' || isThinking(item())
                                  ? 'Thinking'
                                  : activityPhase() === 'tool'
                                    ? 'Running tools'
                                    : 'Working'
                            }
                            tip={spinnerTip(
                              transcript.items.filter(
                                item => item.role === 'user' && !taskNotificationSummary(item.content),
                              ).length,
                            )}
                            width={terminal().columns}
                          />
                          <Show when={!props.slots?.plan && submission.busy() && plan.todosVisible}>
                            <Plan plan={plan.plan} width={terminal().columns} />
                          </Show>
                        </Box>
                      )}
                    </Show>
                  }
                />
              )}
              {props.slots?.status}
            </Box>
          </InputScope>
        </Show>
      </InputScope>
      <Show when={overlay.active?.content} keyed>
        {content => (
          <Box
            flexDirection="column"
            flexShrink={0}
            position={overlay.active?.fullScreen ? 'absolute' : 'relative'}
            top={0}
            left={0}
            width={terminal().columns}
            overflow="hidden"
            backgroundColor={theme.color('background')}
          >
            <Show when={textSelection()}>
              <TextLine color={theme.color('info')}>{selectionMessage()}</TextLine>
            </Show>
            <LiveDialog
              rows={Math.max(
                1,
                terminal().rows -
                  (overlay.active?.fullScreen
                    ? 0
                    : (overlay.active?.id === 'theme' && terminal().rows < 20 ? 5 : 1) + (detail.detailed ? 2 : 0)) -
                  (textSelection() ? 1 : 0),
              )}
            >
              {typeof content === 'function' ? content() : content}
            </LiveDialog>
          </Box>
        )}
      </Show>
    </Box>
  );
}
export const Shell = SolidShell;
