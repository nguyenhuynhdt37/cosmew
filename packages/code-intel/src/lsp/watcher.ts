import {watch, type FSWatcher} from 'node:fs';
import {dirname, extname, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {FutrynError} from '@cosmew/contracts';
import {ignoredDirectory, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import type {LspClient} from './client';
import {LSP_LIMITS, type ServerSpec} from './types';

export interface LspWatcherOptions {
  workspace: WorkspaceRoot;
  /** Đánh giá lại policy đọc trước khi đồng bộ nền; nếu không truyền sẽ tắt việc đọc nền. */
  canRead?(file: ResolvedPath): boolean;
}

/**
 * Đồng bộ các tệp đang mở từ đĩa sang LSP client và giữ tài liệu đã cấp quyền luôn mới
 * qua watcher đệ quy có gộp sự kiện. Nếu thiếu hỗ trợ watcher sẽ fallback sang đồng bộ khi gửi yêu cầu.
 */
export class LspDocumentWatcher {
  private closed = false;
  private watcher?: FSWatcher;
  private readonly watching = new Map<string, {client: LspClient; spec: ServerSpec; absolute: string}>();
  private readonly changed = new Set<string>();
  private watchTimer?: ReturnType<typeof setTimeout>;
  private readonly ignoredCache = new Map<string, {ignored: boolean; expiresAt: number}>();

  constructor(private readonly options: LspWatcherOptions) {}

  private isIgnoredDir(dir: string): boolean {
    const now = Date.now();
    const cached = this.ignoredCache.get(dir);
    if (cached && cached.expiresAt > now) return cached.ignored;
    const ignored = ignoredDirectory(this.options.workspace, dir);
    if (this.ignoredCache.size >= 2048) this.ignoredCache.clear();
    this.ignoredCache.set(dir, {ignored, expiresAt: now + 5000});
    return ignored;
  }

  /** Đọc lại tệp từ đĩa và đồng bộ lên server. */
  syncFile(client: LspClient, spec: ServerSpec, file: ResolvedPath): {uri: string; text: string; changed: boolean} {
    const {bytes, size} = this.options.workspace.readBytes(file, LSP_LIMITS.maxSyncFileBytes);
    if (size > LSP_LIMITS.maxSyncFileBytes) {
      throw Object.assign(new FutrynError('INVALID_INPUT'), {
        lspMessage: `${file.relative} exceeds the ${Math.floor(LSP_LIMITS.maxSyncFileBytes / (1024 * 1024))} MiB LSP file size limit.`,
      });
    }
    const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
    const uri = pathToFileURL(file.absolute).href;
    const changed = client.sync(uri, spec.languageId(extname(file.relative).toLowerCase()), text);
    if (this.options.canRead && !isAbsolute(file.relative) && !this.isIgnoredDir(dirname(file.relative))) {
      for (const [path, open] of this.watching) {
        if (open.client.connection.closed || !open.client.isOpen(pathToFileURL(open.absolute).href))
          this.watching.delete(path);
      }
      this.watching.set(file.relative, {client, spec, absolute: file.absolute});
      this.startWatcher();
    }
    return {uri, text, changed};
  }

  unwatchClient(client: LspClient): void {
    for (const [path, open] of this.watching) {
      if (open.client !== client) continue;
      this.watching.delete(path);
      this.changed.delete(path);
    }
    this.stopUnusedWatcher();
  }

  close(): void {
    this.closed = true;
    this.watcher?.close();
    this.watcher = undefined;
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watchTimer = undefined;
    this.watching.clear();
    this.changed.clear();
    this.ignoredCache.clear();
  }

  private stopUnusedWatcher(): void {
    if (this.watching.size) return;
    this.watcher?.close();
    this.watcher = undefined;
    clearTimeout(this.watchTimer);
    this.watchTimer = undefined;
  }

  private startWatcher(): void {
    if (this.watcher || this.closed) return;
    try {
      this.watcher = watch(this.options.workspace.root, {recursive: true}, (_event, name) => {
        const path = name?.toString().replace(/\\/g, '/');
        if (!path || !this.watching.has(path)) return;
        this.changed.add(path);
        if (this.watchTimer) clearTimeout(this.watchTimer);
        this.watchTimer = setTimeout(() => this.flushChanges(), 50);
        this.watchTimer.unref?.();
      });
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = undefined;
      });
      this.watcher.unref();
    } catch {
      /* watcher không được hỗ trợ: các yêu cầu vẫn đồng bộ tệp hiện tại */
    }
  }

  private flushChanges(): void {
    this.watchTimer = undefined;
    if (this.closed) return;
    for (const path of this.changed) {
      const open = this.watching.get(path);
      if (!open) continue;
      try {
        const file = this.options.workspace.resolve(path);
        const uri = pathToFileURL(file.absolute).href;
        if (
          file.kind !== 'file' ||
          open.client.connection.closed ||
          !open.client.isOpen(uri) ||
          !this.options.canRead?.(file) ||
          this.isIgnoredDir(dirname(path))
        ) {
          open.client.closeDocument(uri);
          this.watching.delete(path);
          continue;
        }
        this.syncFile(open.client, open.spec, file);
      } catch {
        open.client.closeDocument(pathToFileURL(open.absolute).href);
        this.watching.delete(path);
      }
    }
    this.changed.clear();
    this.stopUnusedWatcher();
  }
}
