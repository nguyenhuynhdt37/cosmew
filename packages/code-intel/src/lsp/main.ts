import {extname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {FutrynError} from '@cosmew/contracts';
import type {ResolvedPath} from '@cosmew/workspace';
import type {LspClient} from './client';
import {LspServerLifecycle} from './lifecycle';
import {SERVERS, projectRoot, specFor} from './servers';
import {diffNewErrors, type LspDiagnostic, type LspManagerOptions, type LspStatus, type ServerSpec} from './types';
import {LspDocumentWatcher} from './watcher';

/**
 * Các language server cho một workspace (ADR 0043): khởi tạo lười theo (ngôn ngữ, thư mục gốc dự án),
 * tối đa mỗi loại một tiến trình; khởi động lại có backoff tối đa 3 lần; dừng sau 10 phút nhàn rỗi.
 * Tệp mở đã được cấp quyền sẽ đồng bộ lại trước yêu cầu và qua watcher đệ quy có gộp sự kiện.
 * Khi không có hỗ trợ watcher thì fallback sang đồng bộ tại thời điểm gửi yêu cầu.
 */
export class LspManager {
  private readonly documentWatcher: LspDocumentWatcher;
  private readonly lifecycle: LspServerLifecycle;

  constructor(private readonly options: LspManagerOptions) {
    this.documentWatcher = new LspDocumentWatcher(options);
    this.lifecycle = new LspServerLifecycle(options, this.documentWatcher);
  }

  available(): boolean {
    return !this.lifecycle.isClosed && !!this.options.launch && this.options.available?.() !== false;
  }

  /** Xác định server nào sẽ xử lý tệp mà không khởi động nó. */
  status(file: ResolvedPath): LspStatus {
    const spec = specFor(file.relative, this.options.servers ?? SERVERS);
    if (!spec)
      return {
        ok: false,
        reason: 'no-server-for-language',
        message: `No language server is configured for ${extname(file.relative) || 'this file'}.`,
      };
    if (!this.available())
      return {
        ok: false,
        reason: 'unavailable',
        message: 'Language servers need the native command sandbox, which is not available on this host.',
      };
    const workingRoot = file.root || this.options.workspace.root;
    const root = projectRoot(file.absolute, this.options.workspace.root, spec, workingRoot);
    const entry = this.lifecycle.getEntry(`${spec.id}\0${root}`);
    if (entry?.failed) {
      if (entry.failedUntil !== undefined && Date.now() >= entry.failedUntil) {
        entry.failed = undefined;
        entry.failedUntil = undefined;
        entry.restarts = 0;
        entry.startFailures = 0;
      } else {
        return {ok: false, reason: 'crashed', message: entry.failed};
      }
    }
    if (!entry?.client && !spec.commands(root, this.options.workspace.root, workingRoot).length)
      return {
        ok: false,
        reason: 'not-installed',
        message: `No ${spec.id} language server found. Install it: ${spec.install}.`,
      };
    return {ok: true, spec, root};
  }

  private async useClient<T>(
    file: ResolvedPath,
    signal: AbortSignal | undefined,
    use: (client: LspClient, spec: ServerSpec) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    const status = this.status(file);
    if (!status.ok) throw Object.assign(new FutrynError('RUNTIME_UNAVAILABLE'), {lspMessage: status.message});
    const workingRoot = file.root || this.options.workspace.root;
    const entry = this.lifecycle.getOrCreateEntry(
      `${status.spec.id}\0${status.root}`,
      status.spec,
      status.root,
      workingRoot,
    );
    entry.users++;
    try {
      let client = entry.client;
      if (client && !client.connection.closed) this.lifecycle.touch(entry);
      else client = await this.lifecycle.ensureStarted(entry, signal);
      return await use(client, entry.spec);
    } finally {
      this.lifecycle.releaseUser(entry);
    }
  }

  /** Thực hiện một yêu cầu trên tệp (đã được dispatcher cấp quyền). */
  async request<T>(
    file: ResolvedPath,
    method: string,
    params: (uri: string, text: string) => unknown,
    signal?: AbortSignal,
  ): Promise<{result: T; text: string}> {
    return this.useClient(file, signal, async (client, spec) => {
      const {uri, text} = this.documentWatcher.syncFile(client, spec, file);
      const result = await client.request<T>(method, params(uri, text), signal);
      return {result, text};
    });
  }

  /** Yêu cầu phạm vi toàn workspace do server phụ trách ngôn ngữ của `anchor` xử lý. */
  async workspaceRequest<T>(anchor: ResolvedPath, method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    return this.useClient(anchor, signal, (client, spec) => {
      this.documentWatcher.syncFile(client, spec, anchor);
      return client.request<T>(method, params, signal);
    });
  }

  /** Snapshot tài liệu đồng bộ gần nhất mà server giữ cho `anchor`, không khởi động tiến trình. */
  syncedDocument(anchor: ResolvedPath, targetAbsolute: string): {version: number; text: string} | undefined {
    const status = this.status(anchor);
    if (!status.ok) return undefined;
    const client = this.lifecycle.getEntry(`${status.spec.id}\0${status.root}`)?.client;
    if (!client || client.connection.closed) return undefined;
    return client.documentState(pathToFileURL(targetAbsolute).href);
  }

  /** Danh sách chẩn đoán server đã phát hành cho một tệp, không khởi động tiến trình. */
  knownErrors(file: ResolvedPath): LspDiagnostic[] | undefined {
    const status = this.status(file);
    if (!status.ok) return undefined;
    const client = this.lifecycle.getEntry(`${status.spec.id}\0${status.root}`)?.client;
    return client?.knownDiagnostics(pathToFileURL(file.absolute).href)?.filter(d => (d.severity ?? 1) === 1);
  }

  /**
   * Lỗi phát sinh sau chỉnh sửa (kế hoạch W4, OpenCode v1 `edit.ts`): đồng bộ nội dung mới, chờ
   * server đẩy chẩn đoán (debounce, tối đa 3 giây) và trả về các lỗi ERROR chưa có trong `before`
   * (so sánh theo message, source và code để lỗi chỉ đổi dòng không bị coi là mới). Tối đa 20 mục.
   * Trả về undefined khi không có server nào hỗ trợ tệp.
   */
  async newErrors(file: ResolvedPath, before: LspDiagnostic[] | undefined, signal?: AbortSignal) {
    if (!this.status(file).ok) return undefined;
    let acquired = false;
    const found = await this.useClient(file, signal, async (client, spec) => {
      acquired = true;
      const since = client.seq;
      const {uri, text, changed} = this.documentWatcher.syncFile(client, spec, file);
      const after =
        (!changed ? client.knownDiagnostics(uri) : undefined) ?? (await client.waitForDiagnostics(uri, since, signal));
      return {after, text};
    }).catch(error => {
      if (!acquired) return undefined;
      throw error;
    });
    if (!found) return undefined;
    const {after, text} = found;
    if (!after) return undefined;
    const {errors, more} = diffNewErrors(after, before);
    return {errors, more, text};
  }

  async shutdown(): Promise<void> {
    await this.lifecycle.shutdown();
  }
}
