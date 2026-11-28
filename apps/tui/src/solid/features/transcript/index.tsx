/** @jsxImportSource @opentui/solid */
import {createContext, createMemo, createSignal, createEffect, onCleanup, useContext} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {Renderable} from '@opentui/core';
import {isFileChangeTool, type ToolCall, type ToolResult} from '@cosmew/contracts';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useKeymap} from '../../contexts/keymap';
import {keyLabels} from '../../../ink/hooks/keymap/keymap';
import {keymapStore} from '../../../ink/hooks/keymap/store';
import {useTheme} from '../../contexts/theme';
import {
  Markdown,
  CodeBlock,
  ResultLine,
  Spinner,
  TextLine,
  Box,
  Text,
  emphasizeDigits,
  formatElapsed,
  safeText,
  turnVerb,
  wrapRuns,
  stringCells,
} from '../../ui';
import {WindowedRows, rowWithin} from './windowed-rows';
import {useUiTheme} from '../../ui/ui-theme';
import {TodoItems, ContextBlockView} from './embedded';
import {ToolDiff} from '../diff';
import {changeReceipt} from '../../../ink/features/diff/logic';
import {Notices} from '../notices';
import {toolDisplay, transcriptWindow, type TranscriptItem as Item} from '../../../ink/features/transcript/logic';
import {
  activityIds,
  liveTail,
  formatClock,
  promptRuns,
  isUserShell,
  previewToolLines,
  itemPresentation,
} from '../../../ink/features/transcript/presentation';
import {todosFromInput} from '../../../ink/features/plan';
import {ActivityNavigation, ActivityRow} from './activity';
import {segmentTools} from '../../../ink/features/transcript/summary';
import {TRANSCRIPT_ITEM_GAP} from '../../../ink/features/transcript/viewport-logic';
import {DETAILED_RECENT_LIMIT, visibleWindow} from '../../../ink/features/transcript/show-all';
export const SearchAnchors = createContext<Map<string, Renderable> | null>(null);
export const PromptAnchors = createContext<Map<string, Renderable> | null>(null);
export {rowWithin};
export {activityIds, liveTail, formatClock};
export * from '../../../ink/features/transcript/logic';
export * from '../../../ink/features/transcript/summary';
export type TranscriptItem = Item;
export * from './use-transcript';
export function useDetailedTranscript(initial = false) {
  const [detailed, setDetailed] = createSignal(initial);
  return {
    get detailed() {
      return detailed();
    },
    setDetailed,
    toggleDetailed: () => setDetailed(value => !value),
  };
}
export function ToolDot(props: {status: ReturnType<typeof toolDisplay>['status']; animate?: boolean}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const [pulse, setPulse] = createSignal(false);
  createEffect(() => {
    if (props.status !== 'running' || props.animate === false || !theme.animate) return;
    const timer = setInterval(() => setPulse(value => !value), 500);
    onCleanup(() => clearInterval(timer));
  });
  return (
    <Text
      color={
        props.status === 'ok'
          ? ui.color('toolSuccess')
          : theme.color(props.status === 'error' || props.status === 'denied' ? 'error' : 'foregroundMuted')
      }
    >
      {props.status === 'running' && props.animate !== false && theme.animate && pulse() ? '  ' : '⏺ '}
    </Text>
  );
}
const MAX_USER_ROWS = 200;
/** Preserve the command name and inline code styling through line wrapping. */
export interface UserMessageProps {
  text: string;
  width?: number;
  /** Dim text for a message that is still queued. */
  queued?: boolean;
}
/** `❯ text` on the user-message background, full row width, continuation rows indented 2. */
export function UserMessage(props: UserMessageProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const view = createMemo(() => {
    const {text, width = 80, queued = false} = props;

    const bg = ui.color('userMessage');
    const foreground = theme.color(queued ? 'foregroundMuted' : 'foreground');
    const tint = {command: ui.color('command'), code: theme.color('markdownCode')};
    const lines = wrapRuns(promptRuns(safeText(text)), Math.max(1, width - 2));
    const shown = lines.slice(0, MAX_USER_ROWS);
    return (
      <Box flexDirection="column" width={width} minWidth={0}>
        {shown.map((line, index) => {
          const used = line.reduce((total, run) => total + stringCells(run.text), 0);
          return (
            <Text backgroundColor={bg}>
              <Text color={ui.color('dim')}>{index === 0 ? '❯ ' : '  '}</Text>
              {line.map(run => (
                <Text color={run.style ? tint[run.style] : foreground}>{run.text}</Text>
              ))}
              {' '.repeat(Math.max(0, width - 2 - used))}
            </Text>
          );
        })}
        {lines.length > shown.length ? (
          <Text color={ui.color('dim')}>{`… +${lines.length - shown.length} lines`}</Text>
        ) : null}
      </Box>
    );
  });
  return <>{view()}</>;
}

