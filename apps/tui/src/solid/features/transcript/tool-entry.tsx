/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, onCleanup, useContext} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {isFileChangeTool, type ToolCall, type ToolResult} from '@cosmew/contracts';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {Box, CodeBlock, ResultLine, Text, TextLine, emphasizeDigits, safeText, stringCells, wrapRuns} from '../../ui';
import {statusRoles, textRoles} from '../../ui/design';
import {useUiTheme} from '../../ui/ui-theme';
import {WindowedRows} from './windowed-rows';
import {TodoItems} from './embedded';
import {NEW_FILE_PREVIEW_ROWS, ToolDiff, UPDATE_PREVIEW_ROWS} from '../diff';
import {changeReceipt} from '../../../core/features/diff/logic';
import {toolDetailSections, toolDisplay, type TranscriptItem} from '../../../core/features/transcript/logic';
import {isUserShell, itemPresentation, previewToolLines} from '../../../core/features/transcript/presentation';
import {splitSearchHighlights, textMatchesQuery} from '../../../core/features/transcript/search';
import {todosFromInput} from '../../../core/features/plan/logic';
import {ActivityNavigation, ActivityRow} from './activity';
import {TranscriptToggleKey} from './contexts';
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

function renderMatched(text: string, query: string | undefined, accent: string | undefined) {
  if (!query || !textMatchesQuery(text, query)) return text;
  return splitSearchHighlights(text, query).map(part =>
    part.match ? (
      <Text inverse color={accent}>
        {part.text}
      </Text>
    ) : (
      part.text
    ),
  );
}

