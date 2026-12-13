import {createMemo, createSignal} from 'solid-js';
import {CosmewError} from '@cosmew/contracts';
import {callClient} from '../../hooks/client-call';
import type {ClientStatus, CosmewClient} from '../../contexts/client';
import {useTranslateText} from '../../contexts/ui-language';
import {detectServerEndpoint, sessionTasks, sortTasksBySection} from '../../../core/features/background-tasks/tasks';

export interface ComposerControlOptions {
  client: CosmewClient;
  status: () => ClientStatus;
  busy: () => boolean;
  isMounted: () => boolean;
  isSearchOpen: () => boolean;
  taskRevision: () => number;
  flash: (message: string, ms?: number) => void;
  flashSlot: (message: string, ms?: number) => void;
  report: (message: string) => void;
  onOpenAgents?: (taskId?: string) => void;
  onOpenBackgroundTasks?: (taskId?: string) => void;
}

export function useComposerControls(options: ComposerControlOptions) {
  const {client} = options;
  const tr = useTranslateText();
  let killAt: number | null = null;
  let lastNonNoneEffort: string | undefined;
  /** Selected running agent of the footer (`← 1 agent · ↓ to manage`), or null when the input has focus. */
  const [footer, setFooter] = createSignal<number | null>(null);

  const bridge = (handler: (() => void) | undefined, feature: string) => {
    if (handler) handler();
    else options.report(`Not implemented: ${feature}.`);
  };

  /** Ctrl+X Ctrl+K: stop every running background subagent; the first press asks, a second within 3 s stops them. */
  const killAgents = () => {
    const running = client.subagents().filter(agent => agent.status === 'running' && agent.background);
    if (!running.length) {
      options.flash(tr('No background agents are running.', 'Không có tác nhân nào chạy nền.'));
      return;
    }
    const now = Date.now();
    if (killAt === null || now - killAt > 3000) {
      killAt = now;
      options.flashSlot(
        tr(
          'Press ctrl+x ctrl+k again to stop background agents',
          'Nhấn ctrl+x ctrl+k lần nữa để dừng các tác nhân chạy nền',
        ),
        3000,
      );
      return;
    }
    killAt = null;
    void (async () => {
      let stopped = 0;
      try {
        for (const agent of running) if (await callClient(client, 'stopSubagent', agent.id)) stopped++;
        options.report(
          tr(
            `Stopped ${stopped} background agent${stopped === 1 ? '' : 's'}.`,
            `Đã dừng ${stopped} tác nhân chạy nền.`,
          ),
        );
      } catch {
        options.report(
          tr('Not implemented: this backend cannot stop subagents.', 'Backend này chưa hỗ trợ dừng tác nhân phụ.'),
        );
      }
    })();
  };

  const cycleEffort = (up: boolean) => {
    const currentStatus = options.status();
    const efforts =
      currentStatus.activeModel?.reasoningEfforts ?? currentStatus.activeModel?.reasoningOptions?.efforts ?? [];
    if (!efforts.length) return false;
    const at = efforts.indexOf(currentStatus.reasoningEffort ?? '');
    const next = Math.max(0, Math.min(efforts.length - 1, at + (up ? 1 : -1)));
    try {
      void callClient(client, 'setReasoningEffort', efforts[next]!).catch(() =>
        options.report(
          tr('Effort change rejected; current effort kept.', 'Không đổi được mức suy luận. Vẫn dùng mức hiện tại.'),
        ),
      );
    } catch {
      options.report(
        tr('Effort change rejected; current effort kept.', 'Không đổi được mức suy luận. Vẫn dùng mức hiện tại.'),
      );
    }
    return true;
  };

  const toggleThinking = async () => {
    const currentStatus = options.status();
    const model = currentStatus.activeModel;
    const efforts = model?.reasoningEfforts ?? model?.reasoningOptions?.efforts ?? [];
    if (!efforts.length) {
      options.flashSlot(
        tr(
          'Active model does not advertise reasoning effort controls.',
          'Mô hình hiện tại không công bố tùy chọn mức suy luận.',
        ),
      );
      return;
    }
    const current = currentStatus.reasoningEffort;
    let target: string | undefined;
    if (efforts.includes('none')) {
      if (current && current !== 'none') {
        lastNonNoneEffort = current;
        target = 'none';
      } else {
        target =
          [lastNonNoneEffort, model?.defaultReasoningEffort, 'medium'].find(
            effort => effort && effort !== 'none' && efforts.includes(effort),
          ) ?? efforts.find(effort => effort !== 'none');
      }
    } else {
      const at = efforts.indexOf(current ?? '');
      target = efforts[(at + 1) % efforts.length]!;
    }
    if (!target) {
      options.flashSlot(
        tr(
          'Active model has no toggleable reasoning effort levels.',
          'Mô hình hiện tại không có mức suy luận có thể chuyển đổi.',
        ),
      );
      return;
    }
    try {
      await callClient(client, 'setReasoningEffort', target);
      if (options.isMounted()) options.flashSlot(`${tr('Reasoning effort', 'Mức suy luận')}: ${target}`);
    } catch {
      options.report(
        tr('Effort change rejected; current effort kept.', 'Không đổi được mức suy luận. Vẫn dùng mức hiện tại.'),
      );
    }
  };

  const toggleFastMode = async () => {
    if (options.busy()) {
      options.flashSlot(
        tr('Wait for the active turn before toggling fast mode.', 'Chờ lượt hiện tại kết thúc rồi đổi chế độ nhanh.'),
      );
      return;
    }
    const currentStatus = options.status();
    const next = !currentStatus.fastMode;
    if (next && !currentStatus.fastModeSupported) {
      options.flashSlot(
        tr('Fast mode is not supported for the active model.', 'Mô hình hiện tại không hỗ trợ chế độ nhanh.'),
      );
      return;
    }
    try {
      await callClient(client, 'setFastMode', next);
      if (options.isMounted())
        options.flashSlot(
          next
            ? tr('Fast mode on (⚡ ~2× speed & usage)', 'Đã bật chế độ nhanh (⚡ tốc độ và mức sử dụng khoảng gấp đôi)')
            : tr('Fast mode off', 'Đã tắt chế độ nhanh'),
        );
    } catch (error) {
      options.report(
        error instanceof CosmewError && error.code === 'UNSUPPORTED'
          ? tr('Fast mode is not supported for the active model.', 'Mô hình hiện tại không hỗ trợ chế độ nhanh.')
          : tr('Fast mode change rejected.', 'Không đổi được chế độ nhanh.'),
      );
    }
  };

  const taskSession = createMemo(() => options.status().activeSessionId);
  const taskToolsEnabled = createMemo(() => options.status().toolsEnabled);
  const activeTasks = createMemo(
    () => {
      options.taskRevision();
      taskSession();
      taskToolsEnabled();
      return sortTasksBySection(sessionTasks(client, {runningOnly: true}));
    },
    [],
    {
      // Output chunks can change the remote task snapshot without changing any composer row.
      equals: (previous, next) =>
        previous.length === next.length &&
        previous.every((task, index) => {
          const updated = next[index]!;
          return (
            task.id === updated.id &&
            task.kind === updated.kind &&
            task.description === updated.description &&
            detectServerEndpoint(task.outputTail)?.url === detectServerEndpoint(updated.outputTail)?.url
          );
        }),
    },
  );
  const runningTasks = () => activeTasks();
  const footerAgent = () => {
    const list = runningTasks();
    const at = footer();
    return at === null || !list.length ? undefined : list[Math.min(at, list.length - 1)];
  };
  /** Footer keys apply only while an agent is selected; otherwise the key falls through to the input. */
  const inFooter = (fn: () => void) => () => {
    if (footer() === null || options.isSearchOpen()) return false;
    if (!runningTasks().length) {
      setFooter(null);
      return false;
    }
    fn();
  };
  const moveFooter = (step: number) => {
    const count = runningTasks().length;
    setFooter(at => ((((at ?? 0) + step) % count) + count) % count);
  };
  const openFooter = () => {
    const selectedTask = footerAgent();
    const handler = selectedTask?.kind === 'shell' ? options.onOpenBackgroundTasks : options.onOpenAgents;
    bridge(handler ? () => handler(selectedTask?.id) : undefined, 'task panel is not connected');
  };
  const closeFooter = inFooter(() => {
    const agent = footerAgent();
    if (!agent) return;
    try {
      const stopping = agent.foreground
        ? callClient(client, 'stopSubagent', agent.id)
        : client.stopBackgroundTask(agent.id);
      void stopping
        .then(stopped => {
          options.report(
            stopped ? tr('Stopping task…', 'Đang dừng tác vụ…') : tr('Task is not running.', 'Tác vụ đang không chạy.'),
          );
        })
        .catch(() => options.report(tr('Task could not be stopped.', 'Không dừng được tác vụ.')));
    } catch {
      options.report(
        tr('Not implemented: this backend cannot stop subagents.', 'Backend này chưa hỗ trợ dừng tác nhân phụ.'),
      );
    }
  });

  return {
    bridge,
    killAgents,
    cycleEffort,
    toggleThinking,
    toggleFastMode,
    footer,
    setFooter,
    activeTasks,
    runningTasks,
    footerAgent,
    inFooter,
    moveFooter,
    openFooter,
    closeFooter,
  };
}