function Emphasis({line, color}: {line: string; color?: string}) {
  const wrote = /^Wrote (\d+) (lines?) to (.+)$/.exec(line);
  if (wrote)
    return (
      <Text color={color}>
        Wrote <Text bold>{wrote[1]}</Text> {wrote[2]} to <Text bold>{wrote[3]}</Text>
      </Text>
    );
  const numbered = /^(Added|Removed)\b/.test(line) || /^[^:]+: (Added|Removed)\b/.test(line);
  return (
    <Text color={color}>
      {numbered ? emphasizeDigits(line).map(part => <Text bold={part.bold}>{part.text}</Text>) : line}
    </Text>
  );
}
/** A merged summary line: `  Ran 1 shell command · 1 failed`, dim, numbers bold. */
function SummaryLine({text, width, focused, hint}: {text: string; width?: number; focused?: boolean; hint?: string}) {
  const ui = useUiTheme();
  return (
    <Box width={width} minWidth={0}>
      <Text color={ui.color('dim')} wrap="wrap">
        {focused ? '› ' : '  '}
        {emphasizeDigits(safeText(text)).map(part => (
          <Text bold={part.bold}>{part.text}</Text>
        ))}
        {hint ? ` ${hint}` : ''}
      </Text>
    </Box>
  );
}
interface ToolEntryProps {
  call: ToolCall;
  result?: ToolResult;
  streaming: boolean;
  streamed?: string;
  expanded: boolean;
  width: number;
  animate: boolean;
  itemId: string;
  activityId: string;
  focusedId?: string;
  expandHint?: string;
  fullOutput?: boolean;
}
/** One tool, as `⏺ Name(argument)` with `  ⎿  ` result lines (Update/Write with their diff). */
function ToolEntry(props: ToolEntryProps) {
  const ui = useUiTheme();
  const {color} = useTheme();
  const navigation = useContext(ActivityNavigation);
  const view = createMemo(() => {
    const {
      call,
      result,
      streaming,
      streamed,
      expanded,
      width,
      animate,
      itemId,
      activityId,
      focusedId,
      expandHint,
      fullOutput,
    } = props;

    const display = toolDisplay(call, result, streaming, expanded, streamed);
    const outputId = `${activityId}:output`;
    const {head, tail, missing} = expanded
      ? previewToolLines(display.lines, display.status === 'running')
      : {head: display.lines, tail: [], missing: 0};
    const failed = display.status === 'error' || display.status === 'denied';
    const shell = call.name === 'exec_command' || call.name === 'write_stdin';
    const fileChange = isFileChangeTool(call.name);
    const applied = fileChange && (result?.status === 'ok' || result?.code === 'PARTIAL_APPLY');
    const pending = fileChange && !result && streaming;
    const paren = display.title.indexOf('(');
    const name = paren < 0 ? display.title : display.title.slice(0, paren);
    const argument = paren < 0 ? '' : display.title.slice(paren);
    const plain = fileChange || display.title.startsWith('Answered');
    const title = (
      <Text wrap="wrap">
        {focusedId === activityId ? '› ' : ''}
        <ToolDot status={display.status} animate={animate} />
        <Text bold color={shell ? ui.color('bashMode') : color('syntaxFunction')}>
          {safeText(name)}
        </Text>
        {argument ? <Text color={shell ? ui.color('command') : ui.color('path')}>{safeText(argument)}</Text> : null}
        {expandHint ? <Text dimColor> {expandHint}</Text> : null}
      </Text>
    );
    const paintLines = (lines: string[]) =>
      lines.map(line => (
        <Emphasis
          line={safeText(line)}
          color={
            failed && (display.status === 'denied' || !shell || line.startsWith('Error:'))
              ? color('error')
              : plain
                ? undefined
                : color('foregroundMuted')
          }
        />
      ));
    const command = call.name === 'exec_command' ? (call.input as {cmd?: unknown} | null)?.cmd : undefined;
    const diffLimit = 48;
    const longDiff =
      expanded &&
      fileChange &&
      applied &&
      changeReceipt(result).changes.some(change => change.diff.split('\n', diffLimit + 1).length > diffLimit);
    const outputLabel = (
      <Text dimColor>
        {focusedId === outputId ? '› ' : ''}
        {fullOutput
          ? '(click to hide full output)'
          : missing
            ? `… +${missing} lines${navigation ? ' (click for full output)' : ''}`
            : '(click for full diff)'}
      </Text>
    );
    const outputControl = navigation ? (
      <ActivityRow id={outputId} itemId={itemId} width={Math.max(1, width - 5)}>
        {outputLabel}
      </ActivityRow>
    ) : (
      outputLabel
    );
    return (
      <Box flexDirection="column" width={width} minWidth={0}>
        {expandHint ? (
          <ActivityRow id={activityId} itemId={itemId} width={width}>
            {title}
          </ActivityRow>
        ) : (
          title
        )}
        {pending ? null : (
          <ResultLine width={width}>
            {expanded && typeof command === 'string' && command.includes('\n') ? (
              <CodeBlock code={command} language="bash" label={false} width={Math.max(1, width - 5)} />
            ) : null}
            {call.name === 'update_plan' && result?.status === 'ok' ? (
              <TodoItems items={todosFromInput(call.input)} width={Math.max(1, width - 5)} />
            ) : fullOutput ? (
              <>
                {outputControl}
                <WindowedOutput
                  lines={display.lines}
                  width={Math.max(1, width - 5)}
                  color={color(failed ? 'error' : 'foregroundMuted')}
                />
              </>
            ) : (
              <>
                {paintLines(head)}
                {missing || longDiff ? outputControl : null}
                {paintLines(tail)}
              </>
            )}
            {applied ? (
              <ToolDiff
                result={result}
                expanded={fullOutput}
                maxLines={expanded ? diffLimit : undefined}
                width={Math.max(1, width - 5)}
              />
            ) : null}
            {result?.attachments?.map(attachment => (
              <TextLine width={Math.max(1, width - 5)}>{`[${attachment.mime}] ${attachment.name}`}</TextLine>
            ))}
          </ResultLine>
        )}
      </Box>
    );
  });
  return <>{view()}</>;
}

