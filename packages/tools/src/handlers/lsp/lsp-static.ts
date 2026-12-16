import {dirname} from 'node:path';
import {
  buildRepoMap,
  extractFileOutline,
  formatDocumentOutline,
  REPO_MAP_LIMITS,
  searchStaticWorkspaceSymbols,
} from '@cosmew/code-intel';
import {looksBinary, type ResolvedPath} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {outsideWorkingDirectories, readTargetDecision, resolveWorkspacePath} from '../../working-roots';

export function readStaticOutlineFile(options: ToolDispatcherOptions, file: ResolvedPath): ToolOutput {
  const {bytes, size} = options.workspace.readBytes(file, REPO_MAP_LIMITS.maxFileBytes);
  if (size > REPO_MAP_LIMITS.maxFileBytes)
    return {
      status: 'ok',
      target: file.relative,
      content: `[static] ${file.relative} exceeds ${Math.floor(REPO_MAP_LIMITS.maxFileBytes / 1024)} KiB static outline cap.`,
    };
  if (looksBinary(bytes))
    return {
      status: 'ok',
      target: file.relative,
      content: `[static] ${file.relative} appears to be a binary file; no symbols.`,
    };
  const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
  const lines = formatDocumentOutline(extractFileOutline(text, file.relative));
  return {
    status: 'ok',
    target: file.relative,
    content: lines.length ? `[static] ${file.relative}\n${lines.join('\n')}` : '[static] No symbols.',
  };
}

export function staticWorkspaceSymbolRoot(options: ToolDispatcherOptions, file: ResolvedPath): ResolvedPath {
  if (file.root && file.root !== options.workspace.root) {
    for (const candidate of [file.root, dirname(file.absolute)]) {
      try {
        const resolved = resolveWorkspacePath(options, candidate);
        if (resolved.kind === 'directory') return resolved;
      } catch {
        /* thử ứng viên tiếp theo */
      }
    }
    return file;
  }
  return options.workspace.resolve('.');
}

function staticCanRead(options: ToolDispatcherOptions, root: ResolvedPath): (file: ResolvedPath) => boolean {
  const rootOutside = outsideWorkingDirectories(options, root.absolute);
  return file => {
    const decision = readTargetDecision(options, file);
    if (decision.effect === 'allow') return true;
    // Khi bên gọi cấp quyền tường minh cho việc quét thư mục bên ngoài, cho phép các tệp mã nguồn
    // thông thường trong thư mục đã duyệt đó nhưng vẫn từ chối tệp bí mật, .git và quy tắc deny.
    return rootOutside && decision.effect === 'ask' && decision.reason === 'outside-working-directories';
  };
}

export function runStaticRepoMap(
  options: ToolDispatcherOptions,
  target: ResolvedPath,
  query: string | undefined,
  signal?: AbortSignal,
): ToolOutput {
  const result = buildRepoMap({
    workspace: options.workspace,
    root: target,
    resolvePath: path => resolveWorkspacePath(options, path),
    canRead: staticCanRead(options, target),
    query,
    signal,
  });
  return {
    status: 'ok',
    target: target.relative,
    content: result.content,
    truncated: result.truncated || undefined,
  };
}

export function runStaticWorkspaceSymbols(
  options: ToolDispatcherOptions,
  target: ResolvedPath,
  query: string,
  signal?: AbortSignal,
): ToolOutput {
  const result = searchStaticWorkspaceSymbols({
    workspace: options.workspace,
    root: target,
    resolvePath: path => resolveWorkspacePath(options, path),
    canRead: staticCanRead(options, target),
    query,
    signal,
  });
  return {
    status: 'ok',
    target: target.relative,
    content: result.lines.length ? result.lines.join('\n') : 'No symbols.',
    truncated: result.truncated || undefined,
  };
}
