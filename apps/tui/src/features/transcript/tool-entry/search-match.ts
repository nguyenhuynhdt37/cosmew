import {isFileChangeTool, type ToolCall, type ToolResult} from '@cosmew/contracts';
import {changeReceipt} from '../../diff/logic';
import {toolDetailSections, toolDisplay} from '../tool-display';
import {previewToolLines} from '../presentation';
import {textMatchesQuery} from '../search';

export function toolMatchesQuery(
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

export function toolHasHiddenMatch(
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