/** Expanded output keeps its full logical height and mounts only rows near the terminal viewport. */
function WindowedOutput({lines, width, color}: {lines: string[]; width: number; color?: string}) {
  const rows = lines.flatMap(line => {
    const safe = safeText(line);
    return stringCells(safe) <= width
      ? [safe || ' ']
      : wrapRuns([{text: safe}], width).map(row => row.map(run => run.text).join('') || ' ');
  });
  return (
    <WindowedRows count={rows.length}>
      {(first, end) => <Text color={color}>{rows.slice(first, end).join('\n')}</Text>}
    </WindowedRows>
  );
}
export interface TranscriptItemProps {
  item: Item;
  width?: number;
  focusedId?: string;
  expandedIds?: ReadonlySet<string>;
  animate?: boolean;
  /** Overrides the streaming tail with the host's live-row budget. */
  liveRows?: number;
  showSpinner?: boolean;
  /** Ctrl+O: every tool as `⏺ Bash(cmd)` with its full result, reasoning open and a `<time> <model>` header per answer. */
  detailed?: boolean;
  showTurnDuration?: boolean;
  /** Model name for the detailed header when the item does not carry one. */
  searchMatch?: {id: string; start: number; end: number; text: string};
  model?: string;
  /** Clock formatter for `done 11:00 PM` and the detailed header; injectable for tests. */
  formatTime?: (ms: number) => string;
}
export function TranscriptItem(props: TranscriptItemProps) {
  const ui = useUiTheme();
  const {color} = useTheme();
  const navigation = useContext(ActivityNavigation);
  const anchors = useContext(PromptAnchors);
  const searchAnchors = useContext(SearchAnchors);
  const view = createMemo(() => {
    const {
      item,
      width = 80,
      focusedId,
      expandedIds = new Set(),
      animate = true,
      liveRows: liveRowBudget,
      showSpinner = true,
      detailed = false,
      showTurnDuration = true,
      model,
      formatTime = formatClock,
      searchMatch,
    } = props;

    const expansionHint = navigation?.expandHint;
    const rows = useTerminalSize()().rows;
    const liveRows = liveRowBudget ?? Math.max(8, (rows || 24) - 12);
    const bodyWidth = Math.max(1, width - 2);
    const {detailedBlocks, normalBlocks, files, calls, results, postHooks} = itemPresentation(item);
    const label = item.model ?? model;
    const entries: {key: string; node: JSX.Element; attached?: boolean}[] = [];
    if (item.role === 'user') {
      entries.push({key: 'user', node: <UserMessage text={item.content} width={width} />});
      // A finished slash command: its `⎿` result sits directly under the `❯ /command` line (spec 7).
      if (item.notices?.length)
        entries.push({
          key: 'notices',
          attached: true,
          node: <Notices notices={item.notices.map((text, at) => ({id: `${at}`, text}))} width={width} />,
        });
      if (item.context)
        entries.push({key: 'context', attached: true, node: <ContextBlockView block={item.context} width={width} />});
    } else if (item.role !== 'assistant')
      entries.push({key: 'other', node: <TextLine width={width}>{item.content}</TextLine>});
    else {
      for (const block of detailed ? detailedBlocks : normalBlocks) {
        if (block.kind === 'text') {
          const stamp = [block.at !== undefined ? formatTime(block.at) : '', label ?? ''].filter(Boolean).join(' ');
          if (detailed && stamp)
            entries.push({
              key: `stamp:${block.index}`,
              node: (
                <Box width={width} justifyContent="flex-end" paddingRight={1}>
                  <Text color={ui.color('dim')}>{safeText(stamp)}</Text>
                </Box>
              ),
            });
          entries.push({
            key: `text:${block.index}`,
            attached: detailed && !!stamp,
            node: (
              <Box minWidth={0}>
                <Text color={color('markdownHeading')}>⏺ </Text>
                <Markdown
                  text={item.streaming ? liveTail(block.text, liveRows, bodyWidth) : block.text}
                  width={bodyWidth}
                />
              </Box>
            ),
          });
        } else if (block.kind === 'hook') {
          entries.push({
            key: `hook:${block.index}`,
            attached: true,
            node: (
              <ResultLine width={width}>
                <Text color={ui.color('dim')}>{safeText(`${block.name} says: ${block.text}`)}</Text>
              </ResultLine>
            ),
          });
        } else if (block.kind === 'reasoning') {
          const id = `${item.id}:reasoning:${block.index}`;
          const open = detailed || expandedIds.has(id);
          const title = (
            <Text italic color={ui.color('thinking')}>
              {focusedId === id ? '› ' : ''}✻ Thinking… {open ? '▾' : '▸'}
              {!detailed && expansionHint
                ? open
                  ? ' (click to collapse)'
                  : ` ${expansionHint}`
                : focusedId === id
                  ? ' (Ctrl+O)'
                  : ''}
            </Text>
          );
          entries.push({
            key: id,
            node: (
              <Box flexDirection="column" minWidth={0}>
                {navigation && !detailed ? (
                  <ActivityRow id={id} itemId={item.id} width={width}>
                    {title}
                  </ActivityRow>
                ) : (
                  title
                )}
                {open ? (
                  <Box paddingLeft={Math.max(0, Math.min(2, width - 1))} minWidth={0}>
                    <Markdown
                      text={item.streaming ? liveTail(block.text, liveRows, bodyWidth) : block.text}
                      width={bodyWidth}
                      tone="thinking"
                    />
                  </Box>
                ) : null}
              </Box>
            ),
          });
        } else {
          const toolId = (callId: string) => `${item.id}:tool:${callId}`;
          const segments = segmentTools(block.callIds, {
            calls,
            results,
            live: !!item.streaming,
            isolated: callId => detailed || isUserShell(callId) || (!navigation && expandedIds.has(toolId(callId))),
          });
          const tool = (callId: string, expanded: boolean, standalone: boolean) => {
            const id = toolId(callId);
            return (
              <ToolEntry
                itemId={item.id}
                activityId={id}
                call={calls.get(callId)!}
                result={results.get(callId)}
                streaming={!!item.streaming}
                streamed={item.toolOutput?.[callId]}
                expanded={expanded}
                fullOutput={expanded && expandedIds.has(`${id}:output`)}
                expandHint={
                  standalone && navigation && !detailed && !isUserShell(callId)
                    ? expanded
                      ? '(click to collapse)'
                      : expansionHint
                    : undefined
                }
                focusedId={focusedId === id || focusedId === `${id}:output` ? focusedId : undefined}
                width={width}
                animate={animate}
              />
            );
          };
          segments.forEach(segment => {
            if (segment.kind === 'summary') {
              const id = toolId(segment.callIds[0]!);
              const open = !!navigation && expandedIds.has(id);
              const title = (
                <SummaryLine
                  text={segment.text}
                  width={navigation ? undefined : width}
                  focused={focusedId === id && !!navigation}
                  hint={open ? '(click to collapse)' : expansionHint}
                />
              );
              entries.push({
                key: id,
                node: navigation ? (
                  <Box flexDirection="column">
                    <ActivityRow id={id} itemId={item.id} width={width}>
                      {title}
                    </ActivityRow>
                    {open ? segment.callIds.map(callId => tool(callId, true, false)) : null}
                  </Box>
                ) : (
                  title
                ),
              });
            } else
              entries.push({
                key: toolId(segment.callId),
                node: tool(
                  segment.callId,
                  detailed || isUserShell(segment.callId) || expandedIds.has(toolId(segment.callId)),
                  true,
                ),
              });
          });
        }
      }
      if (detailed && postHooks)
        entries.push({
          key: 'hook-count',
          attached: true,
          node: (
            <ResultLine width={width}>
              <Text color={ui.color('dim')}>{`${postHooks} PostToolUse hooks ran`}</Text>
            </ResultLine>
          ),
        });
      if (files.length)
        entries.push({
          key: 'memory',
          node: (
            <TextLine width={width} color={color('foregroundMuted')}>{`Ký ức đã dùng: ${files.join(', ')}`}</TextLine>
          ),
        });
      if (item.interrupted)
        entries.push({
          key: 'interrupted',
          attached: true,
          node: (
            <ResultLine width={width}>
              <Text color={ui.color('dim')}>Interrupted · What should Cosmew do instead?</Text>
            </ResultLine>
          ),
        });
      if (item.streaming && showSpinner)
        entries.push({
          key: 'spinner',
          node: (
            <Spinner
              seed={item.startedAt ?? item.id}
              startedAt={item.startedAt}
              tokens={item.usage?.outputTokens ?? undefined}
              animate={animate}
            />
          ),
        });
      if (item.errorText)
        entries.push({
          key: 'error',
          node: (
            <TextLine width={width} color={color('error')}>
              {item.errorText}
            </TextLine>
          ),
        });
      if (item.notices?.length)
        entries.push({
          key: 'notices',
          node: <Notices notices={item.notices.map((text, at) => ({id: `${at}`, text}))} width={width} />,
        });
      if (
        showTurnDuration &&
        !item.streaming &&
        !item.interrupted &&
        !item.errorText &&
        item.durationMs !== undefined &&
        item.finishedAt
      ) {
        const verb = turnVerb(item.startedAt ?? item.id).past;
        entries.push({
          key: 'done',
          node: (
            <Text color={ui.color('dim')} wrap="wrap">
              {`✻ ${verb} for ${formatElapsed(item.durationMs)} · done ${formatTime(item.finishedAt)}`}
            </Text>
          ),
        });
      }
    }
    let registeredAnchor: Renderable | null = null;
    return (
      <Box
        width={width}
        minWidth={0}
        flexDirection="column"
        marginBottom={TRANSCRIPT_ITEM_GAP}
        ref={
          anchors || searchAnchors
            ? (el: Renderable | null) => {
                if (el) {
                  registeredAnchor = el;
                  if (item.role === 'user') anchors?.set(item.id, el);
                  searchAnchors?.set(item.id, el);
                  onCleanup(() => {
                    if (anchors?.get(item.id) === el) anchors.delete(item.id);
                    if (searchAnchors?.get(item.id) === el) searchAnchors.delete(item.id);
                  });
                } else {
                  if (anchors?.get(item.id) === registeredAnchor) anchors?.delete(item.id);
                  if (searchAnchors?.get(item.id) === registeredAnchor) searchAnchors?.delete(item.id);
                }
              }
            : undefined
        }
      >
        {searchMatch?.id === item.id ? (
          <Text>
            {searchMatch.text.slice(0, searchMatch.start)}
            <Text inverse color={ui.color('accent')}>
              {searchMatch.text.slice(searchMatch.start, searchMatch.end)}
            </Text>
            {searchMatch.text.slice(searchMatch.end)}
          </Text>
        ) : (
          entries.map((entry, index) => (
            <Box width={width} minWidth={0} flexDirection="column" marginTop={index && !entry.attached ? 1 : 0}>
              {entry.node}
            </Box>
          ))
        )}
      </Box>
    );
  });
  return <>{view()}</>;
}

