/** @jsxImportSource @opentui/solid */
import {createMemo, useContext} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {isFileChangeTool} from '@cosmew/contracts';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {Box} from '../../../ui/primitives/primitives';
import {NEW_FILE_PREVIEW_ROWS, UPDATE_PREVIEW_ROWS} from '../../diff/views/tool-diff';
import {changeReceipt} from '../../diff/logic';
import type {TranscriptItem} from '../model';
import {isUserShell, itemPresentation} from '../presentation';
import {segmentTools} from '../summary';
import {ActivityNavigation} from '../activity';
import {ActivityRow} from '../views/activity';
import {TranscriptToggleKey} from '../contexts';
import {ToolEntry} from './entry';
import {SummaryLine} from './parts';
import {toolHasHiddenMatch, toolMatchesQuery} from './search-match';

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
        a.item.interrupted === b.item.interrupted &&
        a.item.errorText === b.item.errorText &&
        Boolean(a.item.content.trim()) === Boolean(b.item.content.trim()) &&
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
    const settledPlanCallId = (() => {
      if (item.streaming || item.interrupted || item.errorText || !item.content.trim()) return undefined;
      const allCalls = item.toolCalls ?? [];
      let lastPlanIdx = -1;
      for (let idx = allCalls.length - 1; idx >= 0; idx--) {
        const candidate = allCalls[idx]!;
        if (candidate.name === 'update_plan' && results.get(candidate.id)?.status === 'ok') {
          lastPlanIdx = idx;
          break;
        }
      }
      if (lastPlanIdx < 0) return undefined;
      for (let idx = lastPlanIdx + 1; idx < allCalls.length; idx++) {
        const subsequent = results.get(allCalls[idx]!.id);
        if (
          !subsequent ||
          subsequent.status !== 'ok' ||
          (typeof subsequent.exitCode === 'number' && subsequent.exitCode !== 0) ||
          subsequent.exitCode === null
        ) {
          return undefined;
        }
      }
      return allCalls[lastPlanIdx]!.id;
    })();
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
          settleTrailingTodo={call.id === settledPlanCallId}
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