export function Emphasis({line, color, searchQuery}: {line: string; color?: string; searchQuery?: string}) {
  const ui = useUiTheme();
  if (searchQuery && textMatchesQuery(line, searchQuery)) {
    return <Text color={color}>{renderMatched(line, searchQuery, ui.color('accent'))}</Text>;
  }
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
  searchQuery,
}: {
  text: string;
  width?: number;
  focused?: boolean;
  hint?: string;
  searchQuery?: string;
}) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const clean = safeText(text);
  const split = /^(.*?)( · \d+ (?:failed|thất bại))$/.exec(clean);
  const main = split ? split[1]! : clean;
  const failed = split ? split[2]! : '';
  const hasMatch = Boolean(searchQuery && textMatchesQuery(clean, searchQuery));
  return (
    <Box width={width} minWidth={0}>
      <Text color={ui.color('dim')} wrap="wrap">
        {focused ? '› ' : '  '}
        {hasMatch
          ? renderMatched(main, searchQuery, ui.color('accent'))
          : emphasizeDigits(main).map(part => <Text bold={part.bold}>{part.text}</Text>)}
        {failed ? (
          <Text color={color(statusRoles.error)}>
            {hasMatch
              ? renderMatched(failed, searchQuery, ui.color('accent'))
              : emphasizeDigits(failed).map(part => <Text bold={part.bold}>{part.text}</Text>)}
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
  searchQuery?: string;
}

/** One tool, as `⏺ Name(argument)` with `  ⎿  ` result lines (Update/Write with their diff). */
export function ToolEntry(props: ToolEntryProps) {
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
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
      searchQuery,
    } = props;

    const display = toolDisplay(call, result, streaming, expanded, streamed, language());
    const detail = expanded ? toolDetailSections(call, result, streaming, streamed, language()) : undefined;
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
    const plain = fileChange || display.title.startsWith(tr('Answered', 'Đã trả lời'));
    const title = (
      <Text wrap="wrap">
        {focusedId === activityId ? '› ' : ''}
        <ToolDot status={display.status} animate={animate} />
        <Text bold color={shell ? ui.color('bashMode') : color('syntaxFunction')}>
          {renderMatched(safeText(name), searchQuery, ui.color('accent'))}
        </Text>
        {argument ? (
          <Text color={shell ? ui.color('command') : ui.color('path')}>
            {renderMatched(safeText(argument), searchQuery, ui.color('accent'))}
          </Text>
        ) : null}
        {expandHint ? <Text color={color(textRoles.hint.token)}> {expandHint}</Text> : null}
      </Text>
    );
    const paintLines = (lines: string[]) =>
      lines.map(line => (
        <Emphasis
          line={safeText(line)}
          searchQuery={searchQuery}
          color={
            failed && (display.status === 'denied' || !shell || line.startsWith(tr('Error:', 'Lỗi:')))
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
    const outputControl = () => {
      const outputLabel = (
        <Text color={color(textRoles.hint.token)}>
          {focusedId === outputId ? '› ' : ''}
          {fullOutput
            ? tr('(click to hide full output)', '(nhấp để ẩn đầu ra đầy đủ)')
            : missing
              ? `… +${missing} ${tr('lines', 'dòng')}${navigation ? tr(' (click for full output)', ' (nhấp để xem hết)') : ''}`
              : tr('(click for full diff)', '(nhấp để xem toàn bộ diff)')}
        </Text>
      );
      return navigation ? (
        <ActivityRow id={outputId} itemId={itemId} width={innerWidth}>
          {outputLabel}
        </ActivityRow>
      ) : (
        outputLabel
      );
    };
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
                  <Text color={color(textRoles.meta.token)}>{tr('Command: ', 'Lệnh: ')}</Text>
                  <Text color={ui.color('command')}>
                    {renderMatched(safeText(detail.command), searchQuery, ui.color('accent'))}
                  </Text>
                </Text>
              )
            ) : null}
            {detail?.cwd ? (
              <Text wrap="wrap">
                <Text color={color(textRoles.meta.token)}>{tr('Cwd: ', 'Thư mục: ')}</Text>
                <Text color={ui.color('path')}>
                  {renderMatched(safeText(detail.cwd), searchQuery, ui.color('accent'))}
                </Text>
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
                {renderMatched(safeText(note), searchQuery, ui.color('accent'))}
              </Text>
            ))}
            {detail?.outputHeading ? (
              <Text color={color(textRoles.meta.token)}>{safeText(detail.outputHeading)}</Text>
            ) : null}
            {call.name === 'update_plan' && result?.status === 'ok' ? (
              <TodoItems items={todosFromInput(call.input)} width={innerWidth} />
            ) : fullOutput ? (
              <>
                {outputControl()}
                <WindowedOutput
                  lines={bodyLines}
                  width={innerWidth}
                  searchQuery={searchQuery}
                  color={color(
                    failed && (!shell || display.status === 'denied') ? statusRoles.error : textRoles.meta.token,
                  )}
                />
              </>
            ) : (
              <>
                {paintLines(head)}
                {missing || longDiff ? outputControl() : null}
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
export function WindowedOutput(props: {lines: string[]; width: number; color?: string; searchQuery?: string}) {
  const ui = useUiTheme();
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
      render={(first, end) => {
        const slice = rows().slice(first(), end());
        if (!props.searchQuery) return <Text color={props.color}>{slice.join('\n')}</Text>;
        const accent = ui.color('accent');
        return (
          <Text color={props.color}>
            {slice.map((row, index) => (
              <>
                {index ? '\n' : null}
                {renderMatched(row, props.searchQuery, accent)}
              </>
            ))}
          </Text>
        );
      }}
    />
  );
}

function toolMatchesQuery(
  call: ToolCall,
  result: ToolResult | undefined,
  streaming: boolean,
  streamed: string | undefined,
  query: string,
): boolean {
  const display = toolDisplay(call, result, streaming, true, streamed);
  if (textMatchesQuery(display.title, query) || display.lines.some(line => textMatchesQuery(line, query))) return true;
  const detail = toolDetailSections(call, result, streaming, streamed);
  if (
    (detail.command && textMatchesQuery(detail.command, query)) ||
    (detail.cwd && textMatchesQuery(detail.cwd, query)) ||
    detail.notes.some(note => textMatchesQuery(note, query)) ||
    detail.outputLines.some(line => textMatchesQuery(line, query))
  ) {
    return true;
  }
  if (isFileChangeTool(call.name) && (result?.status === 'ok' || result?.code === 'PARTIAL_APPLY')) {
    return changeReceipt(result).changes.some(
      change => textMatchesQuery(change.path, query) || textMatchesQuery(change.diff, query),
    );
  }
  return false;
}

function toolHasHiddenMatch(
  call: ToolCall,
  result: ToolResult | undefined,
  streaming: boolean,
  streamed: string | undefined,
  query: string,
): boolean {
  const detail = toolDetailSections(call, result, streaming, streamed);
  if (
    previewToolLines(detail.outputLines, streaming).missing > 0 &&
    detail.outputLines.some(line => textMatchesQuery(line, query))
  ) {
    return true;
  }
  if (isFileChangeTool(call.name) && (result?.status === 'ok' || result?.code === 'PARTIAL_APPLY')) {
    const changes = changeReceipt(result).changes;
    if (
      changes.some(change => change.diff.split('\n', 49).length > 48) &&
      changes.some(change => textMatchesQuery(change.diff, query))
    ) {
      return true;
    }
  }
  return false;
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
  searchQuery?: string;
}) {
  const navigation = useContext(ActivityNavigation);
  const toggleKey = useContext(TranscriptToggleKey);
  const {language} = useUiLanguage();
  const tr = useTranslateText();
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
      searchQuery: props.searchQuery,
    }),
    undefined,
    {
      equals: (a, b) =>
        a.width === b.width &&
        a.detailed === b.detailed &&
        a.verbose === b.verbose &&
        a.expandedIds === b.expandedIds &&
        a.focusedId === b.focusedId &&
        a.animate === b.animate &&
        a.searchQuery === b.searchQuery,
    },
  );
  const view = createMemo(() => {
    const {item, block} = source();
    const {width, detailed, verbose, expandedIds, focusedId, animate, searchQuery} = settings();
    const expandTools = detailed || verbose;
    const {calls, results} = itemPresentation(item);
    const short = width < 60;
    const keyLabel = toggleKey?.();
    const navigationHint = navigation
      ? short
        ? (navigation.compactExpandHint ?? navigation.expandHint)
        : navigation.expandHint
      : undefined;
    const standaloneHint = (isFocused: boolean, expanded: boolean) => {
      if (!isFocused || !keyLabel || keyLabel === 'unbound') return undefined;
      if (short) return expanded ? tr('(collapse)', '(thu gọn)') : `(${keyLabel})`;
      return `(${keyLabel} ${expanded ? tr('to collapse', 'để thu gọn') : tr('to expand', 'để mở rộng')})`;
    };
    const collapseHintFor = (isFocused: boolean) => {
      if (navigation) {
        if (short) return navigation.compactCollapseHint ?? tr('(collapse)', '(thu gọn)');
        if (isFocused)
          return (
            navigation.focusedCollapseHint ??
            (keyLabel && keyLabel !== 'unbound'
              ? tr(`(${keyLabel} to collapse)`, `(${keyLabel} để thu gọn)`)
              : tr('(click to collapse)', '(nhấp để thu gọn)'))
          );
        return navigation.collapseHint ?? tr('(click to collapse)', '(nhấp để thu gọn)');
      }
      return standaloneHint(isFocused, true);
    };
    const entries: {key: string; node: JSX.Element}[] = [];
    const toolId = (callId: string) => `${item.id}:tool:${callId}`;
    const segments = segmentTools(block.callIds, {
      calls,
      results,
      live: !!item.streaming,
      language: language(),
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
      const matched =
        !!searchQuery && toolMatchesQuery(call, result, !!item.streaming, item.toolOutput?.[callId], searchQuery);
      const isExpanded = expanded || matched;
      const autoFull =
        isExpanded &&
        !!searchQuery &&
        toolHasHiddenMatch(call, result, !!item.streaming, item.toolOutput?.[callId], searchQuery);
      const isFocused = focusedId === id;
      const showHint =
        (interactive && (isExpanded || isFocused || !applied || hasHiddenDiff)) ||
        (!navigation && standalone && !expandTools && !isUserShell(callId) && isFocused);
      return (
        <ToolEntry
          itemId={item.id}
          activityId={id}
          call={call}
          result={result}
          streaming={!!item.streaming}
          streamed={item.toolOutput?.[callId]}
          expanded={isExpanded}
          fullOutput={isExpanded && (expandedIds.has(`${id}:output`) || autoFull)}
          interactive={interactive}
          expandHint={
            showHint
              ? isExpanded
                ? collapseHintFor(isFocused)
                : (navigationHint ?? standaloneHint(isFocused, false))
              : undefined
          }
          focusedId={isFocused || focusedId === `${id}:output` ? focusedId : undefined}
          width={width}
          animate={animate}
          searchQuery={searchQuery}
        />
      );
    };
    segments.forEach(segment => {
      if (segment.kind === 'summary') {
        const id = toolId(segment.callIds[0]!);
        const searchOpen =
          !!searchQuery &&
          segment.callIds.some(callId => {
            const call = calls.get(callId);
            return (
              !!call &&
              toolMatchesQuery(call, results.get(callId), !!item.streaming, item.toolOutput?.[callId], searchQuery)
            );
          });
        const open = (!!navigation && expandedIds.has(id)) || searchOpen;
        const isFocused = focusedId === id && !!navigation;
        const summaryHint = open
          ? collapseHintFor(isFocused)
          : (navigationHint ?? standaloneHint(focusedId === id, false));
        const title = (
          <SummaryLine
            text={segment.text}
            width={navigation ? undefined : width}
            focused={isFocused}
            hint={summaryHint}
            searchQuery={searchQuery}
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
          ) : searchOpen ? (
            <Box flexDirection="column">
              {title}
              {segment.callIds.map(callId => tool(callId, true, false))}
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
