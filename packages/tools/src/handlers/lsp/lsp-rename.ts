import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {LSP_LIMITS, lspFailureMessage, offsetAt} from '@cosmew/code-intel';
import {contentHash, WorkspaceDenied, type WriteTarget} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {PatchError} from '../../patch/parser';
import {ApplyPatchRuntime} from '../../runtimes/apply-patch';
import type {ReadLedger} from '../../runtimes/read-ledger';
import {locateWorkspaceWriteTarget, resolveWorkspacePath} from '../../working-roots';
import type {PreparedTool, ToolHandler} from '../types';
import {lspRenameDescriptor, position, refuse, renameInput, type TextEdit} from './lsp-types-format';

export {lspRenameDescriptor} from './lsp-types-format';

/** WorkspaceEdit → chỉnh sửa văn bản từng tệp + phiên bản kỳ vọng tùy chọn; từ chối tạo/đổi tên/xóa tệp. */
function workspaceEdits(
  edit: unknown,
):
  | {changes: Map<string, TextEdit[]>; versions: Map<string, number>}
  | {code: 'INVALID_PATCH' | 'UNSUPPORTED'; message: string} {
  const out = new Map<string, TextEdit[]>();
  const versions = new Map<string, number>();
  if (edit === null || edit === undefined) return {changes: out, versions};
  if (!edit || typeof edit !== 'object' || Array.isArray(edit))
    return {code: 'INVALID_PATCH', message: 'The language server returned an invalid WorkspaceEdit.'};
  const value = edit as {changes?: unknown; documentChanges?: unknown};
  const range = z.object({
    start: z.object({line: z.number().int().nonnegative(), character: z.number().int().nonnegative()}),
    end: z.object({line: z.number().int().nonnegative(), character: z.number().int().nonnegative()}),
  });
  const editsSchema = z.array(z.object({range, newText: z.string()})).max(10000);
  if (value.changes !== undefined) {
    if (!value.changes || typeof value.changes !== 'object' || Array.isArray(value.changes))
      return {code: 'INVALID_PATCH', message: 'The language server returned invalid changes.'};
    for (const [uri, edits] of Object.entries(value.changes)) {
      const checked = editsSchema.safeParse(edits);
      if (!checked.success) return {code: 'INVALID_PATCH', message: 'The language server returned invalid text edits.'};
      out.set(uri, [...(out.get(uri) ?? []), ...checked.data]);
    }
  }
  if (value.documentChanges !== undefined) {
    if (!Array.isArray(value.documentChanges))
      return {code: 'INVALID_PATCH', message: 'The language server returned invalid document changes.'};
    for (const change of value.documentChanges) {
      if (!change || typeof change !== 'object')
        return {code: 'INVALID_PATCH', message: 'The language server returned an invalid document change.'};
      if ('kind' in change)
        return {
          code: 'UNSUPPORTED',
          message: 'The rename would create, move or delete files; Cosmew only applies text edits.',
        };
      const checked = z
        .object({
          textDocument: z.object({uri: z.string(), version: z.number().int().nullable().optional()}),
          edits: editsSchema,
        })
        .safeParse(change);
      if (!checked.success)
        return {code: 'INVALID_PATCH', message: 'The language server returned an invalid document edit.'};
      const uri = checked.data.textDocument.uri;
      if (typeof checked.data.textDocument.version === 'number') {
        versions.set(uri, checked.data.textDocument.version);
      }
      out.set(uri, [...(out.get(uri) ?? []), ...checked.data.edits]);
    }
  }
  return {changes: out, versions};
}

function applyEdits(text: string, edits: TextEdit[]): string {
  const lines = text.split('\n');
  const lineBody = (lineIndex: number) => (lines[lineIndex] ?? '').replace(/\r$/, '');
  const valid = (p: {line: number; character: number}) => {
    if (!p || !Number.isInteger(p.line) || !Number.isInteger(p.character)) return false;
    if (p.line < 0 || p.line >= lines.length) return false;
    const body = lineBody(p.line);
    if (p.character < 0 || p.character > body.length) return false;
    return !(
      p.character > 0 &&
      p.character < body.length &&
      /[\uD800-\uDBFF]/.test(body[p.character - 1]!) &&
      /[\uDC00-\uDFFF]/.test(body[p.character]!)
    );
  };
  for (const edit of edits) {
    if (
      !edit ||
      typeof edit.newText !== 'string' ||
      !edit.range ||
      !valid(edit.range.start) ||
      !valid(edit.range.end) ||
      offsetAt(text, edit.range.end) < offsetAt(text, edit.range.start)
    )
      throw new PatchError('INVALID_PATCH', 'The language server returned an invalid edit range.');
  }
  const sorted = edits
    .map(edit => ({start: offsetAt(text, edit.range.start), end: offsetAt(text, edit.range.end), text: edit.newText}))
    .sort((a, b) => b.start - a.start);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i]!.end > sorted[i - 1]!.start)
      throw new PatchError('INVALID_PATCH', 'The language server returned overlapping edits.');
  let out = text;
  for (const edit of sorted) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

