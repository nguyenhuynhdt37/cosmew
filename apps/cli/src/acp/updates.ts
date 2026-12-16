import type {ModelEvent, ToolCall, ToolResult} from '@cosmew/contracts';
import {object} from './transport/errors';
import {
  CHUNK_SIZE,
  chunks,
  locations,
  receiptDiffs,
  textContent,
  toolKind,
  type SessionUpdatePayload,
  type StreamChunkKind,
  type TextRedactionStream,
} from './update-helpers';

export type {TextRedactionStream};

/** Chuyển đổi các sự kiện SDK và đệm (buffer) các đoạn văn bản delta liên tiếp cho một prompt. */
export class TurnUpdates {
  private text = '';
  private kind: StreamChunkKind = 'agent_message_chunk';
  private timer?: ReturnType<typeof setTimeout>;
  private readonly tools = new Map<string, string>();
  private readonly streams: Record<StreamChunkKind, TextRedactionStream>;

  constructor(
    private readonly workspace: string,
    private readonly send: (update: SessionUpdatePayload) => void,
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
    for (const toolCallId of this.tools.values()) {
      this.send({sessionUpdate: 'tool_call_update', toolCallId, status: 'failed'});
    }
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

  private handleToolCallComplete(call: ToolCall): void {
    this.finalize();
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
  }

  private handleToolResult(result: ToolResult): void {
    this.finalize();
    let toolCallId = this.tools.get(result.callId);
    if (toolCallId) {
      this.tools.delete(result.callId);
    } else {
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
      case 'toolCallComplete':
        this.handleToolCallComplete(event.call);
        break;
      case 'toolResult':
        this.handleToolResult(event.result);
        break;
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
