import {resolve} from 'node:path';
import {isFileChangeTool, type PlanState, type ToolResult} from '@cosmew/contracts';
import {object} from './transport/errors';

export type ChunkKind = 'agent_message_chunk' | 'agent_thought_chunk' | 'user_message_chunk';
export type StreamChunkKind = 'agent_message_chunk' | 'agent_thought_chunk';
export type SessionUpdatePayload = {sessionUpdate: string} & Record<string, unknown>;

export interface TextRedactionStream {
  push(chunk: string): string;
  finish(): string;
}

export const CHUNK_SIZE = 16 * 1024;

export const textBlock = (text: string) => ({type: 'text', text});
export const textContent = (text: string) => ({type: 'content', content: textBlock(text)});

export function* chunks(sessionUpdate: ChunkKind, text: string, messageId?: string): Iterable<SessionUpdatePayload> {
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + CHUNK_SIZE, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end++;
    yield {sessionUpdate, ...(messageId ? {messageId} : {}), content: textBlock(text.slice(start, end))};
    start = end;
  }
}

export function toolKind(name: string): string {
  if (isFileChangeTool(name)) return 'edit';
  switch (name) {
    case 'generate_image':
      return 'edit';
    case 'read':
      return 'read';
    case 'glob':
    case 'grep':
      return 'search';
    case 'exec_command':
      return 'execute';
    case 'web_fetch':
    case 'web_search':
      return 'fetch';
    default:
      return 'other';
  }
}

export function planUpdate(plan: PlanState | null): SessionUpdatePayload {
  return {
    sessionUpdate: 'plan',
    entries: (plan?.items ?? [])
      .filter(item => item.status !== 'cancelled')
      .map(item => ({content: item.step, status: item.status, priority: 'medium'})),
  };
}

export function locations(workspace: string, paths: unknown[], line?: number) {
  return [
    ...new Set(
      paths.filter(
        (path): path is string => typeof path === 'string' && !!path && path.length <= 4096 && !path.includes('\0'),
      ),
    ),
  ].map(path => ({path: resolve(workspace, path), ...(line ? {line} : {})}));
}

function diffBlockFromChange(workspace: string, value: unknown) {
  const change = object(value);
  if (typeof change?.path !== 'string' || typeof change.diff !== 'string') return [];
  const path = resolve(workspace, change.path);
  // Biên nhận chỉ chứa unified hunk chứ không có snapshot toàn bộ file. Đưa các dòng thực sự bị ảnh hưởng
  // vào khối diff và giữ nguyên hunk chuẩn hóa trong phần văn bản kết quả đi kèm.
  const lines = change.diff.split('\n');
  if (!lines[2]?.startsWith('@@ ')) return [];
  const body = lines.slice(3);
  const side = (prefix: string) =>
    body
      .filter(line => line.startsWith(' ') || line.startsWith(prefix))
      .map(line => line.slice(1))
      .join('\n');
  return [{type: 'diff', path, oldText: lines[0] === '--- /dev/null' ? null : side('-'), newText: side('+')}];
}

export function receiptDiffs(workspace: string, result: ToolResult) {
  if (!isFileChangeTool(result.name)) return [];
  try {
    const changes = object(JSON.parse(result.content))?.changes;
    if (!Array.isArray(changes)) return [];
    return changes.flatMap(value => diffBlockFromChange(workspace, value));
  } catch {
    return [];
  }
}
