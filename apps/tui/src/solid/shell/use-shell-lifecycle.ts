import {createComputed, createEffect, createMemo, on, onCleanup, onMount, untrack, type Accessor} from 'solid-js';
import type {CliRenderer} from '@opentui/core';
import {formatResumeVerificationNotice, type ToolCall, type VerificationSnapshot} from '@cosmew/contracts';
import type {RemoteCosmewClient} from '@cosmew/sdk';
import {callClient} from '../../client-call';
import {TaskNotifications} from '../../core/features/background-tasks/notifications';
import {keymapStore} from '../../core/hooks/keymap/store';
import type {TuiUpdateCheck} from '../../types';
import {useClientEvents, type ClientStatus, type CosmewClient} from '../contexts/client';
import type {OverlayRouter} from '../contexts/overlay';
import type {ThemeValue} from '../contexts/theme';
import type {ComposerController} from '../features/composer';
import {DIFF_PANEL_RESIZE_MESSAGE} from '../features/diff';
import type {useNotices} from '../features/notices';
import type {useTranscript} from '../features/transcript';
import {installRemotePrompts} from '../hooks/remote-prompts';
import {settleWithin} from './command-choice-dialog';

const SHELL_SHUTDOWN_TIMEOUT_MS = 300;

export interface ShellLifecycleOptions {
  client: CosmewClient;
  remote?: RemoteCosmewClient;
  hostReady: boolean;
  initialCommand?: string;
  detachOnExit?: boolean;
  registerShutdown?: (shutdown: () => Promise<void>) => void;
  onExit?: () => void;
  checkForUpdate?: (options?: {force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateCheck | null>;
  renderer: CliRenderer;
  theme: ThemeValue;
  overlay: OverlayRouter;
  status: Accessor<ClientStatus>;
  revision: Accessor<unknown>;
  terminal: Accessor<{columns: number; rows: number}>;
  ready: Accessor<boolean>;
  detailDetailed: Accessor<boolean>;
  transcript: ReturnType<typeof useTranscript>;
  notices: ReturnType<typeof useNotices>;
  notifications: TaskNotifications;
  submission: {
    busy: () => boolean;
    shutdown: () => Promise<void>;
    detach: () => void;
    attach: (stream: string) => void;
    drain: () => Promise<void>;
  };
  composer: ComposerController;
  commands: Map<AbortController, Promise<unknown>>;
  shellCall: Accessor<ToolCall | undefined>;
  diffOpen: Accessor<boolean>;
  setDiffOpen: (value: boolean) => void;
  setDiffFocused: (value: boolean) => void;
  verification: Accessor<VerificationSnapshot>;
  markResumeDriftNotice: (text: string) => void;
  changed: () => void;
  command: (raw: string) => Promise<boolean | void>;
  pulseActivity: () => void;
  setActivityActive: (active: boolean) => void;
  setActivityTick: (now: number) => void;
  stopHeartbeat: () => void;
  isMounted: () => boolean;
  setMounted: (mounted: boolean) => void;
  isClosing: () => boolean;
  setClosing: (closing: boolean) => void;
}

export function useShellLifecycle(options: ShellLifecycleOptions) {
  const {client, remote, theme, overlay, transcript, notices, notifications, submission, composer} = options;
  let shutdownTask: Promise<void> | undefined;
  let startupUpdateChecked = false;
  let started = false;

  // The router can stop propagation after consuming a key. Flush before it so
  // the received tail and the key's visual change share the next frame.
  options.renderer.keyInput.prependListener('keypress', transcript.flush);
  onCleanup(() => options.renderer.keyInput.off('keypress', transcript.flush));
  createComputed(on(options.terminal, transcript.flush, {defer: true}));

  createEffect(() => {
    if (!options.ready() || startupUpdateChecked || !options.checkForUpdate) return;
    startupUpdateChecked = true;
    const check = options.checkForUpdate;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void check({force: false, signal: abort.signal})
        .then(result => {
          if (!options.isMounted() || options.isClosing() || !result?.updateAvailable) return;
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

  const shutdown = () => {
    shutdownTask ??= (async () => {
      options.setClosing(true);
      for (const abort of options.commands.keys()) abort.abort();
      for (const abort of overlay.tasks.keys()) abort.abort();
      composer.interrupt();
      if (options.detachOnExit) {
        submission.detach();
        if (theme.engine.isPreviewing()) theme.engine.cancelPreview();
        return;
      }
      const operations = [
        submission.shutdown(),
        composer.shutdown(),
        ...options.commands.values(),
        ...overlay.tasks.values(),
      ];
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
    if (!options.isClosing()) void shutdown().finally(() => options.onExit?.());
  };

  onMount(() => {
    if (!remote) onCleanup(installRemotePrompts(client));
    options.registerShutdown?.(shutdown);
    if (options.hostReady) void callClient(client, 'setUserInputAvailable', true).catch(() => {});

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

  onCleanup(() => {
    options.setMounted(false);
    void shutdown();
  });

  if (remote) {
    let lastStream = remote.activeStreamId();
    createEffect(() => {
      options.revision();
      if (!options.ready() || options.isClosing()) return;
      const stream = remote.activeStreamId();
      if (stream && !submission.busy()) submission.attach(stream);
      else if (!stream && lastStream && !submission.busy()) transcript.reset();
      lastStream = stream;
    });
  }

  createEffect(() => {
    if (options.ready() && !started) {
      started = true;
      if (options.initialCommand) void options.command(options.initialCommand);
      else {
        // A launcher may resume before mounting (e.g. --resume with --verify); only a resume sets these fields.
        const snapshot = untrack(options.verification);
        const resumed =
          snapshot.freshness || snapshot.resumedFromMode ? formatResumeVerificationNotice(snapshot) : null;
        if (resumed) {
          options.markResumeDriftNotice(resumed);
          notices.addNotice(resumed);
        }
      }
    }
  });

  createEffect(() => {
    if (options.diffOpen() && options.terminal().columns < 110) {
      options.setDiffOpen(false);
      options.setDiffFocused(false);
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
        options.ready() &&
        !options.isClosing() &&
        !submission.busy() &&
        !options.shellCall() &&
        client.status().activeSessionId === notice.parentSessionId
      )
        void submission.drain();
    },
    reactive: event => {
      if (event.kind === 'idle' && !submission.busy() && !options.shellCall()) options.changed();
    },
  });

  onCleanup(
    client.observeScheduledJobs(event => {
      if (options.isMounted() && (event.type === 'scheduled.completed' || event.type === 'scheduled.failed'))
        notices.addNotice({
          text: `${(event.message ?? event.job.stopReason ?? event.job.status).replace(/^Warning:\s*/i, '')} · ${event.job.id}`,
          severity: event.type === 'scheduled.failed' ? 'warning' : 'success',
        });
    }),
  );

  if (typeof client.observeGoal === 'function')
    onCleanup(
      client.observeGoal(event => {
        if (!options.isMounted()) return;
        options.changed();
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

  const activity = createMemo(() =>
    submission.busy() || composer.busy || options.shellCall()
      ? transcript.items.findLast(item => item.streaming)
      : undefined,
  );
  const activityVisible = createMemo(() => !!activity() && !options.detailDetailed() && !overlay.active);

  createEffect(() => {
    if (!activityVisible()) return;
    options.setActivityActive(true);
    options.setActivityTick(Date.now());
    options.pulseActivity();
    onCleanup(() => {
      options.setActivityActive(false);
      options.stopHeartbeat();
    });
  });

  return {
    shutdown,
    requestExit,
    activity,
  };
}
