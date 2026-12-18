import {createComputed, createEffect, createMemo, on, onCleanup, onMount, type Accessor} from 'solid-js';
import type {CliRenderer} from '@opentui/core';
import type {RemoteCosmewClient} from '@cosmew/sdk';
import {useClientEvents} from '../../contexts/client';
import {installRemotePrompts} from '../../contexts/remote-prompts';
import {TaskNotifications} from '../../features/background-tasks/notifications';
import {DIFF_PANEL_RESIZE_MESSAGE} from '../../features/diff/logic';
import type {useTranscript} from '../../features/transcript/use-transcript';
import {keymapStore} from '../../keymap/store';
import {callClient} from '../../platform/client-call';
import type {
  ShellCore,
  ShellDiffController,
  ShellRuntimeFlags,
  SolidShellProps,
  UpdateBannerController,
} from '../types';
import type {ShellSession} from './use-shell-session';
import type {useShellTelemetry} from './use-shell-telemetry';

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

export interface ShellLifecycleOptions {
  core: ShellCore;
  props: SolidShellProps;
  renderer: CliRenderer;
  remote?: RemoteCosmewClient;
  hostReady: boolean;
  revision: Accessor<unknown>;
  notifications: TaskNotifications;
  transcript: ReturnType<typeof useTranscript>;
  session: ShellSession;
  shellDiff: ShellDiffController;
  telemetry: ReturnType<typeof useShellTelemetry>;
  updateBanner: UpdateBannerController;
  flags: ShellRuntimeFlags;
}

export function useShellLifecycle(options: ShellLifecycleOptions) {
  const {core, props, remote, transcript, notifications, session, shellDiff, telemetry, updateBanner, flags} = options;
  const {client, theme, overlay, notices, terminal, ready, detail} = core;
  const {submission, composer, shellCommands, inlineShell, sideQuestion} = session;
  let shutdownTask: Promise<void> | undefined;
  let startupUpdateChecked = false;
  let started = false;

  // Router có thể chặn lan truyền sau khi tiêu thụ phím. Xả trước router để
  // phần đuôi vừa nhận và thay đổi giao diện của phím hiển thị cùng khung hình kế tiếp.
  options.renderer.keyInput.prependListener('keypress', transcript.flush);
  onCleanup(() => options.renderer.keyInput.off('keypress', transcript.flush));
  createComputed(on(terminal, transcript.flush, {defer: true}));

  createEffect(() => {
    if (!ready() || startupUpdateChecked || !props.checkForUpdate) return;
    startupUpdateChecked = true;
    const check = props.checkForUpdate;
    const abort = new AbortController();
    const delayMs = props.updateCheckDelayMs ?? 1500;
    const timer = setTimeout(() => {
      void check({force: false, signal: abort.signal})
        .then(result => {
          if (!flags.mounted || flags.closing) return;
          updateBanner.applyUpdateCheckResult(result, false);
        })
        .catch(() => {});
    }, delayMs);
    timer.unref?.();
    onCleanup(() => {
      clearTimeout(timer);
      abort.abort();
    });
  });

  const shutdown = () => {
    shutdownTask ??= (async () => {
      flags.closing = true;
      sideQuestion.dismiss();
      for (const abort of shellCommands.commands.keys()) abort.abort();
      for (const abort of overlay.tasks.keys()) abort.abort();
      composer.interrupt();
      if (props.detachOnExit) {
        submission.detach();
        if (theme.engine.isPreviewing()) theme.engine.cancelPreview();
        return;
      }
      const operations = [
        submission.shutdown(),
        composer.shutdown(),
        ...shellCommands.commands.values(),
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
    if (!flags.closing) void shutdown().finally(() => props.onExit?.());
  };

  onMount(() => {
    if (!remote) onCleanup(installRemotePrompts(client));
    props.registerShutdown?.(shutdown);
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
    flags.mounted = false;
    void shutdown();
  });

  if (remote) {
    let lastStream = remote.activeStreamId();
    createEffect(() => {
      options.revision();
      if (!ready() || flags.closing) return;
      const stream = remote.activeStreamId();
      if (stream && !submission.busy()) submission.attach(stream);
      else if (!stream && lastStream && !submission.busy()) transcript.reset();
      lastStream = stream;
    });
  }

  createEffect(() => {
    if (ready() && !started) {
      started = true;
      if (props.initialCommand) void shellCommands.command(props.initialCommand);
    }
  });

  createEffect(() => {
    if (shellDiff.diffOpen() && terminal().columns < 110) {
      shellDiff.close();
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
        !flags.closing &&
        !submission.busy() &&
        !inlineShell.shellCall() &&
        client.status().activeSessionId === notice.parentSessionId
      )
        void submission.drain();
    },
    reactive: event => {
      if (event.kind === 'idle' && !submission.busy() && !inlineShell.shellCall()) session.changed();
    },
  });

  onCleanup(
    client.observeScheduledJobs(event => {
      if (flags.mounted && (event.type === 'scheduled.completed' || event.type === 'scheduled.failed'))
        notices.addNotice({
          text: `${(event.message ?? event.job.stopReason ?? event.job.status).replace(/^Warning:\s*/i, '')} · ${event.job.id}`,
          severity: event.type === 'scheduled.failed' ? 'warning' : 'success',
        });
    }),
  );

  if (typeof client.observeGoal === 'function')
    onCleanup(
      client.observeGoal(event => {
        if (!flags.mounted) return;
        session.changed();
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
    submission.busy() || composer.busy || inlineShell.shellCall()
      ? transcript.items.findLast(item => item.streaming)
      : undefined,
  );
  const activityVisible = createMemo(() => !!activity() && !detail.detailed && !overlay.active);

  createEffect(() => {
    if (!activityVisible()) return;
    telemetry.setActivityActive(true);
    telemetry.setActivityTick(Date.now());
    telemetry.pulseActivity();
    onCleanup(() => {
      telemetry.setActivityActive(false);
      telemetry.stopHeartbeat();
    });
  });

  return {
    shutdown,
    requestExit,
    activity,
  };
}
