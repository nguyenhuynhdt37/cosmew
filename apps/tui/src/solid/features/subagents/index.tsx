/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, For, Show} from 'solid-js';
import {parseMemoryCitations} from '@cosmew/sdk';
import type {SubagentSummaryView, Usage} from '@cosmew/contracts';
import {useClient, useClientEvents} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, Markdown, ResultLine, Text, TextLine, formatElapsed, plural, safeText, useUiTheme} from '../../ui';
import {Truncate} from '../../ui/truncate';

export function tokenTotal(usage: Usage | null): number | undefined {
  return usage?.inputTokens == null && usage?.outputTokens == null
    ? undefined
    : (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
}

export function useSubagents() {
  const client = useClient();
  const [agents, setAgents] = createSignal(client.subagents());
  useClientEvents({
    reactive: () => setAgents(client.subagents()),
    subagent: () => setAgents(client.subagents()),
  });
  return {
    get agents() {
      return agents();
    },
    inspect: (id: string) => client.inspectSubagent(id),
    stop: (id: string) => callClient(client, 'stopSubagent', id),
  };
}

export interface SubagentsProps {
  agents: readonly SubagentSummaryView[];
  width?: number;
  isActive?: boolean;
  maxItems?: number;
  onInspect?: (id: string) => SubagentSummaryView | undefined;
  onOpenTranscript?: (agent: SubagentSummaryView) => void;
}

/** Compact tree; Enter inspects a child, Ctrl+O expands its bounded transcript. */
export function Subagents(props: SubagentsProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const [index, setIndex] = createSignal(0);
  const [openedId, setOpenedId] = createSignal<string>();
  const [expanded, setExpanded] = createSignal(false);

  const selected = () => Math.min(index(), Math.max(0, props.agents.length - 1));
  const active = () => props.agents[selected()];
  const room = () => Math.max(1, props.maxItems ?? 8);
  const start = () => Math.max(0, Math.min(props.agents.length - room(), selected() - Math.floor(room() / 2)));

  const open = () => {
    const current = active();
    if (!current) return;
    const detail = props.onInspect?.(current.id) ?? current;
    setOpenedId(current.id);
    props.onOpenTranscript?.(detail);
  };

  useKeymap(
    {
      previous: () => setIndex(Math.max(0, selected() - 1)),
      next: () => setIndex(Math.min(Math.max(0, props.agents.length - 1), selected() + 1)),
      submit: open,
      expand: () => {
        const current = active();
        if (current) {
          setOpenedId(current.id);
          setExpanded(value => !value);
        }
      },
    },
    {isActive: () => props.isActive ?? false},
  );

  const visibleAgents = createMemo(() => props.agents.slice(start(), start() + room()));
  const detail = createMemo(() => {
    const opened = props.agents.find(agent => agent.id === openedId());
    return opened ? (props.onInspect?.(opened.id) ?? opened) : undefined;
  });
  const memoryFiles = createMemo(() => {
    const d = detail();
    if (!d) return [];
    return [
      ...new Set([
        ...d.steps.flatMap(step => (step.kind === 'text' ? parseMemoryCitations(step.text ?? '').files : [])),
        ...parseMemoryCitations(d.summary ?? '').files,
      ]),
    ];
  });

  return (
    <Show when={props.agents.length > 0}>
      <Box width={props.width} flexDirection="column" minWidth={0}>
        <For each={visibleAgents()}>
          {(agent, at) => {
            const tokens = () => tokenTotal(agent.usage);
            const ended = () => (agent.finishedAt ? Date.parse(agent.finishedAt) : Date.now());
            const seconds = () => Math.max(0, Math.round((ended() - Date.parse(agent.createdAt)) / 1000));
            const current = () => agent.steps.findLast(step => step.status === 'running');
            const detailText = () => {
              const t = tokens();
              const s = seconds();
              return [
                plural(agent.toolCount, 'tool use'),
                ...(t === undefined ? [] : [`${t >= 1000 ? `${(t / 1000).toFixed(1)}k` : t} tokens`]),
                ...(Number.isFinite(s) ? [formatElapsed(s * 1000)] : []),
              ].join(' · ');
            };
            const outcome = () =>
              agent.status === 'running'
                ? `${agent.background ? 'Running in the background' : 'Running…'} (${detailText()})${current()?.toolName ? ` · ${current()!.toolName}` : ''}`
                : agent.status === 'completed'
                  ? `Done (${detailText()})`
                  : agent.status === 'failed'
                    ? `Failed${agent.errorCode ? `: ${agent.errorCode}` : ''} (${detailText()})`
                    : `Stopped (${detailText()})`;
            const picked = () => (props.isActive ?? false) && selected() === start() + at();
            return (
              <Box flexDirection="column" width={props.width} minWidth={0}>
                <Text wrap="wrap">
                  <Text
                    color={
                      picked()
                        ? ui.color('selected')
                        : agent.status === 'failed'
                          ? theme.color('error')
                          : agent.status === 'running'
                            ? theme.color('foregroundMuted')
                            : theme.color('success')
                    }
                  >
                    {picked() ? '❯ ' : '⏺ '}
                  </Text>
                  <Text bold>{safeText(agent.agentType)}</Text>
                  {safeText(`(${agent.description})`)}
                </Text>
                <ResultLine width={props.width}>
                  <Text color={theme.color(agent.status === 'failed' ? 'error' : 'foregroundMuted')} wrap="wrap">
                    {safeText(`${'  '.repeat(Math.min(16, Math.max(0, agent.depth - 1)))}${outcome()}`)}
                  </Text>
                </ResultLine>
              </Box>
            );
          }}
        </For>
        <Show when={props.agents.length > room()}>
          <Text color={theme.color('foregroundMuted')}>
            {`     … +${props.agents.length - room()} other agents · ↑/↓ navigate`}
          </Text>
        </Show>
        <Show
          when={detail()}
          fallback={
            <Show when={props.isActive}>
              <Text dimColor>↑/↓ Select · Enter Open transcript · Ctrl+O Expand</Text>
            </Show>
          }
        >
          {d => (
            <Box flexDirection="column" minWidth={0}>
              <TextLine width={props.width}>{`${d().agentType} · ${d().id} · ${d().status}`}</TextLine>
              <For each={expanded() ? d().steps : d().steps.slice(-8)}>
                {step => (
                  <Show
                    when={step.kind === 'text'}
                    fallback={
                      <Box flexDirection="column">
                        <TextLine
                          width={props.width}
                          color={theme.color(
                            step.status === 'error' || step.status === 'denied' ? 'error' : 'foreground',
                          )}
                        >{`⏺ ${step.toolName ?? 'Tool'}(${step.target ?? ''}) · ${step.status ?? 'unknown'}`}</TextLine>
                        <Truncate
                          text={`  ⎿ ${step.output ?? ''}`}
                          width={props.width}
                          maxLines={4}
                          expanded={expanded()}
                        />
                      </Box>
                    }
                  >
                    <Markdown text={parseMemoryCitations(step.text ?? '').content} width={props.width} />
                  </Show>
                )}
              </For>
              <Show when={d().summary}>
                {summary => <Markdown text={parseMemoryCitations(summary()).content} width={props.width} />}
              </Show>
              <Show when={memoryFiles().length > 0}>
                <TextLine
                  width={props.width}
                  color={theme.color('foregroundMuted')}
                >{`Ký ức đã dùng: ${memoryFiles().join(', ')}`}</TextLine>
              </Show>
              <Text dimColor>{`Ctrl+O ${expanded() ? 'collapse' : 'expand'} child transcript`}</Text>
            </Box>
          )}
        </Show>
      </Box>
    </Show>
  );
}
