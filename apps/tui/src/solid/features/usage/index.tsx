/** @jsxImportSource @opentui/solid */
import {useWorkspaceReportClient} from '../../hooks/workspace-report';
import {createEffect, createSignal, For, Show} from 'solid-js';
import {useClient, useStatus} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, Text, useUiTheme} from '../../ui';
import {SettingsDialog} from '../settings';
import {
  CONTEXT_GLYPH,
  contextBlock,
  contextTokens,
  reportRows,
  type ContextBlock,
  type ContextCellKind,
  type ReportKind,
} from './logic';

export {reportRows, compactTokens, contextDisplay, limitRows, contextBlock, contextText} from './logic';
export type {ReportKind} from './logic';

export function useUsage(options: {kind?: ReportKind; draft?: string; onClose(): void; isActive?: boolean}) {
  const client = useClient();
  const reportClient = useWorkspaceReportClient();
  const status = useStatus();
  const kind = () => options.kind ?? 'usage';
  const draft = () => options.draft ?? '';
  const [details, setDetails] = createSignal(false);
  const [offset, setOffset] = createSignal(0);

  createEffect(() => {
    const currentKind = kind();
    setOffset(0);
    setDetails(false);
    if (currentKind === 'status' && client.toolsEnabled()) void client.refreshWorkspaceDiff().catch(() => {});
  });

  // Settings owns Status/Usage keys; only /context scrolls here.
  const own = () => (options.isActive ?? true) && kind() === 'context';
  useKeymap(
    {
      previous: () => setOffset(n => Math.max(0, n - 1)),
      next: () => setOffset(n => n + 1),
      submit: () => options.onClose(),
    },
    {isActive: own},
  );
  createKeybindings(
    {},
    {
      isActive: own,
      onKey: (input, key) => {
        if (key.ctrl || key.meta || key.eventType === 'release') return;
        if (input.toLowerCase() === 'd' || (kind() === 'status' && (key.tab || key.leftArrow || key.rightArrow))) {
          setDetails(v => !v);
          setOffset(0);
          return true;
        }
        if (key.pageDown) {
          setOffset(n => n + 8);
          return true;
        }
        if (key.pageUp) {
          setOffset(n => Math.max(0, n - 8));
          return true;
        }
      },
    },
  );

  return {
    get kind() {
      return kind();
    },
    /** Plain report rows (headless callers, tests); computed on demand, the panels draw their own views. */
    get rows() {
      status();
      return reportRows(reportClient, kind(), draft(), details());
    },
    get details() {
      return details();
    },
    get offset() {
      return offset();
    },
  };
}

export interface UsageProps {
  state: ReturnType<typeof useUsage>;
  width?: number;
  visibleRows?: number;
}

export function Usage(props: UsageProps) {
  const client = useClient();
  return (
    <Show
      when={props.state.kind === 'context'}
      fallback={<SettingsDialog width={props.width} initialTab={props.state.kind === 'status' ? 'Status' : 'Usage'} />}
    >
      <ContextBlockView block={contextBlock(client)} width={props.width} />
    </Show>
  );
}

/** The `/context` grid and legend; also drawn inside the transcript, as Claude Code does. */
export function ContextBlockView(props: {block: ContextBlock; width?: number}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const cellColor = (kind: ContextCellKind) =>
    kind === 'free' || kind === 'buffer' ? muted() : kind === 'instructions' ? theme.color('info') : ui.color('rule');

  return (
    <Box flexDirection="column" paddingLeft={5} width={props.width}>
      <For each={props.block.rows}>
        {(row, at) => {
          const side = () => (at() === 0 ? undefined : at() === 1 ? 'header' : props.block.categories[at() - 2]);
          const runs = () =>
            row.reduce<{kind: ContextCellKind; text: string}[]>((acc, kind, i) => {
              const glyph = `${CONTEXT_GLYPH[kind]}${i < row.length - 1 ? ' ' : ''}`;
              const last = acc.at(-1);
              if (last?.kind === kind) last.text += glyph;
              else acc.push({kind, text: glyph});
              return acc;
            }, []);
          return (
            <Text wrap="truncate-end">
              <For each={runs()}>{run => <Text color={cellColor(run.kind)}>{run.text}</Text>}</For>
              <Show when={side() === 'header'}>
                <Text>{'   Estimated usage by category'}</Text>
              </Show>
              <Show when={side() && side() !== 'header' ? (side() as ContextBlock['categories'][number]) : undefined}>
                {item => (
                  <Text>
                    {'   '}
                    <Text color={cellColor(item().kind)}>{CONTEXT_GLYPH[item().kind]}</Text>
                    {` ${item().label}: `}
                    <Text color={muted()}>{`${contextTokens(item().tokens)} tokens (${item().percent}%)`}</Text>
                  </Text>
                )}
              </Show>
            </Text>
          );
        }}
      </For>
      <Text> </Text>
      <Text>
        <Text bold>Context window:</Text>
        {`  ${props.block.limitTokens ? `${contextTokens(props.block.limitTokens)} tokens` : 'Not reported'}`}
      </Text>
      <Text> </Text>
      <Text>
        <Text bold>MCP tools</Text>
        <Text color={muted()}> · /mcp</Text>
      </Text>
      <Text color={muted()}>{props.block.mcpNote}</Text>
      <Text> </Text>
      <Text>
        <Text bold>Custom agents</Text>
        <Text color={muted()}> · .cosmew/agents/</Text>
      </Text>
      <Text color={muted()}>{`└ ${props.block.agents} agents`}</Text>
      <Text> </Text>
      <Text>
        <Text bold>Skills</Text>
        <Text color={muted()}> · /skills</Text>
      </Text>
      <Text color={muted()}>{`└ ${props.block.skills} skills`}</Text>
      <Text> </Text>
      <Text color={muted()}>{props.block.note}</Text>
    </Box>
  );
}
