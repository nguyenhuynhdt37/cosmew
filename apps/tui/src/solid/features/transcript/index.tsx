/** @jsxImportSource @opentui/solid */
import {
  createContext,
  createMemo,
  createSignal,
  createEffect,
  onCleanup,
  untrack,
  useContext,
  For,
  Show,
} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {Renderable} from '@opentui/core';
import {isFileChangeTool, type ToolCall, type ToolResult} from '@cosmew/contracts';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useKeymap} from '../../contexts/keymap';
import {keyLabels} from '../../../core/hooks/keymap/keymap';
import {keymapStore} from '../../../core/hooks/keymap/store';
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
  graphemes,
  safeText,
  turnVerb,
  wrapRuns,
  stringCells,
} from '../../ui';
import {statusRoles, textRoles} from '../../ui/design';
import {WindowedRows, rowWithin, ScrollCoordinates} from './windowed-rows';
import {useUiTheme} from '../../ui/ui-theme';
import {TodoItems, ContextBlockView} from './embedded';
import {NEW_FILE_PREVIEW_ROWS, ToolDiff, UPDATE_PREVIEW_ROWS} from '../diff';
import {changeReceipt} from '../../../core/features/diff/logic';
import {Notices} from '../notices';
import {
  toolDetailSections,
  taskNotificationSummary,
  toolDisplay,
  transcriptParts,
  type TranscriptItem as Item,
} from '../../../core/features/transcript/logic';
import {
  activityIds,
  liveTail,
  formatClock,
  promptRuns,
  isUserShell,
  previewToolLines,
  itemPresentation,
} from '../../../core/features/transcript/presentation';
import {todosFromInput} from '../../../core/features/plan/logic';
import {ActivityNavigation, ActivityRow} from './activity';
import {segmentTools} from '../../../core/features/transcript/summary';
import {TRANSCRIPT_ITEM_GAP} from '../../../core/features/transcript/viewport-logic';
import {DETAILED_RECENT_LIMIT} from '../../../core/features/transcript/show-all';
import {createTranscriptItems} from './item-store';
import type {TranscriptTailSource} from './use-transcript';
export const TranscriptComputations = createContext<((phase: string, id: string) => void) | undefined>(undefined);
export const SearchAnchors = createContext<Map<string, Renderable> | null>(null);
export const TranscriptMeasurements = createContext<{enabled: () => boolean; measure: (id: string) => void}>();
export const PromptAnchors = createContext<Map<string, Renderable> | null>(null);
export {rowWithin};
export {activityIds, liveTail, formatClock};
export * from '../../../core/features/transcript/logic';
export * from '../../../core/features/transcript/summary';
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
/** A merged summary line: `  Ran 1 shell command · 1 failed`, dim, numbers bold, failures in error role. */
function SummaryLine({text, width, focused, hint}: {text: string; width?: number; focused?: boolean; hint?: string}) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const clean = safeText(text);
  const split = /^(.*?)( · \d+ failed)$/.exec(clean);
  const main = split ? split[1]! : clean;
  const failed = split ? split[2]! : '';
  return (
    <Box width={width} minWidth={0}>
      <Text color={ui.color('dim')} wrap="wrap">
        {focused ? '› ' : '  '}
        {emphasizeDigits(main).map(part => (
          <Text bold={part.bold}>{part.text}</Text>
        ))}
        {failed ? (
          <Text color={color(statusRoles.error)}>
            {emphasizeDigits(failed).map(part => (
              <Text bold={part.bold}>{part.text}</Text>
            ))}
          </Text>
        ) : null}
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
  interactive?: boolean;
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
      interactive,
      fullOutput,
    } = props;

    const display = toolDisplay(call, result, streaming, expanded, streamed);
    const detail = expanded ? toolDetailSections(call, result, streaming, streamed) : undefined;
    const bodyLines = detail ? detail.outputLines : display.lines;
    const outputId = `${activityId}:output`;
    const {head, tail, missing} = expanded
      ? previewToolLines(bodyLines, display.status === 'running')
      : {head: bodyLines, tail: [], missing: 0};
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
        {expandHint ? <Text color={color(textRoles.hint.token)}> {expandHint}</Text> : null}
      </Text>
    );
    const paintLines = (lines: string[]) =>
      lines.map(line => (
        <Emphasis
          line={safeText(line)}
          color={
            failed && (display.status === 'denied' || !shell || line.startsWith('Error:'))
              ? color(statusRoles.error)
              : plain
                ? undefined
                : color(textRoles.meta.token)
          }
        />
      ));
    const innerWidth = Math.max(1, width - 5);
    const diffLimit = 48;
    const longDiff =
      expanded &&
      fileChange &&
      applied &&
      changeReceipt(result).changes.some(change => change.diff.split('\n', diffLimit + 1).length > diffLimit);
    const outputLabel = (
      <Text color={color(textRoles.hint.token)}>
        {focusedId === outputId ? '› ' : ''}
        {fullOutput
          ? '(click to hide full output)'
          : missing
            ? `… +${missing} lines${navigation ? ' (click for full output)' : ''}`
            : '(click for full diff)'}
      </Text>
    );
    const outputControl = navigation ? (
      <ActivityRow id={outputId} itemId={itemId} width={innerWidth}>
        {outputLabel}
      </ActivityRow>
    ) : (
      outputLabel
    );
    return (
      <Box flexDirection="column" width={width} minWidth={0}>
        {expandHint || interactive ? (
          <ActivityRow id={activityId} itemId={itemId} width={width}>
            {title}
          </ActivityRow>
        ) : (
          title
        )}
        {pending ? null : (
          <ResultLine width={width}>
            {detail?.command ? (
              detail.command.includes('\n') ? (
                <CodeBlock code={detail.command} language="bash" label={false} width={innerWidth} />
              ) : (
                <Text wrap="wrap">
                  <Text color={color(textRoles.meta.token)}>Command: </Text>
                  <Text color={ui.color('command')}>{safeText(detail.command)}</Text>
                </Text>
              )
            ) : null}
            {detail?.cwd ? (
              <Text wrap="wrap">
                <Text color={color(textRoles.meta.token)}>Cwd: </Text>
                <Text color={ui.color('path')}>{safeText(detail.cwd)}</Text>
              </Text>
            ) : null}
            {detail && (detail.exitLabel || detail.duration) ? (
              <Text wrap="wrap">
                {detail.exitLabel ? (
                  <Text
                    bold={detail.exitError}
                    color={color(detail.exitError ? statusRoles.error : statusRoles.success)}
                  >
                    {safeText(detail.exitLabel)}
                  </Text>
                ) : null}
                {detail.exitLabel && detail.duration ? <Text color={color(textRoles.meta.token)}> · </Text> : null}
                {detail.duration ? <Text color={color(textRoles.meta.token)}>{safeText(detail.duration)}</Text> : null}
              </Text>
            ) : null}
            {detail?.notes.map(note => (
              <Text wrap="wrap" color={color(failed ? statusRoles.error : textRoles.meta.token)}>
                {safeText(note)}
              </Text>
            ))}
            {detail?.outputHeading ? (
              <Text color={color(textRoles.meta.token)}>{safeText(detail.outputHeading)}</Text>
            ) : null}
            {call.name === 'update_plan' && result?.status === 'ok' ? (
              <TodoItems items={todosFromInput(call.input)} width={innerWidth} />
            ) : fullOutput ? (
              <>
                {outputControl}
                <WindowedOutput
                  lines={bodyLines}
                  width={innerWidth}
                  color={color(
                    failed && (!shell || display.status === 'denied') ? statusRoles.error : textRoles.meta.token,
                  )}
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
                width={innerWidth}
              />
            ) : null}
            {result?.attachments?.map(attachment => (
              <TextLine width={innerWidth}>{`[${attachment.mime}] ${attachment.name}`}</TextLine>
            ))}
          </ResultLine>
        )}
      </Box>
    );
  });
  return <>{view()}</>;
}

