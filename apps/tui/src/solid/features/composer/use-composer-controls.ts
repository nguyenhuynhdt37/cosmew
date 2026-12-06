import {createMemo, createSignal} from 'solid-js';
import {CosmewError} from '@cosmew/contracts';
import {callClient} from '../../hooks/client-call';
import type {ClientStatus, CosmewClient} from '../../contexts/client';
import {sessionTasks} from '../../../core/features/background-tasks/tasks';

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
      options.flash('No background agents are running.');
      return;
    }
    const now = Date.now();
    if (killAt === null || now - killAt > 3000) {
      killAt = now;
      options.flashSlot('Press ctrl+x ctrl+k again to stop background agents', 3000);
      return;
    }
    killAt = null;
    void (async () => {
      let stopped = 0;
      try {
        for (const agent of running) if (await callClient(client, 'stopSubagent', agent.id)) stopped++;
        options.report(`Stopped ${stopped} background agent${stopped === 1 ? '' : 's'}.`);
      } catch {
        options.report('Not implemented: this backend cannot stop subagents.');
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
        options.report('Effort change rejected; current effort kept.'),
      );
    } catch {
      options.report('Effort change rejected; current effort kept.');
    }
    return true;
  };

  const toggleThinking = async () => {
    const currentStatus = options.status();
    const model = currentStatus.activeModel;
    const efforts = model?.reasoningEfforts ?? model?.reasoningOptions?.efforts ?? [];
    if (!efforts.length) {
      options.flashSlot('Active model does not advertise reasoning effort controls.');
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
      options.flashSlot('Active model has no toggleable reasoning effort levels.');
      return;
    }
    try {
      await callClient(client, 'setReasoningEffort', target);
      if (options.isMounted()) options.flashSlot(`Reasoning effort: ${target}`);
    } catch {
      options.report('Effort change rejected; current effort kept.');
    }
  };

  const toggleFastMode = async () => {
    if (options.busy()) {
      options.flashSlot('Wait for the active turn before toggling fast mode.');
      return;
    }
    const currentStatus = options.status();
    const next = !currentStatus.fastMode;
    if (next && !currentStatus.fastModeSupported) {
      options.flashSlot('Fast mode is not supported for the active model.');
      return;
    }
    try {
      await callClient(client, 'setFastMode', next);
      if (options.isMounted()) options.flashSlot(next ? 'Fast mode on (⚡ ~2× speed & usage)' : 'Fast mode off');
    } catch (error) {
      options.report(
        error instanceof CosmewError && error.code === 'UNSUPPORTED'
          ? 'Fast mode is not supported for the active model.'
          : 'Fast mode change rejected.',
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
      return sessionTasks(client, {runningOnly: true});
    },
    [],
    {
      // Output chunks can change the remote task snapshot without changing any composer row.
      equals: (previous, next) =>
        previous.length === next.length &&
        previous.every((task, index) => {
          const updated = next[index]!;
          return task.id === updated.id && task.kind === updated.kind && task.description === updated.description;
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
          options.report(stopped ? 'Stopping task…' : 'Task is not running.');
        })
        .catch(() => options.report('Task could not be stopped.'));
    } catch {
      options.report('Not implemented: this backend cannot stop subagents.');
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
