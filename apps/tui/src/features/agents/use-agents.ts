import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import type {SubagentSummaryView} from '@cosmew/contracts';
import {callClient} from '../../platform/client-call';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {safeText} from '../../ui/primitives/text-line';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice, OpenDialogTabItem} from '../../ui/dialog/open-dialog';
import {useDialogRefresh, useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import {sessionTasks} from '../background-tasks/tasks';
import {buildOverviewLine, buildRootDetailLines, buildRootOptions, subagentToVisibleTask} from './presentation';
import type {AgentsDialogProps, AgentStudioTab, RootOptionValue} from './types';

export function useAgents(props: AgentsDialogProps) {
  const client = useClient();
  const overlay = useOverlay();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);

  const [tab, setTab] = createSignal<AgentStudioTab>('all');
  const [selectedRunId, setSelectedRunId] = createSignal<string | null>(null);
  const [cachedChild, setCachedChild] = createSignal<SubagentSummaryView | undefined>(undefined);
  const [inspectedTypeName, setInspectedTypeName] = createSignal<string | null>(null);
  const [inspectingRunSummary, setInspectingRunSummary] = createSignal(false);
  const [transcript, setTranscript] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  const [highlightedRoot, setHighlightedRoot] = createSignal<OpenDialogSelectOption<RootOptionValue> | undefined>();

  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const report = createMemo(() => {
    revision();
    return client.agentTypes();
  });

  const children = createMemo(() => {
    revision();
    return client.subagents();
  });

  const hasRunning = createMemo(() => children().some(c => c.status === 'running'));

  createEffect(() => {
    if (!hasRunning()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    (timer as {unref?: () => void}).unref?.();
    onCleanup(() => clearInterval(timer));
  });

  const child = createMemo(() => {
    const id = selectedRunId();
    if (!id) return undefined;
    const listed = children().find(c => c.id === id);
    const live = listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
    if (live) return live;
    const cached = cachedChild();
    return cached?.id === id ? cached : undefined;
  });

  createEffect(() => {
    const id = selectedRunId();
    if (!id) {
      setCachedChild(undefined);
      return;
    }
    const listed = children().find(c => c.id === id);
    const live = listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
    if (live) setCachedChild(live);
  });

  const inspectedType = createMemo(() => {
    const name = inspectedTypeName();
    return name ? report().types.find(t => t.name === name) : undefined;
  });

  const visibleTask = createMemo(() => {
    const c = child();
    if (!c) return undefined;
    return sessionTasks(client).find(item => item.id === c.id) ?? subagentToVisibleTask(c);
  });

  const siblingIndex = createMemo(() => {
    const id = selectedRunId();
    if (!id) return -1;
    return children().findIndex(c => c.id === id);
  });

  const switchSibling = (delta: number) => {
    const list = children();
    if (list.length < 2) return;
    const currentIdx = Math.max(0, siblingIndex());
    const next = list[(currentIdx + delta + list.length) % list.length];
    if (next) {
      task.setMessage('');
      setSelectedRunId(next.id);
    }
  };

  createKeybindings(
    {
      Footer: {
        'footer:previous': () => {
          switchSibling(-1);
        },
        'footer:next': () => {
          switchSibling(1);
        },
      },
    },
    {isActive: () => Boolean(child() && !transcript() && !inspectedType() && children().length > 1)},
  );

  createEffect(() => {
    props.onSubflowChange?.(Boolean(selectedRunId() || inspectedType() || transcript() || inspectingRunSummary()));
    props.onFullscreenChange?.(Boolean(child() && transcript() && visibleTask()));
  });

  const returnToRoot = () => {
    setSelectedRunId(null);
    setInspectedTypeName(null);
    setInspectingRunSummary(false);
    setTranscript(false);
  };

  const stopRun = (run: SubagentSummaryView) => {
    if (run.status !== 'running') return;
    void task.run(async () => {
      task.setMessage((await callClient(client, 'stopSubagent', run.id)) ? 'Stopping agent…' : 'Agent is not running.');
      refresh();
    });
  };

  const agentTabs = createMemo<readonly OpenDialogTabItem<AgentStudioTab>[]>(() => {
    const runs = children();
    const types = report().types;
    return [
      {id: 'all', label: 'All', count: runs.length + types.length},
      {id: 'runs', label: 'Runs', count: runs.length},
      {id: 'types', label: 'Agent Types', compactLabel: 'Types', count: types.length},
    ];
  });

  const overviewLine = createMemo(() => buildOverviewLine(children(), report().types));

  const rootOptions = createMemo<OpenDialogSelectOption<RootOptionValue>[]>(() =>
    buildRootOptions(tab(), children(), report().types, now()),
  );

  const rootKeybinds = createMemo<readonly OpenDialogSelectKeybind<RootOptionValue>[]>(() => [
    {
      id: 'transcript',
      chord: 'ctrl+t',
      title: 'transcript',
      keybindLabel: 'ctrl+t',
      placement: 'primary',
      hidden: active => active?.value.kind !== 'run',
      onTrigger: active => {
        if (active?.value.kind === 'run') {
          setSelectedRunId(active.value.run.id);
          setInspectingRunSummary(false);
          setTranscript(true);
        }
      },
    },
    {
      id: 'stop',
      chord: 'ctrl+x',
      title: 'stop',
      keybindLabel: 'ctrl+x',
      tone: 'error',
      placement: 'primary',
      hidden: active => active?.value.kind !== 'run' || active.value.run.status !== 'running',
      onTrigger: active => {
        if (active?.value.kind === 'run' && active.value.run.status === 'running') {
          stopRun(active.value.run);
        }
      },
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: 'refresh',
      keybindLabel: 'ctrl+r',
      placement: 'secondary',
      onTrigger: refresh,
    },
  ]);

  const rootNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    revision();
    if (task.message()) {
      return {text: task.message(), tone: 'info'};
    }
    const active = highlightedRoot()?.value;
    if (active?.kind === 'run' && active.run.status === 'failed') {
      const code = active.run.errorCode ? ` (${safeText(active.run.errorCode)})` : '';
      return {
        text: `⚠ Agent failed${code} — press ctrl+t to inspect transcript`,
        tone: 'error',
      };
    }
    if (!client.toolsEnabled()) {
      return {
        text: '⚠ Tools disabled for current model — subagents cannot run or accept messages',
        tone: 'warning',
      };
    }
    const errors = report().errors;
    if (errors.length > 0) {
      return {
        text: `⚠ ${errors.length} agent definition ${errors.length === 1 ? 'error' : 'errors'}: ${errors.map(e => e.code).join(', ')}`,
        tone: 'error',
      };
    }
    const warnings = report().warnings;
    if (warnings.length > 0) {
      return {
        text: `⚠ ${warnings.map(w => w.code).join(', ')}`,
        tone: 'warning',
      };
    }
    return undefined;
  });

  const rootDetailLines = (active: OpenDialogSelectOption<RootOptionValue> | undefined): readonly string[] =>
    buildRootDetailLines(active, {
      tab: tab(),
      overviewLine: overviewLine(),
      childrenCount: children().length,
      inspectSubagent: id => client.inspectSubagent(id),
    });

  const selectRootOption = (opt: OpenDialogSelectOption<RootOptionValue>) => {
    if (opt.value.kind === 'run') {
      setSelectedRunId(opt.value.run.id);
      setInspectingRunSummary(false);
    } else {
      setInspectedTypeName(opt.value.type.name);
    }
  };

  return {
    client,
    task,
    size,
    tab,
    setTab,
    selectedRunId,
    inspectedType,
    inspectingRunSummary,
    setInspectingRunSummary,
    transcript,
    setTranscript,
    now,
    report,
    children,
    child,
    visibleTask,
    siblingIndex,
    switchSibling,
    closeDialog,
    returnToRoot,
    stopRun,
    agentTabs,
    rootOptions,
    rootKeybinds,
    rootNotice,
    rootDetailLines,
    setHighlightedRoot,
    selectRootOption,
  };
}
