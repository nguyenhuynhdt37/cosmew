import {createHash} from 'node:crypto';
import type {Message, ReadVisibilitySnapshot, ToolResult} from '@cosmew/contracts';

const MAX_PROJECTIONS = 64;
const MAX_ELISION_ROUNDS = 2;
const MAX_ELISION_BYTES = 20_000;
const ARCHIVE_SUFFIX = /\n\n\[tool_output output_id=([\da-f-]{36}); use tool_output to retrieve archived evidence\]$/;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

function matchesBody(content: string, expected: string, hashFn: (text: string) => string = hash): boolean {
  return (
    hashFn(content) === expected ||
    (ARCHIVE_SUFFIX.test(content) && hashFn(content.replace(ARCHIVE_SUFFIX, '')) === expected)
  );
}

function allReadsById(messages: readonly Message[]) {
  const reads = new Map<string, Message | undefined>();
  for (const message of messages) {
    if (message.role !== 'tool' || !message.toolCallId) continue;
    const id = message.toolCallId;
    reads.set(id, !reads.has(id) && message.toolName === 'read' && !message.attachments?.length ? message : undefined);
  }
  return reads;
}

/**
 * Chỉ các lần đọc gần đây trong cửa sổ chú ý mới neo được lược đọc mới; lần đọc cũ hơn được trả
 * đầy đủ khi đọc lại tường minh để model thấy chính xác ngữ cảnh xung quanh trước khi sửa.
 */
function recentReadsById(messages: readonly Message[]) {
  const all = allReadsById(messages);
  const recent = new Map<string, Message | undefined>();
  let roundsAfter = 0;
  let bytesAfter = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'tool' && message.toolCallId) {
      if (roundsAfter <= MAX_ELISION_ROUNDS && bytesAfter <= MAX_ELISION_BYTES) {
        const valid = all.get(message.toolCallId);
        recent.set(message.toolCallId, valid === message ? message : undefined);
      }
    }
    bytesAfter += Buffer.byteLength(message.content, 'utf8');
    if (message.role === 'assistant' && message.toolCalls?.length) roundsAfter++;
    if (roundsAfter > MAX_ELISION_ROUNDS || bytesAfter > MAX_ELISION_BYTES) break;
  }
  return recent;
}

interface Projection {
  sourceHash: string;
  content: string;
  dependencies: ReadonlyMap<string, string>;
  pending: boolean;
}

export interface ReadInvocation {
  snapshot: ReadVisibilitySnapshot;
  complete(result: ToolResult): void;
}

/** Bản chiếu tạm cho một hội thoại đang chạy; kết quả bền vững luôn giữ đủ toàn bộ trang. */
export class ReadVisibility {
  private readonly projections = new Map<string, Projection>();

  request(messages: readonly Message[]): (callId: string) => ReadInvocation {
    let reads: ReturnType<typeof recentReadsById> | undefined;
    return callId => {
      const visible = (reads ??= recentReadsById(messages));
      const matched = new Map<string, string>();
      let staged: Projection | undefined;
      const retain = (dependencies: readonly string[]) =>
        !visible.has(callId) && dependencies.length > 0 && dependencies.every(id => matched.has(id));
      return {
        snapshot: {
          scope: this,
          visible(id, bodyHash) {
            const producer = visible.get(id);
            if (id === callId || !producer || !matchesBody(producer.content, bodyHash)) return;
            matched.set(id, bodyHash);
            // Khả năng truy xuất archive và quyền hạn có thể thay đổi giữa các request.
            return {};
          },
          retain,
          project(sourceHash, content, dependencies) {
            if (!retain(dependencies)) return false;
            staged = {
              sourceHash,
              content,
              dependencies: new Map(dependencies.map(id => [id, matched.get(id)!])),
              pending: true,
            };
            return true;
          },
        },
        complete: result => {
          this.projections.delete(callId);
          if (!staged || result.status !== 'ok' || result.attachments?.length) return;
          const suffix = result.content.match(ARCHIVE_SUFFIX);
          if (!suffix || suffix[1] !== result.evidenceOutputId) return;
          const body = result.content.slice(0, suffix.index);
          // Adapter có thể nối thêm ngữ cảnh dự án hoặc cắt kết quả; giữ nguyên toàn bộ phản hồi của chúng.
          if (hash(body) !== staged.sourceHash) return;
          const content = staged.content + suffix[0];
          this.projections.set(callId, {...staged, sourceHash: hash(result.content), content});
          if (this.projections.size > MAX_PROJECTIONS) {
            this.projections.delete(this.projections.keys().next().value!);
          }
        },
      };
    };
  }

  project(history: Message[], exactPrefixLength: number) {
    const pinned = new Set<string>();
    const presented: string[] = [];
    if (!this.projections.size) return {messages: history, pinned, presented};
    const reads = allReadsById(history);
    const earlier = new Map<string, Message>();
    const localHashes = new Map<string, string>();
    const hashCached = (text: string): string => {
      let digest = localHashes.get(text);
      if (digest === undefined) {
        digest = hash(text);
        localHashes.set(text, digest);
      }
      return digest;
    };
    const messages = history.map((message, index) => {
      const id = message.toolCallId;
      if (!id || reads.get(id) !== message) return message;
      const projection = index >= exactPrefixLength ? this.projections.get(id) : undefined;
      if (projection && hashCached(message.content) === projection.sourceHash) {
        let depsOk = true;
        for (const [producer, digest] of projection.dependencies) {
          const source = earlier.get(producer);
          if (!source || !matchesBody(source.content, digest, hashCached)) {
            depsOk = false;
            break;
          }
        }
        if (depsOk) {
          if (projection.pending) for (const producer of projection.dependencies.keys()) pinned.add(producer);
          presented.push(id);
          return {...message, content: projection.content};
        }
      }
      earlier.set(id, message);
      return message;
    });
    return {messages: presented.length ? messages : history, pinned, presented};
  }

  presented(callIds: readonly string[]): void {
    for (const id of callIds) {
      const projection = this.projections.get(id);
      if (projection) projection.pending = false;
    }
  }
}
