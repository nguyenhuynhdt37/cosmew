import type {Message} from '@cosmew/contracts';
import {contentHash} from '@cosmew/workspace';
import type {TextReadPage} from '../reading/read-text-page';
import {projectRead, readEvidence, type ReadEvidence, type ReadVisibilitySnapshot} from '../reading/read-visibility';

export interface HydratedWorkspaceFile {
  key: string;
  currentHash: string | null;
  currentLines?: string[];
}

const FILE_CHANGE_TOOL_NAMES = new Set(['write', 'edit', 'multiedit', 'apply_patch']);
const READ_HOST_SUFFIX_MARKERS = [
  '\n\n[Nested and path-scoped project instructions for files under these directories ',
  '\n\n[tool_output output_id=',
  '\n\n[tool_output unavailable: ',
  '\n\n[Hook context]\n',
] as const;

function stripHostReadSuffixes(content: string): string {
  let body = content;
  for (const marker of READ_HOST_SUFFIX_MARKERS) {
    const idx = body.indexOf(marker);
    if (idx !== -1) body = body.slice(0, idx);
  }
  return body;
}

function parseAppliedReceipt(content: string): {status?: unknown; changes?: unknown} | undefined {
  for (const candidate of [content, stripHostReadSuffixes(content)]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as {status?: unknown; changes?: unknown};
      }
    } catch {
      // Thử lại sau khi cắt bỏ chú thích host ở cuối khi chuỗi JSON thô phân tích thất bại.
    }
  }
  return undefined;
}

function extractFullReadLines(content: string, offset: unknown): string[] | undefined {
  if (
    content.startsWith('[error:') ||
    content.startsWith('[unchanged') ||
    content.startsWith('[Read elided') ||
    content.startsWith('[…') ||
    /^\[[^\]]*already in context:/.test(content)
  ) {
    return undefined;
  }
  const body = stripHostReadSuffixes(content);
  if (
    !body ||
    body.startsWith('[error:') ||
    body.includes('[unchanged since') ||
    body.includes('[Read elided') ||
    body.includes('[…') ||
    body.includes('\n\n[')
  ) {
    return undefined;
  }
  if (body === '[file has 0 lines; offset 1 is past the end]' && (offset === undefined || offset === 1)) {
    return [];
  }
  const rawRows = body.split('\n');
  const extracted: string[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const match = /^\s*(\d+)\t(.*)$/.exec(rawRows[i]!);
    if (!match || Number(match[1]) !== i + 1) return undefined;
    extracted.push(match[2]!);
  }
  if (!extracted.length || extracted.some(line => line.endsWith('… [line truncated]'))) return undefined;
  return extracted;
}

export interface ReadCounters {
  reads: number;
  elided: number;
  partial: number;
  delta: number;
  /** Số byte thân kết quả ròng tiết kiệm được, trước khi dispatcher gắn phần archive. */
  bytesSaved: number;
  diskBytesSaved: number;
}

const MAX_EVIDENCE = 64;

/**
 * Ghi nhận các phiên bản file model thực sự đã thấy (ADR 0038). `edit` và `write` chỉ được sửa
 * file hiện hữu khi nội dung hiện tại khớp chính xác phiên bản model đã đọc hoặc ghi trong
 * dispatcher này, nên thay đổi không bao giờ dựa trên phỏng đoán hay nội dung đã bị sửa ngoài.
 * Hàm băm dùng cùng kiểu giải mã như snapshot ghi (UTF-8, giữ BOM).
 */
export class ReadLedger {
  private readonly seen = new Map<string, string>();
  private readonly visible = new WeakMap<object, Map<string, ReadEvidence>>();
  private readonly counters: ReadCounters = {
    reads: 0,
    elided: 0,
    partial: 0,
    delta: 0,
    bytesSaved: 0,
    diskBytesSaved: 0,
  };

  constructor(readonly readElision = false) {}

  readCounters(): Readonly<ReadCounters> {
    return {...this.counters};
  }

  countRead(): void {
    this.counters.reads++;
  }

  /** Tách bạch độc lập giữa chốt chặn chỉnh sửa và bằng chứng hiển thị cho model. */
  renderRead(
    page: TextReadPage,
    file: {relative: string; absolute: string},
    redact: (s: string) => string,
    visibility?: {snapshot: ReadVisibilitySnapshot; sessionId: string; callId: string; force?: boolean},
  ): typeof page.outcome & {archiveReadProjection?: true} {
    this.counters.diskBytesSaved += page.diskBytesSaved;
    const original = page.outcome;
    if (!visibility || !page.eligible || !page.lines.length || redact(original.content) !== original.content)
      return original;

    const {snapshot, sessionId, callId, force} = visibility;
    let entries = this.visible.get(snapshot.scope);
    if (!entries) this.visible.set(snapshot.scope, (entries = new Map()));
    // Call ID bị dùng lại không thể tham chiếu đơn trị về kết quả trước đó.
    entries.delete(callId);
    const projection = force
      ? undefined
      : projectRead(page, entries, snapshot, file.absolute, file.relative, sessionId);
    const projected =
      projection && redact(projection.content) === projection.content && accept(snapshot, original.content, projection)
        ? projection
        : undefined;
    const durable = !!snapshot.project;
    const content = durable ? original.content : (projected?.content ?? original.content);
    const lines = durable ? page.lines : (projected?.lines ?? page.lines);
    if (lines.length) {
      entries.set(callId, readEvidence(page, file.absolute, sessionId, content, lines));
      if (entries.size > MAX_EVIDENCE) entries.delete(entries.keys().next().value!);
    }
    if (!projected) return original;
    this.counters[projected.kind]++;
    this.counters.bytesSaved += Math.max(0, Buffer.byteLength(original.content) - Buffer.byteLength(projected.content));
    if (durable) return {...original, bytes: undefined, archiveReadProjection: true};
    // Nội dung đã chiếu (projected) không bao giờ được thiết lập hoặc làm mới quyền chỉnh sửa.
    return {ok: true, content, truncated: original.truncated};
  }