/** Expanded output keeps its full logical height and mounts only rows near the terminal viewport. */
function WindowedOutput(props: {lines: string[]; width: number; color?: string}) {
  const rows = createMemo(() =>
    props.lines.flatMap(line => {
      const safe = safeText(line);
      return stringCells(safe) <= props.width
        ? [safe || ' ']
        : wrapRuns([{text: safe}], props.width).map(row => row.map(run => run.text).join('') || ' ');
    }),
  );
  return (
    <WindowedRows
      count={rows().length}
      render={(first, end) => <Text color={props.color}>{rows().slice(first(), end()).join('\n')}</Text>}
    />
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
  tailStream?: TranscriptTailSource;
  /** Ctrl+O: every tool as `⏺ Bash(cmd)` with its full result, reasoning open and a `<time> <model>` header per answer. */
  detailed?: boolean;
  verbose?: boolean;
  showTurnDuration?: boolean;
  /** Model name for the detailed header when the item does not carry one. */
  searchMatch?: {id: string; start: number; end: number; text: string};
  model?: string;
  /** Clock formatter for `done 11:00 PM` and the detailed header; injectable for tests. */
  formatTime?: (ms: number) => string;
}
function TranscriptTools(props: {
  item: Item;
  block: {callIds: string[]};
  width: number;
  detailed: boolean;
  verbose: boolean;
  expandedIds: ReadonlySet<string>;
  focusedId?: string;
  animate: boolean;
}) {
  const navigation = useContext(ActivityNavigation);
  const source = createMemo(() => ({item: props.item, block: props.block}), undefined, {
    equals: (a, b) => {
      const same = <T,>(left: readonly T[] = [], right: readonly T[] = []) =>
        left.length === right.length && left.every((value, at) => value === right[at]);
      const left = a.item.toolOutput ?? {},
        right = b.item.toolOutput ?? {};
      return (
        a.item.id === b.item.id &&
        a.item.streaming === b.item.streaming &&
        same(a.block.callIds, b.block.callIds) &&
        same(a.item.toolCalls, b.item.toolCalls) &&
        same(a.item.toolResults, b.item.toolResults) &&
        Object.keys(left).length === Object.keys(right).length &&
        Object.entries(left).every(([key, value]) => right[key] === value)
      );
    },
  });
  const settings = createMemo(
    () => ({
      width: props.width,
      detailed: props.detailed,
      verbose: props.verbose,
      expandedIds: props.expandedIds,
      focusedId: props.focusedId,
      animate: props.animate,
    }),
    undefined,
    {
      equals: (a, b) =>
        a.width === b.width &&
        a.detailed === b.detailed &&
        a.verbose === b.verbose &&
        a.expandedIds === b.expandedIds &&
        a.focusedId === b.focusedId &&
        a.animate === b.animate,
    },
  );
  const view = createMemo(() => {
    const {item, block} = source();
    const {width, detailed, verbose, expandedIds, focusedId, animate} = settings();
    const expandTools = detailed || verbose;
    const {calls, results} = itemPresentation(item);
    const short = width < 60;
    const expansionHint = short ? (navigation?.compactExpandHint ?? navigation?.expandHint) : navigation?.expandHint;
    const collapseHint = short ? '(collapse)' : '(click to collapse)';
    const entries: {key: string; node: JSX.Element}[] = [];
    const toolId = (callId: string) => `${item.id}:tool:${callId}`;
    const segments = segmentTools(block.callIds, {
      calls,
      results,
      live: !!item.streaming,
      isolated: callId => expandTools || isUserShell(callId) || (!navigation && expandedIds.has(toolId(callId))),
    });
    const tool = (callId: string, expanded: boolean, standalone: boolean) => {
      const id = toolId(callId);
      const call = calls.get(callId)!;
      const result = results.get(callId);
      const interactive = standalone && !!navigation && !expandTools && !isUserShell(callId);
      const fileChange = isFileChangeTool(call.name);
      const applied = fileChange && (result?.status === 'ok' || result?.code === 'PARTIAL_APPLY');
      const hasHiddenDiff =
        applied &&
        changeReceipt(result).changes.some(change => {
          const previewLimit = change.action === 'add' ? NEW_FILE_PREVIEW_ROWS : UPDATE_PREVIEW_ROWS;
          return change.diff.split('\n', previewLimit + 1).length > previewLimit;
        });
      const showHint = interactive && (expanded || focusedId === id || !applied || hasHiddenDiff);
      return (
        <ToolEntry
          itemId={item.id}
          activityId={id}
          call={call}
          result={result}
          streaming={!!item.streaming}
          streamed={item.toolOutput?.[callId]}
          expanded={expanded}
          fullOutput={expanded && expandedIds.has(`${id}:output`)}
          interactive={interactive}
          expandHint={showHint ? (expanded ? collapseHint : expansionHint) : undefined}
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
            hint={open ? collapseHint : expansionHint}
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
            expandTools || isUserShell(segment.callId) || expandedIds.has(toolId(segment.callId)),
            true,
          ),
        });
    });
    return entries.map((entry, at) => (
      <Box flexDirection="column" marginTop={at ? 1 : 0}>
        {entry.node}
      </Box>
    ));
  });
  return <>{view()}</>;
}
const EMPTY_EXPANSION: ReadonlySet<string> = new Set();
interface Entry {
  key: string;
  kind: string;
  attached?: boolean;
  waitingForText?: boolean;
  block?: ReturnType<typeof itemPresentation>['normalBlocks'][number];
}
export function TranscriptItem(props: TranscriptItemProps) {
  const ui = useUiTheme();
  const {color} = useTheme();
  const terminal = useTerminalSize();
  const navigation = useContext(ActivityNavigation);
  const anchors = useContext(PromptAnchors);
  const searchAnchors = useContext(SearchAnchors);
  const measurements = useContext(TranscriptMeasurements);
  const item = () => props.item;
  const streamingPart = createMemo(() => (item().streaming ? transcriptParts(item()).length - 1 : -1));
  const width = () => props.width ?? 80;
  const expanded = () => props.expandedIds ?? EMPTY_EXPANSION;
  const countComputation = useContext(TranscriptComputations);
  const scrollCoordinates = useContext(ScrollCoordinates);
  const tailStream = props.tailStream;
  const presentation = createMemo(() => {
    countComputation?.('presentation', item().id);
    return itemPresentation(item());
  });
  const liveRows = () => props.liveRows ?? Math.max(8, (terminal().rows || 24) - 12);
  const bodyWidth = () => Math.max(1, width() - 2);
  const formatTime = () => props.formatTime ?? formatClock;
  const stamp = (block: {at?: number}) => {
    const time = block.at !== undefined ? safeText(formatTime()(block.at)) : '';
    const model = safeText(item().model ?? props.model ?? '');
    const full = [time, model].filter(Boolean).join(' ');
    const maxWidth = Math.max(1, width() - 1);
    if (!full || stringCells(full) <= maxWidth) return full;
    if (time && model) {
      const budget = maxWidth - stringCells(time) - 1;
      if (budget >= 2) {
        let clipped = '';
        for (const {segment} of graphemes.segment(model)) {
          if (stringCells(clipped + segment) > budget - 1) break;
          clipped += segment;
        }
        return `${time} ${clipped}…`;
      }
      if (stringCells(time) <= maxWidth) return time;
    }
    let clipped = '';
    for (const {segment} of graphemes.segment(full)) {
      if (stringCells(clipped + segment) > maxWidth - 1) break;
      clipped += segment;
    }
    return maxWidth > 1 ? `${clipped}…` : clipped;
  };
  const entries = createMemo(() => {
    const current = item();
    countComputation?.('entries', current.id);
    const list: Entry[] = [];
    const add = (kind: string, attached = false) => list.push({key: kind, kind, attached});
    if (current.role === 'user' && taskNotificationSummary(current.content)) add('task-notice');
    else if (current.role === 'user') {
      add('user');
      if (current.notices?.length) add('notices', true);
      if (current.context) add('context', true);
    } else if (current.role !== 'assistant') add('other');
    else {
      for (const block of props.detailed ? presentation().detailedBlocks : presentation().normalBlocks) {
        if (block.kind === 'text' && props.detailed && stamp(block))
          list.push({key: `stamp:${block.index}`, kind: 'stamp', block});
        list.push({
          key: `${block.kind}:${block.index}`,
          kind: block.kind,
          block,
          attached: block.kind === 'hook' || (block.kind === 'text' && !!props.detailed && !!stamp(block)),
        });
      }
      if (tailStream && scrollCoordinates && !props.detailed && current.streaming && !transcriptParts(current).length) {
        // The turn owns its first answer renderable before text arrives. It
        // stays hidden while waiting, and a reasoning/tool event may replace it.
        list.push({key: 'text:0', kind: 'text', block: {kind: 'text', index: 0, text: ''}, waitingForText: true});
      }
      if (props.detailed && presentation().postHooks) add('hook-count', true);
      if (presentation().files.length) add('memory');
      if (current.interrupted) add('interrupted', true);
      if (current.streaming && props.showSpinner !== false) add('spinner');
      if (current.errorText) add('error');
      if (current.notices?.length) add('notices');
      if (
        props.showTurnDuration !== false &&
        !current.streaming &&
        !current.interrupted &&
        !current.errorText &&
        current.durationMs !== undefined &&
        current.finishedAt
      )
        add('done');
    }
    return list;
  });
  const keys = createMemo(() => entries().map(entry => entry.key), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, at) => key === b[at]),
  });
  const byKey = createMemo(() => new Map(entries().map(entry => [entry.key, entry])));
  return (
    <Box
      id={`transcript-item:${item().id}`}
      width={width()}
      minWidth={0}
      flexDirection="column"
      marginBottom={TRANSCRIPT_ITEM_GAP}
      ref={(el: Renderable) => {
        const id = item().id;
        if (item().role === 'user') anchors?.set(id, el);
        searchAnchors?.set(id, el);
        if (measurements)
          createEffect(() => {
            const enabled = measurements.enabled();
            el.onSizeChange = enabled ? () => measurements.measure(id) : undefined;
            if (enabled) measurements.measure(id);
          });
        onCleanup(() => {
          if (anchors?.get(id) === el) anchors.delete(id);
          if (searchAnchors?.get(id) === el) searchAnchors.delete(id);
        });
      }}
    >
      <Show
        when={props.searchMatch?.id === item().id}
        fallback={
          <For each={keys()}>
            {(key, at) => {
              const entry = createMemo<Entry>(previous => byKey().get(key) ?? previous, byKey().get(key)!);
              const block = () => entry().block!;
              const partIndex = untrack(() => block()?.index);
              const streaming = () => partIndex === streamingPart() || entry().waitingForText === true;
              const partKind = untrack(() => block()?.kind);
              let answer: Renderable | undefined;
              const text = () => {
                const value = entry().block;
                return value && 'text' in value ? value.text : '';
              };
              const tailSlice = (source: string, active: boolean) => {
                const shown =
                  active && (!scrollCoordinates || source.length > 262144)
                    ? liveTail(source, liveRows(), bodyWidth())
                    : source;
                return {shown, offset: source.length - shown.length};
              };
              const tail = createMemo(() => tailSlice(text(), !!item().streaming), undefined, {
                equals: (a, b) => a.shown === b.shown && a.offset === b.offset,
              });
              let files = untrack(() => presentation().files);
              const source =
                tailStream && partIndex !== undefined
                  ? {
                      subscribe: (update: (source: string, offset: number) => boolean) =>
                        tailStream.subscribe(
                          untrack(() => item().id),
                          partIndex,
                          next => {
                            const part = transcriptParts(next)[partIndex];
                            if ((part?.kind !== 'text' && part?.kind !== 'reasoning') || part.kind !== partKind)
                              return false;
                            // Ordinary prose has no citation syntax. Keep citation parsing
                            // for potential tags and return to the snapshot when files change.
                            let value = part.kind === 'reasoning' ? part.text : part.text.trimEnd();
                            if (part.kind === 'text' && next.content.includes('<')) {
                              const projected = itemPresentation(next);
                              const block = projected.detailedBlocks.find(entry => entry.index === partIndex);
                              if (block?.kind !== 'text') return false;
                              value = block.text;
                              if (
                                files.length !== projected.files.length ||
                                files.some((file, i) => file !== projected.files[i])
                              ) {
                                files = projected.files;
                                return false;
                              }
                            }
                            const {shown, offset} = tailSlice(value, true);
                            // A truncated first response uses the normal
                            // snapshot so its source offset and row estimate agree.
                            if (offset && entry().waitingForText) return false;
                            if (answer && !answer.isDestroyed && shown) answer.visible = true;
                            return update(shown, offset);
                          },
                        ),
                    }
                  : undefined;
              const activityId = () => `${item().id}:reasoning:${block().index}`;
              const expandAll = () => !!props.detailed || !!props.verbose;
              const open = () => expandAll() || expanded().has(activityId());
              const title = () => (
                <Text italic color={ui.color('thinking')}>
                  {props.focusedId === activityId() ? '› ' : ''}✻ Thinking… {open() ? '▾' : '▸'}
                  {!expandAll() && navigation?.expandHint
                    ? open()
                      ? ' (click to collapse)'
                      : ` ${navigation.expandHint}`
                    : props.focusedId === activityId()
                      ? ' (Ctrl+O)'
                      : ''}
                </Text>
              );
              return (
                <Box width={width()} minWidth={0} flexDirection="column" marginTop={at() && !entry().attached ? 1 : 0}>
                  <Show when={entry().kind === 'user'}>
                    <UserMessage text={item().content} width={width()} />
                  </Show>
                  <Show when={entry().kind === 'task-notice'}>
                    <ResultLine width={width()}>
                      <Text wrap="wrap" color={color('foregroundMuted')}>
                        {safeText(taskNotificationSummary(item().content) ?? '')}
                      </Text>
                    </ResultLine>
                  </Show>
                  <Show when={entry().kind === 'other'}>
                    <TextLine width={width()}>{item().content}</TextLine>
                  </Show>
                  <Show when={entry().kind === 'context'}>
                    <ContextBlockView block={item().context!} width={width()} />
                  </Show>
                  <Show when={entry().kind === 'stamp'}>
                    <Box width={width()} justifyContent="flex-end" paddingRight={1}>
                      <Text color={color(textRoles.meta.token)} wrap="truncate-end">
                        {stamp(block() as {at?: number})}
                      </Text>
                    </Box>
                  </Show>
                  <Show when={entry().kind === 'text'}>
                    <Box minWidth={0} visible={!entry().waitingForText} ref={node => (answer = node)}>
                      <Text color={color('markdownHeading')}>⏺ </Text>
                      <Markdown
                        text={tail().shown}
                        sourceOffset={tail().offset}
                        width={bodyWidth()}
                        streaming={streaming()}
                        tailSource={source}
                      />
                    </Box>
                  </Show>
                  <Show when={entry().kind === 'hook'}>
                    <ResultLine width={width()}>
                      <Text color={ui.color('dim')}>
                        {safeText(`${(block() as {name: string}).name} says: ${text()}`)}
                      </Text>
                    </ResultLine>
                  </Show>
                  <Show when={entry().kind === 'reasoning'}>
                    <Box flexDirection="column" minWidth={0}>
                      <Show when={navigation && !expandAll()} fallback={title()}>
                        <ActivityRow id={activityId()} itemId={item().id} width={width()}>
                          {title()}
                        </ActivityRow>
                      </Show>
                      <Show when={open()}>
                        <Box paddingLeft={Math.max(0, Math.min(2, width() - 1))} minWidth={0}>
                          <Markdown
                            text={tail().shown}
                            sourceOffset={tail().offset}
                            width={bodyWidth()}
                            tone="thinking"
                            streaming={streaming()}
                            tailSource={source}
                          />
                        </Box>
                      </Show>
                    </Box>
                  </Show>
                  <Show when={entry().kind === 'tools'}>
                    <TranscriptTools
                      item={item()}
                      block={block() as {callIds: string[]}}
                      width={width()}
                      detailed={!!props.detailed}
                      verbose={!!props.verbose}
                      expandedIds={expanded()}
                      focusedId={props.focusedId}
                      animate={props.animate !== false}
                    />
                  </Show>
                  <Show when={entry().kind === 'hook-count'}>
                    <ResultLine width={width()}>
                      <Text color={ui.color('dim')}>{`${presentation().postHooks} PostToolUse hooks ran`}</Text>
                    </ResultLine>
                  </Show>
                  <Show when={entry().kind === 'memory'}>
                    <TextLine
                      width={width()}
                      color={color('foregroundMuted')}
                    >{`Ký ức đã dùng: ${presentation().files.join(', ')}`}</TextLine>
                  </Show>
                  <Show when={entry().kind === 'interrupted'}>
                    <ResultLine width={width()}>
                      <Text color={ui.color('dim')}>Interrupted · What should Cosmew do instead?</Text>
                    </ResultLine>
                  </Show>
                  <Show when={entry().kind === 'spinner'}>
                    <Spinner
                      seed={item().startedAt ?? item().id}
                      startedAt={item().startedAt}
                      tokens={item().usage?.outputTokens ?? undefined}
                      animate={props.animate !== false}
                    />
                  </Show>
                  <Show when={entry().kind === 'error' && item().errorText}>
                    {error => {
                      const reported = createMemo(() => /^(.*)\n(Request failed \[[A-Z_]+\]\.)$/s.exec(error()));
                      const lines = () => reported()?.[1]?.split('\n') ?? [error()];
                      const detailWidth = () => Math.max(1, width() - 2);
                      return (
                        <Box flexDirection="column" width={width()} minWidth={0}>
                          <Box width={width()} minWidth={0}>
                            <Text bold color={color(statusRoles.error)}>
                              {'✕ '}
                            </Text>
                            <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
                              <Text wrap="wrap" color={color(statusRoles.error)}>
                                {safeText(lines()[0] ?? '')}
                              </Text>
                            </Box>
                          </Box>
                          <For each={lines().slice(1)}>
                            {line => (
                              <Box paddingLeft={Math.min(2, width())} minWidth={0}>
                                <TextLine width={detailWidth()} color={color(textRoles.body.token)}>
                                  {line}
                                </TextLine>
                              </Box>
                            )}
                          </For>
                          <Show when={reported()?.[2]}>
                            {code => (
                              <Box paddingLeft={Math.min(2, width())} minWidth={0}>
                                <TextLine width={detailWidth()} color={color(textRoles.meta.token)}>
                                  {code()}
                                </TextLine>
                              </Box>
                            )}
                          </Show>
                        </Box>
                      );
                    }}
                  </Show>
                  <Show when={entry().kind === 'notices'}>
                    <Show
                      when={item().role === 'user'}
                      fallback={
                        <Notices notices={item().notices!.map((text, at) => ({id: `${at}`, text}))} width={width()} />
                      }
                    >
                      <For each={item().notices}>
                        {line => (
                          <ResultLine width={width()}>
                            <Text wrap="wrap" color={color('foregroundMuted')}>
                              {safeText(line)}
                            </Text>
                          </ResultLine>
                        )}
                      </For>
                    </Show>
                  </Show>
                  <Show when={entry().kind === 'done'}>
                    <Text
                      color={ui.color('dim')}
                      wrap="wrap"
                    >{`✻ ${turnVerb(item().startedAt ?? item().id).past} for ${formatElapsed(item().durationMs!)} · done ${formatTime()(item().finishedAt!)}`}</Text>
                  </Show>
                </Box>
              );
            }}
          </For>
        }
      >
        <Text>
          {props.searchMatch!.text.slice(0, props.searchMatch!.start)}
          <Text inverse color={ui.color('accent')}>
            {props.searchMatch!.text.slice(props.searchMatch!.start, props.searchMatch!.end)}
          </Text>
          {props.searchMatch!.text.slice(props.searchMatch!.end)}
        </Text>
      </Show>
    </Box>
  );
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
  tailStream?: TranscriptTailSource;
  /** Ctrl+O detailed transcript (see `useDetailedTranscript`). */
  detailed?: boolean;
  /** User `verbose` preference: expands tool output in normal view while keeping the composer visible. */
  verbose?: boolean;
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
  const store = createTranscriptItems(() => props.items);
  const live = createMemo(() => {
    const all = store.ids();
    if (props.historyOffset === undefined) {
      const running = all.findIndex(id => store.active(id));
      const split = Math.min(
        Math.max(0, all.length - Math.max(1, props.liveItems ?? 8)),
        running < 0 ? all.length : running,
      );
      return all.slice(split);
    }
    const end = Math.max(0, all.length - Math.max(0, props.historyOffset));
    return all.slice(Math.max(0, end - Math.max(1, props.liveItems ?? 8)), end);
  });
  const ids = createMemo(() => (props.isActive ? live().flatMap(id => store.activities(id)) : []), undefined, {
    equals: (a, b) => a.length === b.length && a.every((id, at) => id === b[at]),
  });
  const selected = createMemo(
    () => props.focusedId ?? (localFocus() && ids().includes(localFocus()!) ? localFocus() : ids().at(-1)),
  );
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
  const width = () => Math.max(1, props.width ?? terminal().columns);
  const previousCount = () =>
    props.detailed && !props.virtualScroll ? Math.max(0, store.ids().length - DETAILED_RECENT_LIMIT) : 0;
  const toggleKey = () => keyLabels(keymap(), 'Transcript', 'transcript:toggleShowAll')[0] ?? 'unbound';
  const idsShown = createMemo(() => {
    const ids = store.ids();
    if (props.detailed) return props.showAll || props.virtualScroll ? ids : ids.slice(-DETAILED_RECENT_LIMIT);
    if (props.historyOffset !== undefined) {
      const end = Math.max(0, ids.length - Math.max(0, props.historyOffset));
      return ids.slice(Math.max(0, end - Math.max(1, props.liveItems ?? 8)), end);
    }
    return ids;
  });
  const countComputation = useContext(TranscriptComputations);
  return (
    <Box width={width()} minWidth={0} flexDirection="column">
      {previousCount() > 0 ? (
        <Text dimColor wrap="truncate-end">
          {toggleKey() === 'ctrl+e' ? 'Ctrl+E' : toggleKey()} to {props.showAll ? 'hide' : 'show'}{' '}
          <Text bold>{previousCount()}</Text> previous messages
        </Text>
      ) : null}
      {props.historyOffset !== undefined ? (
        <Text dimColor>
          History · {live().length} of {store.ids().length} messages
        </Text>
      ) : null}
      <For each={idsShown()}>
        {id => {
          const item = createMemo<Item>(previous => {
            countComputation?.('item', id);
            return store.item(id) ?? previous;
          }, store.item(id)!);
          return (
            <TranscriptItem
              item={item()}
              width={width()}
              focusedId={selected()?.startsWith(`${id}:`) ? selected() : undefined}
              expandedIds={props.expandedByItem ? props.expandedByItem.get(id) : expandedIds()}
              liveRows={props.liveRows}
              showSpinner={props.showSpinner}
              tailStream={props.tailStream}
              animate={props.animate}
              detailed={props.detailed}
              verbose={props.verbose}
              showTurnDuration={props.showTurnDuration}
              searchMatch={props.searchMatch?.id === id ? props.searchMatch : undefined}
              model={props.model}
              formatTime={props.formatTime}
            />
          );
        }}
      </For>
    </Box>
  );
}