export function lspRenameHandler(options: ToolDispatcherOptions, ledger?: ReadLedger): ToolHandler {
  const runtime = new ApplyPatchRuntime(options);
  return {
    descriptor: lspRenameDescriptor,
    available: () => options.codeIntel?.available() === true && runtime.available(),
    discoverable: options.codeIntelDiscoverable
      ? () => options.codeIntelDiscoverable!() && runtime.available()
      : undefined,
    unavailable: {
      status: 'error',
      code: 'LSP_UNAVAILABLE',
      content: 'Language servers need the native command sandbox, which is not available on this host.',
    },
    prepare(args) {
      const parsed = renameInput.safeParse(args);
      if (!parsed.success) return refuse('INVALID_INPUT', 'Expected {path, line, character, newName}.');
      const input = parsed.data;
      const file = resolveWorkspacePath(options, input.path);
      if (file.kind !== 'file') return refuse('INVALID_INPUT', `${file.relative} is not a file.`);
      const status = options.codeIntel!.status(file);
      if (!status.ok) return refuse('LSP_UNAVAILABLE', status.message);
      return {
        kind: 'deferred',
        file,
        // Không bao giờ được gọi: orchestrator thực thi trực tiếp kết quả trả về từ `resolve`.
        execute: () => refuse('INVALID_STATE', 'Rename was not resolved.'),
        resolve: async (signal): Promise<PreparedTool | ToolOutput> => {
          let result: unknown;
          let sourceText: string;
          try {
            ({result, text: sourceText} = await options.codeIntel!.request<unknown>(
              file,
              'textDocument/rename',
              (uri, text) => ({
                textDocument: {uri},
                position: position(text, input.line, input.character),
                newName: input.newName,
              }),
              signal,
            ));
          } catch (error) {
            if (signal?.aborted) throw error;
            return refuse(
              'LSP_FAILED',
              lspFailureMessage(error) ?? 'The language server could not rename this symbol.',
            );
          }
          const parsedEdits = workspaceEdits(result);
          if ('code' in parsedEdits) return refuse(parsedEdits.code, parsedEdits.message);
          if (!parsedEdits.changes.size)
            return refuse('NO_CHANGE', 'The language server found nothing to rename here.');
          const byPath = new Map<string, TextEdit[]>();
          const targetsByPath = new Map<string, WriteTarget>();
          const versionsByPath = new Map<string, number>();
          for (const [uri, list] of parsedEdits.changes) {
            let absolute: string;
            try {
              absolute = fileURLToPath(uri);
            } catch {
              return refuse('INVALID_PATCH', 'The language server returned an invalid file URI.');
            }
            let target: WriteTarget;
            try {
              target = locateWorkspaceWriteTarget(options, absolute);
            } catch (error) {
              if (error instanceof WorkspaceDenied)
                return {
                  status: 'denied',
                  code: 'DENIED',
                  content:
                    error.reason === 'outside-workspace'
                      ? 'The rename would change files outside the workspace. Nothing was changed.'
                      : 'The rename touches protected files. Nothing was changed.',
                };
              throw error;
            }
            const path = target.key;
            byPath.set(path, [...(byPath.get(path) ?? []), ...list]);
            targetsByPath.set(path, target);
            const expectedVersion = parsedEdits.versions.get(uri);
            if (expectedVersion !== undefined) versionsByPath.set(path, expectedVersion);
          }
          try {
            const anchorRead = options.workspace.readBytes(file, LSP_LIMITS.maxSyncFileBytes);
            if (
              anchorRead.size > LSP_LIMITS.maxSyncFileBytes ||
              new TextDecoder('utf-8', {ignoreBOM: true}).decode(anchorRead.bytes) !== sourceText
            )
              throw new PatchError('STALE_PATCH', 'The source file changed while preparing rename. Retry.');

            let anchorKey: string;
            try {
              anchorKey = locateWorkspaceWriteTarget(options, file.absolute).key;
            } catch {
              anchorKey = file.relative;
            }

            // Ghi nhận nội dung đồng bộ kỳ vọng cho mọi tệp đích trong WorkspaceEdit.
            const expectedByPath = new Map<string, string>();
            expectedByPath.set(anchorKey, sourceText);
            for (const [path, target] of targetsByPath) {
              if (target.absolute === file.absolute) {
                expectedByPath.set(path, sourceText);
              }
              const synced = options.codeIntel!.syncedDocument?.(file, target.absolute);
              const expectedVersion = versionsByPath.get(path);
              if (expectedVersion !== undefined && (!synced || synced.version !== expectedVersion)) {
                throw new PatchError(
                  'STALE_PATCH',
                  `The file ${path} changed version while the language server was preparing the rename. Retry.`,
                );
              }
              if (synced && !expectedByPath.has(path)) {
                expectedByPath.set(path, synced.text);
              }
            }

            const plan = runtime.verifyFiles([...byPath.keys()], (path, before) => {
              const target = targetsByPath.get(path);
              const expected = expectedByPath.get(path);
              if ((path === anchorKey || target?.absolute === file.absolute) && before !== sourceText)
                throw new PatchError(
                  'STALE_PATCH',
                  'The source file changed while the language server was preparing the rename. Retry.',
                );
              if (expected !== undefined && before !== expected)
                throw new PatchError(
                  'STALE_PATCH',
                  `The file ${path} changed while the language server was preparing the rename. Retry.`,
                );
              if (ledger && ledger.check(path, contentHash(before)) === 'stale')
                throw new PatchError('STALE_PATCH', `The file ${path} changed since it was last read. Retry.`);
              return applyEdits(before, byPath.get(path)!);
            });
            return {
              kind: 'patch',
              plan,
              runtime,
              execute: async s => {
                const outcome = await runtime.apply(plan, s);
                if (ledger) {
                  for (const change of plan.changes) {
                    const key = change.snapshot.identity ?? change.snapshot.path;
                    if (outcome.status === 'ok' && change.after !== null) ledger.record(key, change.after);
                    else ledger.forget(key);
                  }
                }
                return outcome;
              },
            };
          } catch (error) {
            if (error instanceof PatchError) return refuse(error.code, error.message);
            if (error instanceof WorkspaceDenied) throw error;
            return {
              status: 'denied',
              code: 'DENIED',
              content: 'The rename touches protected files. Nothing was changed.',
            };
          }
        },
      };
    },
  };
}
