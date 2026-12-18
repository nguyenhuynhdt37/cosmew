/** @jsxImportSource @opentui/solid */
import {createMemo, useContext} from 'solid-js';
import {isFileChangeTool, type ToolCall, type ToolResult} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {CodeBlock} from '../../../ui/content/code-block';
import {ResultLine, TextLine, safeText} from '../../../ui/primitives/text-line';
import {statusRoles, textRoles} from '../../../ui/tokens/design';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {TodoItems} from '../views/embedded';
import {ToolDiff} from '../../diff/views/tool-diff';
import {changeReceipt} from '../../diff/logic';
import {toolDetailSections, toolDisplay} from '../tool-display';
import {previewToolLines} from '../presentation';
import {settleTrailingTodoItems, todosFromInput} from '../../plan/logic';
import {ActivityNavigation} from '../activity';
import {ActivityRow} from '../views/activity';
import {Emphasis, ToolDot, WindowedOutput, renderMatched} from './parts';

export interface ToolEntryProps {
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
  settleTrailingTodo?: boolean;
}

/** Một tool dạng `⏺ Name(argument)` kèm các dòng kết quả `  ⎿  ` (Update/Write đi kèm diff). */
export function ToolEntry(props: ToolEntryProps) {
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const {color} = useTheme();
  const navigation = useContext(ActivityNavigation);
  const view = createMemo(() => {
    const call = props.call;
    const result = props.result;
    const streaming = props.streaming;
    const streamed = props.streamed;
    const expanded = props.expanded;
    const width = props.width;
    const animate = props.animate;
    const itemId = props.itemId;
    const activityId = props.activityId;
    const focusedId = props.focusedId;
    const expandHint = props.expandHint;
    const interactive = props.interactive;
    const fullOutput = props.fullOutput;
    const searchQuery = props.searchQuery;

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
              <TodoItems
                items={settleTrailingTodoItems(todosFromInput(call.input), Boolean(props.settleTrailingTodo))}
                width={innerWidth}
              />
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
