import {resolve} from 'node:path';
import {isFileChangeTool, type ModelEvent, type PlanState, type ToolResult} from '@cosmew/contracts';
import {object} from './rpc';

type ChunkKind = 'agent_message_chunk' | 'agent_thought_chunk' | 'user_message_chunk';
type StreamChunkKind = 'agent_message_chunk' | 'agent_thought_chunk';
type Update = {sessionUpdate: string} & Record<string, unknown>;
const CHUNK_SIZE = 16 * 1024;

export interface TextRedactionStream {
  push(chunk: string): string;
  finish(): string;
}

export const textBlock = (text: string) => ({type: 'text', text});
export const textContent = (text: string) => ({type: 'content', content: textBlock(text)});

export function* chunks(sessionUpdate: ChunkKind, text: string, messageId?: string): Iterable<Update> {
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

export function planUpdate(plan: PlanState | null): Update {
  return {
    sessionUpdate: 'plan',
    entries: (plan?.items ?? [])
      .filter(item => item.status !== 'cancelled')
      .map(item => ({content: item.step, status: item.status, priority: 'medium'})),
  };
}

function locations(workspace: string, paths: unknown[], line?: number) {
  return [
    ...new Set(
      paths.filter(
        (path): path is string => typeof path === 'string' && !!path && path.length <= 4096 && !path.includes('\0'),
      ),
    ),
  ].map(path => ({path: resolve(workspace, path), ...(line ? {line} : {})}));
}

function receiptDiffs(workspace: string, result: ToolResult) {
  if (!isFileChangeTool(result.name)) return [];
  try {
    const changes = object(JSON.parse(result.content))?.changes;
    if (!Array.isArray(changes)) return [];
    return changes.flatMap(value => {
      const change = object(value);
      if (typeof change?.path !== 'string' || typeof change.diff !== 'string') return [];
      const path = resolve(workspace, change.path);
      // The receipt has a unified hunk, not full file snapshots. Include the actual affected
      // lines as a diff block and retain the canonical hunk in the accompanying result text.
      const lines = change.diff.split('\n');
      if (!lines[2]?.startsWith('@@ ')) return [];
      const body = lines.slice(3);
      const side = (prefix: string) =>
        body
          .filter(line => line.startsWith(' ') || line.startsWith(prefix))
          .map(line => line.slice(1))
          .join('\n');
      return [{type: 'diff', path, oldText: lines[0] === '--- /dev/null' ? null : side('-'), newText: side('+')}];
    });
  } catch {
    return [];
  }
}

/** Translate SDK events and buffer consecutive text deltas for one prompt. */
export class TurnUpdates {
  private text = '';
  private kind: StreamChunkKind = 'agent_message_chunk';
  private timer?: ReturnType<typeof setTimeout>;
  private readonly tools = new Map<string, string>();
  private readonly streams: Record<StreamChunkKind, TextRedactionStream>;

  constructor(
    private readonly workspace: string,
    private readonly send: (update: Update) => void,
    private readonly createTextStream?: () => TextRedactionStream,
  ) {
    this.streams = {
      agent_message_chunk: this.newStream(),
      agent_thought_chunk: this.newStream(),
    };
  }

  private newStream(): TextRedactionStream {
    return this.createTextStream ? this.createTextStream() : {push: chunk => chunk, finish: () => ''};
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const update of chunks(this.kind, this.text)) this.send(update);
    this.text = '';
  }

  private finalizeKind(kind: StreamChunkKind): void {
    const tail = this.streams[kind].finish();
    this.streams[kind] = this.newStream();
    if (tail) this.enqueue(kind, tail);
  }

  finalize(): void {
    const current = this.kind;
    const other: StreamChunkKind = current === 'agent_message_chunk' ? 'agent_thought_chunk' : 'agent_message_chunk';
    this.finalizeKind(current);
    this.flush();
    this.finalizeKind(other);
    this.flush();
  }

  finish(): void {
    this.finalize();
    for (const toolCallId of this.tools.values())
      this.send({sessionUpdate: 'tool_call_update', toolCallId, status: 'failed'});
    this.tools.clear();
  }

  private enqueue(kind: StreamChunkKind, text: string): void {
    if (!text) return;
    if (this.kind !== kind || this.text.length + text.length > CHUNK_SIZE) this.flush();
    this.kind = kind;
    this.text += text;
    if (this.text.length >= CHUNK_SIZE) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), 50);
  }

  private append(kind: StreamChunkKind, text: string): void {
    if (!text) return;
    if (this.kind !== kind) {
      this.finalizeKind(this.kind);
      this.flush();
      this.kind = kind;
    }
    const safe = this.streams[kind].push(text);
    this.enqueue(kind, safe);
  }

  event(event: ModelEvent): void {
    switch (event.type) {
      case 'textDelta':
        this.append('agent_message_chunk', event.text);
        break;
      case 'reasoningDelta':
        this.append('agent_thought_chunk', event.text);
        break;
      case 'responseDiscarded':
        clearTimeout(this.timer);
        this.timer = undefined;
        this.text = '';
        this.streams.agent_message_chunk = this.newStream();
        this.streams.agent_thought_chunk = this.newStream();
        break;
      case 'toolCallComplete': {
        this.finalize();
        const {call} = event;
        const kind = toolKind(call.name);
        const input = object(call.input);
        const paths = ['read', 'edit', 'search'].includes(kind)
          ? [input?.path, ...(Array.isArray(input?.paths) ? input.paths.slice(0, 32) : [])]
          : [];
        const line =
          call.name === 'read' &&
          typeof input?.offset === 'number' &&
          Number.isInteger(input.offset) &&
          input.offset > 0 &&
          input.offset <= 0xffffffff
            ? input.offset
            : undefined;
        const toolCallId = crypto.randomUUID();
        this.tools.set(call.id, toolCallId);
        this.send({
          sessionUpdate: 'tool_call',
          toolCallId,
          title: call.name,
          kind,
          status: 'in_progress',
          locations: locations(this.workspace, paths, line),
        });
        break;
      }
      case 'toolResult': {
        this.finalize();
        const {result} = event;
        let toolCallId = this.tools.get(result.callId);
        if (toolCallId) this.tools.delete(result.callId);
        else {
          toolCallId = crypto.randomUUID();
          this.send({
            sessionUpdate: 'tool_call',
            toolCallId,
            title: result.name,
            kind: toolKind(result.name),
            status: 'in_progress',
          });
        }
        const diffs = receiptDiffs(this.workspace, result);
        const paths = [...diffs.map(diff => diff.path)];
        if (result.target && ['read', 'edit', 'search'].includes(toolKind(result.name))) paths.push(result.target);
        this.send({
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: result.status === 'ok' ? 'completed' : 'failed',
          content: [...diffs, textContent(result.content)],
          ...(paths.length ? {locations: locations(this.workspace, paths)} : {}),
        });
        break;
      }
      case 'completed':
        this.finalize();
        break;
      case 'context':
        if (event.context.usedTokens != null && event.context.limitTokens != null) {
          this.flush();
          this.send({sessionUpdate: 'usage_update', used: event.context.usedTokens, size: event.context.limitTokens});
        }
        break;
    }
  }
}
