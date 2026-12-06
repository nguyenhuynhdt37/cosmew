/** @jsxImportSource @opentui/solid */
import {useWorkspaceReportClient} from '../../hooks/workspace-report';
import {createEffect, createSignal, For, Show} from 'solid-js';
import {useClient, useStatus} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useTerminalSize} from '../../contexts/terminal-size';
import {Box, SectionHeader, Text, useUiTheme} from '../../ui';
import {textRoles} from '../../ui/design';
import {SettingsDialog} from '../settings';
import {
  CONTEXT_GLYPH,
  contextBlock,
  contextTokens,
  formatTokenOptimizationSummary,
  reportRows,
  type ContextBlock,
  type ContextCellKind,
} from '../../../core/features/usage/logic';
import type {ReportKind} from '../../../core/features/usage/types';

export {
  reportRows,
  compactTokens,
  contextDisplay,
  limitRows,
  contextBlock,
  contextText,
} from '../../../core/features/usage/logic';
export type {ReportKind} from '../../../core/features/usage/types';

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

  const terminal = useTerminalSize();
  const width = () => props.width ?? terminal().columns;
  const narrow = () => width() < 76;
  const compactLegend = () => width() < 92;
  const used = () =>
    props.block.categories
      .filter(item => item.kind === 'messages' || item.kind === 'instructions')
      .reduce((sum, item) => sum + item.tokens, 0);
  const usedPercent = () =>
    props.block.limitTokens ? Math.round((used() / props.block.limitTokens) * 1000) / 10 : null;
  const summaryLine = () => {
    const usedText = `Used ~${contextTokens(used())}`;
    if (!props.block.limitTokens) {
      return narrow() ? `${usedText} · Window: not reported` : `Context window: ${usedText} · Not reported`;
    }
    const ratio = `${usedText} / ${contextTokens(props.block.limitTokens)} tokens (${usedPercent()}%)`;
    return narrow() ? ratio : `Context window: ${ratio}`;
  };
  const labels = () => ({
    instructions: 'Instructions',
    messages:
      props.block.categories.find(item => item.kind === 'messages')?.label === 'Messages'
        ? 'Messages'
        : 'Messages / tools',
    free: 'Free space',
    buffer: 'Autocompact buffer',
  });
  const sources = () =>
    `MCP: ${props.block.mcpNote.replace(/^└ (?:User )?/, '')} · ${props.block.agents} agents · ${props.block.skills} ${props.block.skills === 1 ? 'skill' : 'skills'}`;
  return (
    <Box flexDirection="column" paddingLeft={2} width={props.width}>
      <SectionHeader title="Context · estimated usage" />
      <Text bold={textRoles.subtitle.bold} color={theme.color(textRoles.body.token)} wrap="truncate-end">
        {summaryLine()}
      </Text>
      <Show
        when={!narrow()}
        fallback={
          <For each={props.block.categories}>
            {item => (
              <Text color={cellColor(item.kind)} wrap="truncate-end">
                {`${CONTEXT_GLYPH[item.kind]} ${labels()[item.kind]}: ${contextTokens(item.tokens)} (${item.percent}%)`}
              </Text>
            )}
          </For>
        }
      >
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
            const gap = () => (compactLegend() ? '  ' : '   ');
            return (
              <Text wrap="truncate-end">
                <For each={runs()}>{run => <Text color={cellColor(run.kind)}>{run.text}</Text>}</For>
                <Show when={side() === 'header'}>
                  <Text color={theme.color(textRoles.meta.token)}>{`${gap()}Estimated usage by category`}</Text>
                </Show>
                <Show when={side() && side() !== 'header' ? (side() as ContextBlock['categories'][number]) : undefined}>
                  {item => {
                    const name = compactLegend() ? labels()[item().kind] : item().label;
                    const unit = compactLegend() ? '' : ' tokens';
                    return (
                      <Text>{`${gap()}${CONTEXT_GLYPH[item().kind]} ${name}: ${contextTokens(item().tokens)}${unit} (${item().percent}%)`}</Text>
                    );
                  }}
                </Show>
              </Text>
            );
          }}
        </For>
      </Show>
      <Text color={muted()} wrap="truncate-end">
        {sources()}
      </Text>
      <Show when={props.block.tokenOptimization}>
        {opt => (
          <Text
            color={
              opt().verdict === 'over-optimized'
                ? theme.color('warning')
                : opt().verdict === 'watch'
                  ? theme.color('info')
                  : muted()
            }
            wrap="truncate-end"
          >
            {`Optimization: ${formatTokenOptimizationSummary(opt())}`}
          </Text>
        )}
      </Show>
      <Text color={muted()} wrap="truncate-end">
        {narrow()
          ? props.block.note.startsWith('System prompt')
            ? 'System/tools excluded from estimate'
            : 'Provider framing excluded from estimate'
          : props.block.note}
      </Text>
    </Box>
  );
}