export interface TranscriptProps {
  items: readonly Item[];
  width?: number;
  isActive?: boolean;
  liveItems?: number;
  /** Change on session/reset; Static is append-only. */
  historyKey?: string;
  focusedId?: string;
  onFocusChange?: (id: string) => void;
  expandedByItem?: ReadonlyMap<string, ReadonlySet<string>>;
  animate?: boolean;
  /** Explicit bounded history inspection: 0 = newest page, disables Static. */
  historyOffset?: number;
  /**
   * Render every passed item in the live tree. IntegratedShell owns the single Static
   * transcript and passes only its live items here, so this path must not archive them.
   */
  bounded?: boolean;
  liveRows?: number;
  showSpinner?: boolean;
  /** Ctrl+O detailed transcript (see `useDetailedTranscript`). */
  detailed?: boolean;
  showTurnDuration?: boolean;
  showAll?: boolean;
  /** Virtual history owns its window and disables the legacy show-all window (B4/B7). */
  virtualScroll?: boolean;
  searchMatch?: {id: string; start: number; end: number; text: string};
  model?: string;
  formatTime?: (ms: number) => string;
}
/** Native history is retained by the scroll viewport; settled rows are never printed to stdout. */
export function Transcript(props: TranscriptProps) {
  const terminal = useTerminalSize();
  const [localFocus, setFocus] = createSignal<string>();
  const [expandedIds, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [keymap, setKeymap] = createSignal(keymapStore.get());
  onCleanup(keymapStore.subscribe(() => setKeymap(keymapStore.get())));
  const live = () => {
    if (props.historyOffset === undefined) return transcriptWindow(props.items, props.liveItems ?? 8).live;
    const end = Math.max(0, props.items.length - Math.max(0, props.historyOffset));
    return props.items.slice(Math.max(0, end - Math.max(1, props.liveItems ?? 8)), end);
  };
  const ids = () => (props.isActive ? live().flatMap(activityIds) : []);
  const selected = () =>
    props.focusedId ?? (localFocus() && ids().includes(localFocus()!) ? localFocus() : ids().at(-1));
  const focus = (delta: number) => {
    const all = ids();
    if (!all.length) return;
    const id = all[(Math.max(0, all.indexOf(selected() ?? '')) + delta + all.length) % all.length]!;
    setFocus(id);
    props.onFocusChange?.(id);
  };
  useKeymap(
    {
      previous: () => focus(-1),
      next: () => focus(1),
      expand: () => {
        const id = selected();
        if (!id) return;
        setExpanded(previous => {
          const next = new Set(previous);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      },
    },
    {isActive: () => !!props.isActive},
  );
  const view = createMemo(() => {
    const width = Math.max(1, props.width ?? terminal().columns);
    const recent = visibleWindow(props.items, props.showAll || props.virtualScroll || false);
    const shown = props.detailed ? recent.items : props.historyOffset !== undefined ? live() : props.items;
    const previousCount =
      props.detailed && !props.virtualScroll ? Math.max(0, props.items.length - DETAILED_RECENT_LIMIT) : 0;
    const key = keyLabels(keymap(), 'Transcript', 'transcript:toggleShowAll')[0] ?? 'unbound';
    return (
      <Box width={width} minWidth={0} flexDirection="column">
        {previousCount > 0 ? (
          <Text dimColor wrap="truncate-end">
            {key === 'ctrl+e' ? 'Ctrl+E' : key} to {props.showAll ? 'hide' : 'show'} <Text bold>{previousCount}</Text>{' '}
            previous messages
          </Text>
        ) : null}
        {props.historyOffset !== undefined ? (
          <Text dimColor>
            History · {live().length} of {props.items.length} messages
          </Text>
        ) : null}
        {shown.map(item => (
          <TranscriptItem
            item={item}
            width={width}
            focusedId={selected()?.startsWith(`${item.id}:`) ? selected() : undefined}
            expandedIds={props.expandedByItem ? props.expandedByItem.get(item.id) : expandedIds()}
            liveRows={props.liveRows}
            showSpinner={props.showSpinner}
            animate={props.animate}
            detailed={props.detailed}
            showTurnDuration={props.showTurnDuration}
            searchMatch={props.searchMatch?.id === item.id ? props.searchMatch : undefined}
            model={props.model}
            formatTime={props.formatTime}
          />
        ))}
      </Box>
    );
  });
  return <>{view()}</>;
}
