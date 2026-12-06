/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import type {AgentTypeView, SubagentSummaryView} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, ListPicker, Text, TextLine} from '../../ui';
import {
  Dialog,
  PickerDialog,
  useDialogSize,
  useDialogRefresh,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';
import {agentStatusGlyph, agentStatusTone, childRow, formatElapsed, typeRow} from '../../../core/features/agents/logic';
import {AgentConversation} from '../background-tasks/conversation';
import {sessionTasks, type VisibleTask} from '../../../core/features/background-tasks/tasks';

export {transcriptLines, typeRow, childRow, formatDuration, tokenTotal} from '../../../core/features/agents/logic';

function subagentToVisibleTask(child: SubagentSummaryView): VisibleTask {
  return {
    id: child.id,
    kind: 'agent',
    foreground: !child.background,
    description: child.description,
    status:
      child.status === 'completed'
        ? 'done'
        : child.status === 'failed'
          ? 'failed'
          : child.status === 'running'
            ? 'running'
            : 'stopped',
    startedAt: child.createdAt,
    outputTail: (child.summary || child.steps.map(step => step.text ?? step.output ?? '').join('\n')).slice(-8192),
    ...(child.status === 'interrupted' ? {interrupted: true} : {}),
  };
}

export function AgentsDialog(
  props: DialogProps & {
    embedded?: boolean;
    onSubflowChange?: (locked: boolean) => void;
    onFullscreenChange?: (active: boolean) => void;
  },
) {
  const client = useClient();
  const theme = useTheme();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [cachedChild, setCachedChild] = createSignal<SubagentSummaryView | undefined>(undefined);
  const [inspectedType, setInspectedType] = createSignal<AgentTypeView | null>(null);
  const [transcript, setTranscript] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());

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
    const id = selected();
    if (!id) return undefined;
    const listed = children().find(c => c.id === id);
    const live = listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
    if (live) return live;
    const cached = cachedChild();
    return cached?.id === id ? cached : undefined;
  });

  createEffect(() => {
    const id = selected();
    if (!id) {
      setCachedChild(undefined);
      return;
    }
    const listed = children().find(c => c.id === id);
    const live = listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
    if (live) setCachedChild(live);
  });

  const visibleTask = createMemo(() => {
    const c = child();
    if (!c) return undefined;
    return sessionTasks(client).find(item => item.id === c.id) ?? subagentToVisibleTask(c);
  });

  const siblingIndex = createMemo(() => {
    const id = selected();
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
      setSelected(next.id);
    }
  };

  createKeybindings(
    {
      Footer: {
        'footer:previous': () => switchSibling(-1),
        'footer:next': () => switchSibling(1),
      },
    },
    {isActive: () => Boolean(child() && !transcript() && !inspectedType() && children().length > 1)},
  );

  createEffect(() => {
    props.onSubflowChange?.(Boolean(selected() || inspectedType() || transcript()));
    props.onFullscreenChange?.(Boolean(child() && transcript() && visibleTask()));
  });

  const rootItems = () => [
    ...children().map(c => {
      const elapsed = formatElapsed(c.createdAt, c.finishedAt, now());
      const tone = agentStatusTone(c.status);
      return {
        id: c.id,
        label: `${agentStatusGlyph(c.status)} ${c.status} · ${c.description}`,
        labelTone: tone,
        dim: tone === 'dim',
        description: `${c.agentType} · ${c.id.slice(0, 8)}${elapsed ? ` · ${elapsed}` : ''}`,
        group: 'Child runs',
      };
    }),
    ...report().types.map(t => ({
      id: `type:${t.name}`,
      label: t.name,
      description: `${t.source === 'builtin' ? 'Built-in' : t.source} · ${t.description}`,
      keywords: typeRow(t),
      group: 'Types',
    })),
  ];

  const onRootSelect = (item: {id: string}) => {
    if (item.id.startsWith('type:')) {
      const type = report().types.find(t => `type:${t.name}` === item.id);
      if (type) setInspectedType(type);
      else task.setMessage('Agent type no longer available.');
    } else setSelected(item.id);
  };

  const rootContent = () => (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Show when={!children().length}>
        <TextLine>No child agents in this session.</TextLine>
        <TextLine>Ask Cosmew to delegate a task.</TextLine>
      </Show>
      <For each={[...report().errors, ...report().warnings]}>
        {d => <TextLine color={theme.color('warning')}>{d.code}</TextLine>}
      </For>
      <ListPicker
        items={rootItems()}
        onSelect={onRootSelect}
        hint={
          size.width < 64 ? 'Enter details · r refresh · Esc close' : 'Enter details · r refresh · / filter · Esc close'
        }
        visibleRows={size.visibleRows}
        onTextKey={(key, query) => {
          if (key === 'r' && !query) {
            refresh();
            return true;
          }
          return false;
        }}
      />
    </Box>
  );

  return (
    <Switch
      fallback={
        <Show when={!props.embedded} fallback={rootContent()}>
          <Dialog title="Agents" width={size.width} visibleRows={size.visibleRows} message={task.message()}>
            {rootContent()}
          </Dialog>
        </Show>
      }
    >
      <Match when={transcript() && (!child() || !visibleTask())}>
        <PickerDialog
          title="Agent transcript"
          width={size.width}
          visibleRows={2}
          filterable={false}
          items={[{id: 'back', label: 'Back to agent details'}]}
          onSelect={() => setTranscript(false)}
          onCancel={() => setTranscript(false)}
          hint="Enter or Esc back"
        >
          <TextLine color={theme.color('warning')}>
            {!client.toolsEnabled()
              ? 'Transcript unavailable: tools are disabled for the current model.'
              : 'Transcript unavailable: this child agent run is no longer available.'}
          </TextLine>
        </PickerDialog>
      </Match>
      <Match when={child() && transcript() && visibleTask() ? {child: child()!, task: visibleTask()!} : undefined}>
        {data => (
          <Show when={data().child.id} keyed>
            {_id => (
              <AgentConversation
                task={data().task}
                fallbackChild={data().child}
                width={size.width}
                onBack={() => {
                  setTranscript(false);
                }}
                onSwitch={children().length > 1 ? switchSibling : undefined}
                agentPosition={
                  children().length > 0 && siblingIndex() >= 0
                    ? `${siblingIndex() + 1}/${children().length}`
                    : undefined
                }
                message={task.message()}
                onStop={() => {
                  if (data().child.status !== 'running') return;
                  void task.run(async () => {
                    task.setMessage(
                      (await callClient(client, 'stopSubagent', data().child.id))
                        ? 'Stopping agent…'
                        : 'Agent is not running.',
                    );
                    refresh();
                  });
                }}
              />
            )}
          </Show>
        )}
      </Match>
      <Match when={inspectedType()}>
        {type => (
          <PickerDialog
            title={`Agent type · ${type().name}`}
            width={size.width}
            visibleRows={2}
            filterable={false}
            items={[{id: 'back', label: 'Back to agents'}]}
            onSelect={() => setInspectedType(null)}
            onCancel={() => setInspectedType(null)}
            hint="Enter or Esc back to agents"
          >
            <TextLine>{`Source: ${type().source === 'builtin' ? 'Built-in' : type().source}`}</TextLine>
            <TextLine>{`Tools: ${type().tools ? type().tools!.join(', ') || 'none' : 'all tools'}`}</TextLine>
            <TextLine>{type().description}</TextLine>
          </PickerDialog>
        )}
      </Match>
      <Match when={child()}>
        {c => {
          const colorKey = () => {
            const currentTone = agentStatusTone(c().status);
            return currentTone === 'dim' ? ('foregroundMuted' as const) : currentTone;
          };
          return (
            <PickerDialog
              title={`Agent · ${c().id}`}
              width={size.width}
              visibleRows={3}
              message={task.message()}
              hint={
                children().length > 1 && siblingIndex() >= 0
                  ? `←/→ sibling (${siblingIndex() + 1}/${children().length}) · Enter select · Esc back`
                  : 'Enter select · Esc back'
              }
              items={[
                {id: 'transcript', label: 'View transcript'},
                {id: 'stop', label: 'Stop agent', disabled: c().status !== 'running'},
                {id: 'back', label: 'Back to agents'},
              ]}
              onCancel={() => setSelected(null)}
              onSelect={item => {
                if (item.id === 'back') setSelected(null);
                else if (item.id === 'transcript') setTranscript(true);
                else
                  void task.run(async () => {
                    task.setMessage(
                      (await callClient(client, 'stopSubagent', c().id)) ? 'Stopping agent…' : 'Agent is not running.',
                    );
                    refresh();
                  });
              }}
            >
              <Text wrap="wrap">
                <Text color={theme.color(colorKey())}>{`${agentStatusGlyph(c().status)} `}</Text>
                {childRow(c(), false, now())}
              </Text>
            </PickerDialog>
          );
        }}
      </Match>
    </Switch>
  );
}
