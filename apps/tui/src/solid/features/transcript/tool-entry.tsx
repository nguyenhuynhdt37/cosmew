/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, onCleanup, useContext} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {isFileChangeTool, type ToolCall, type ToolResult} from '@cosmew/contracts';
import {useTheme} from '../../contexts/theme';
import {Box, CodeBlock, ResultLine, Text, TextLine, emphasizeDigits, safeText, stringCells, wrapRuns} from '../../ui';
import {statusRoles, textRoles} from '../../ui/design';
import {useUiTheme} from '../../ui/ui-theme';
import {WindowedRows} from './windowed-rows';
import {TodoItems} from './embedded';
import {NEW_FILE_PREVIEW_ROWS, ToolDiff, UPDATE_PREVIEW_ROWS} from '../diff';
import {changeReceipt} from '../../../core/features/diff/logic';
import {toolDetailSections, toolDisplay, type TranscriptItem} from '../../../core/features/transcript/logic';
import {isUserShell, itemPresentation, previewToolLines} from '../../../core/features/transcript/presentation';
import {todosFromInput} from '../../../core/features/plan/logic';
import {ActivityNavigation, ActivityRow} from './activity';
import {segmentTools} from '../../../core/features/transcript/summary';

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

export function Emphasis({line, color}: {line: string; color?: string}) {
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
export function SummaryLine({
  text,
  width,
  focused,
  hint,
}: {
  text: string;
  width?: number;
  focused?: boolean;
  hint?: string;
}) {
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
export function ToolEntry(props: ToolEntryProps) {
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
export function WindowedOutput(props: {lines: string[]; width: number; color?: string}) {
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

export function TranscriptTools(props: {
  item: TranscriptItem;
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