  recordBytes(path: string, bytes: Uint8Array): void {
    this.recordHash(path, contentHash(new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes)));
  }

  recordHash(path: string, hash: string): void {
    this.seen.set(path, hash);
  }

  record(path: string, content: string): void {
    this.seen.set(path, contentHash(content));
  }

  recordEdit(path: string, after: string, _beforeHash?: string | null, _sessionId?: string): void {
    this.record(path, after);
  }

  forget(path: string): void {
    this.seen.delete(path);
  }

  clear(): void {
    this.seen.clear();
  }

  /**
   * Khởi tạo lại trạng thái độ mới của lượt đọc từ lịch sử session đã lưu sau khi khởi động lại hoặc nối tiếp
   * backend để các file từng đọc/sửa vẫn sửa được mà không bỏ qua kiểm tra file cũ (ADR 0038).
   */
  hydrateFromMessages(
    messages: readonly Message[],
    resolveWorkspaceFile: (rawPath: string) => HydratedWorkspaceFile | undefined,
  ): void {
    const calls = new Map<string, {name: string; input: Record<string, unknown> | undefined}>();
    for (const message of messages) {
      if (message.role === 'assistant' && message.toolCalls) {
        for (const call of message.toolCalls) {
          const input =
            call.input && typeof call.input === 'object' && !Array.isArray(call.input)
              ? (call.input as Record<string, unknown>)
              : undefined;
          calls.set(call.id, {name: call.name, input});
        }
        continue;
      }
      if (message.role !== 'tool' || !message.toolCallId) continue;
      const call = calls.get(message.toolCallId);
      if (!call || (message.toolName && message.toolName !== call.name)) continue;

      if (FILE_CHANGE_TOOL_NAMES.has(call.name)) {
        const parsed = parseAppliedReceipt(message.content);
        if (parsed?.status !== 'applied' || !Array.isArray(parsed.changes)) continue;
        for (const change of parsed.changes) {
          if (!change || typeof change !== 'object') continue;
          const entry = change as {path?: unknown; action?: unknown; afterHash?: unknown};
          if (typeof entry.path !== 'string') continue;
          const target = resolveWorkspaceFile(entry.path);
          if (!target) continue;
          if (entry.action === 'delete' || entry.afterHash === null) {
            this.forget(target.key);
          } else if (typeof entry.afterHash === 'string' && /^[0-9a-f]{64}$/.test(entry.afterHash)) {
            this.recordHash(target.key, entry.afterHash);
          }
        }
        continue;
      }

      if (call.name !== 'read') continue;
      const rawPath = call.input?.path;
      if (typeof rawPath !== 'string' || !rawPath) continue;
      if (typeof call.input?.column === 'number' || typeof call.input?.cursor === 'string') continue;

      const extractedLines = extractFullReadLines(message.content, call.input?.offset);
      if (extractedLines === undefined) continue;
      const target = resolveWorkspaceFile(rawPath);
      if (!target) continue;

      const matchesDisk =
        target.currentHash !== null &&
        target.currentLines !== undefined &&
        extractedLines.length === target.currentLines.length &&
        extractedLines.every((line, index) => line === target.currentLines![index]);

      if (matchesDisk) {
        this.recordHash(target.key, target.currentHash!);
      } else if (target.currentHash !== null) {
        // Ghi nhận digest đã cũ thay vì xoá bỏ để thao tác sửa trả về lỗi FILE_CHANGED_SINCE_READ.
        const staleHash = contentHash(extractedLines.join('\n') + '\n.__cosmew_hydrated_stale__');
        this.recordHash(target.key, staleHash === target.currentHash ? `stale:${staleHash}` : staleHash);
      }
    }
  }

  /** `unread` khi chưa từng đọc, `stale` khi file đã thay đổi kể từ lần cuối model thấy. */
  check(path: string, currentHash: string): 'current' | 'unread' | 'stale' {
    const seen = this.seen.get(path);
    if (seen === undefined) return 'unread';
    return seen === currentHash ? 'current' : 'stale';
  }
}

function accept(
  snapshot: ReadVisibilitySnapshot,
  original: string,
  projection: NonNullable<ReturnType<typeof projectRead>>,
) {
  try {
    if (
      snapshot.project &&
      projection.kind !== 'elided' &&
      Buffer.byteLength(projection.content) >= Buffer.byteLength(original)
    )
      return false;
    if (snapshot.retain(projection.dependencies) !== true) return false;
    return (
      !snapshot.project || snapshot.project(contentHash(original), projection.content, projection.dependencies) === true
    );
  } catch {
    return false;
  }
}
