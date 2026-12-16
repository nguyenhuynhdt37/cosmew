import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from 'solid-js';
import {basename} from 'node:path';
import type {DisplayMode} from '@cosmew/sdk';
import type {ClientStatus, CosmewClient} from '../../contexts/client';
import type {OverlayRouter} from '../../contexts/overlay';
import type {ThemeValue} from '../../contexts/theme';
import {sessionDisplayCost} from '../../features/usage/logic';
import {selectRecentSessions} from '../../features/welcome/hero/logic';
import {safeText} from '../../ui/primitives/text-line';

function titlePart(text: string, limit: number): string {
  const characters = [
    ...safeText(text)
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
      .trim(),
  ];
  return characters.length <= limit ? characters.join('') : `${characters.slice(0, limit - 1).join('')}…`;
}

export interface ShellTelemetryOptions {
  client: CosmewClient;
  status: Accessor<ClientStatus>;
  revision: Accessor<unknown>;
  theme: ThemeValue;
  overlay: OverlayRouter;
  terminal: Accessor<{columns: number; rows: number}>;
  fullscreen: () => boolean;
  inlineActive?: () => boolean;
  onDisplayModePreferenceChange?: (mode: DisplayMode) => void;
  ready: Accessor<boolean>;
  detailed: Accessor<boolean>;
  transcriptEmpty: () => boolean;
  publishTick?: Accessor<number>;
  requestTranscriptPublish?: () => void;
  extraChromeRows?: () => number;
  setTerminalTitle?: (title: string) => void;
}

export function useShellTelemetry(options: ShellTelemetryOptions) {
  const {client, status, theme, overlay} = options;

  if (options.setTerminalTitle) {
    const workspace = createMemo(() => titlePart(basename(status().workspace), 24));
    const sessionTitle = createMemo(() => titlePart(status().sessionTitle ?? '', 64));
    const attention = createMemo(() => {
      if (status().pendingPermissions > 0) return 'Approval needed';
      options.revision();
      if (client.listPendingQuestions().length > 0) return 'Input needed';
      if (client.pendingPlanApproval()) return 'Plan review needed';
    });
    const terminalTitle = createMemo(() =>
      ['Cosmew', attention(), workspace(), sessionTitle()].filter(Boolean).join(' · '),
    );
    createEffect(() => options.setTerminalTitle?.(terminalTitle()));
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
    // Các lần công bố streaming điều khiển spinner khi có thể. Chỉ luồng im lặng
    // mới cần tự đánh thức, và nó chỉ cập nhật nhãn trạng thái hoạt động.
    heartbeat = setTimeout(pulseActivity, interval);
    heartbeat.unref?.();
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

  if (options.publishTick) {
    createComputed(
      on(
        options.publishTick,
        () => {
          setSessionUsage(untrack(nextUsage));
          pulseActivity();
        },
        {defer: true},
      ),
    );
  }

  if (options.requestTranscriptPublish) {
    const requestPublish = options.requestTranscriptPublish;
    createComputed(
      on(
        nextUsage,
        usage => {
          if (client.isSending()) requestPublish();
          else setSessionUsage(usage);
        },
        {defer: true},
      ),
    );
  }

  const preferences = createMemo(() => {
    options.revision();
    return client.userPreferences();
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
    // Hoãn dựng lại tuỳ chọn transcript khi overlay (vd /config) đang mở để
    // bật/tắt Verbose hay Show turn duration không chặn nhập liệu hộp thoại ở phiên dài.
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
      timer.unref?.();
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

  createEffect(
    on(
      () => preferences().displayMode,
      (next, prev) => {
        if (next && prev && next !== prev) options.onDisplayModePreferenceChange?.(next);
      },
      {defer: true},
    ),
  );

  const showHero = createMemo(
    () => options.fullscreen() && !options.inlineActive?.() && !options.detailed() && options.transcriptEmpty(),
  );
  const heroRows = () =>
    Math.max(
      1,
      options.terminal().rows - 6 - (status().sessionTitle ? 1 : 0) - Math.max(0, options.extraChromeRows?.() ?? 0),
    );
  const heroContext = createMemo(
    () => {
      if ((!showHero() && !options.inlineActive?.()) || !options.ready() || !options.transcriptEmpty()) return;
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
      const read = <T>(report: () => T): T | undefined => {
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
        recentSessions: selectRecentSessions(sessions, activeSessionId, workspace, 6),
        skillCount: read(() => client.skills?.()?.skills.length) ?? 0,
        mcpConnected: servers.filter(server => server.status === 'connected').length,
        mcpTotal: servers.length,
      };
    }),
  );

  return {
    activityTick,
    setActivityTick,
    pulseActivity,
    setActivityActive: (active: boolean) => {
      activityActive = active;
    },
    stopHeartbeat: () => clearTimeout(heartbeat),
    sessionUsage,
    appliedVerbose,
    appliedShowTurnDuration,
    showHero,
    heroRows,
    heroMetadata,
  };
}
