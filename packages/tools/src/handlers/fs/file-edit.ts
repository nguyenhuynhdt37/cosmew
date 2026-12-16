import {z} from 'zod';
import {
  MAX_PATCH_FILE_BYTES,
  WorkspaceDenied,
  WriteBoundaryError,
  contentHash,
  type WriteTarget,
} from '@cosmew/workspace';
import {type ToolDispatcherOptions, type ToolOutput} from '../../context/types';
import {locateWorkspaceWriteTarget} from '../../working-roots';
import {PatchError, unifiedDiff} from '../../patch/parser';
import {ApplyPatchRuntime, isReadOnlyWriteMode, needsPreReadWriteAuth} from '../../runtimes/apply-patch';
import type {ReadLedger} from '../../runtimes/read-ledger';
import type {PreparedTool, ToolHandler} from '../types';
import {
  applyMultiEdit,
  buildEditMissHint,
  editStepInput,
  editTooLarge,
  MAX_CONTENT_BYTES,
  replaceText,
} from './file-edit-core';

export {applyMultiEdit, buildEditMissHint, replaceText};

/**
 * `edit`, `multiedit` và `write` đều biên dịch thành kế hoạch patch một tệp (ADR 0038), nên dùng
 * chung policy đường dẫn, phê duyệt kèm full diff, kiểm tra lại và biên nhận của apply_patch.
 * Tệp có sẵn chỉ được sửa sau khi model đã đọc nội dung hiện tại của nó (ReadLedger).
 */
const path = z.string().min(1).max(1024);

export const editDescriptor = {
  name: 'edit',
  description:
    'Read UTF-8 first. No line numbers; LF (keeps CRLF). Unique match unless replace_all. External paths ask.',
  capability: 'fs.write' as const,
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string'},
      old_string: {type: 'string'},
      new_string: {type: 'string'},
      replace_all: {type: 'boolean'},
    },
    required: ['path', 'old_string', 'new_string'],
    additionalProperties: false,
  },
};

export const multieditDescriptor = {
  name: 'multiedit',
  description: 'Read UTF-8 first. Apply ordered edits atomically. External paths ask.',
  capability: 'fs.write' as const,
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string'},
      edits: {
        type: 'array',
        minItems: 1,
        maxItems: 32,
        items: {
          type: 'object',
          properties: {
            old_string: {type: 'string'},
            new_string: {type: 'string'},
            replace_all: {type: 'boolean'},
          },
          required: ['old_string', 'new_string'],
          additionalProperties: false,
        },
      },
    },
    required: ['path', 'edits'],
    additionalProperties: false,
  },
};

export const writeDescriptor = {
  name: 'write',
  description:
    'Write full UTF-8 (creates parents). Read existing first; prefer edit for partial changes. External paths ask.',
  capability: 'fs.write' as const,
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string'},
      content: {type: 'string'},
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
};

const editInput = z.strictObject({path, ...editStepInput.shape});
const multieditInput = z.strictObject({path, edits: z.array(editStepInput).min(1).max(32)});
const writeInput = z.strictObject({path, content: z.string().max(MAX_CONTENT_BYTES)});

/** Từ chối thay đổi tệp hiện có khi model chưa đọc nội dung hiện tại của nó. */
function requireCurrentRead(ledger: ReadLedger, filePath: string, before: string): void {
  const state = ledger.check(filePath, contentHash(before));
  if (state === 'unread')
    throw new PatchError(
      'READ_REQUIRED',
      `Read ${filePath} before changing it; existing files are not edited blind.${ledger.readElision ? ' If an earlier read was elided or column-only, call read with force: true.' : ''}`,
    );
  if (state === 'stale')
    throw new PatchError(
      'FILE_CHANGED_SINCE_READ',
      `${filePath} changed since you last read it (by the user, a command or a tool). Read it again before changing it.`,
    );
}

function failure(name: string, error: unknown): ToolOutput {
  if (error instanceof WriteBoundaryError)
    return {
      status: 'denied',
      code: 'DENIED',
      content: `${name} rejected by the workspace write boundary (${error.code}). No changes were made.`,
    };
  if (error instanceof PatchError) return {status: 'error', code: error.code, content: error.message};
  return {
    status: 'error',
    code: 'PATCH_VERIFY_FAILED',
    content: `The ${name} could not be verified. No changes were made.`,
  };
}

abstract class FileChangeHandler implements ToolHandler {
  abstract readonly descriptor: typeof editDescriptor | typeof multieditDescriptor | typeof writeDescriptor;
  readonly unavailable: ToolOutput = {
    status: 'error',
    code: 'WRITE_UNAVAILABLE',
    content: 'Safe directory-relative writes are unavailable on this host.',
  };
  protected readonly runtime: ApplyPatchRuntime;
  constructor(
    private readonly options: ToolDispatcherOptions,
    protected readonly ledger: ReadLedger,
  ) {
    this.runtime = new ApplyPatchRuntime(options);
  }
  /** Khóa sổ cái cho đường dẫn này. Tệp thuộc thư mục được cấp quyền dùng khóa là đường dẫn tuyệt đối chuẩn hóa. */
  protected targetOf(input: string): WriteTarget | ToolOutput {
    try {
      return locateWorkspaceWriteTarget(this.options, input);
    } catch (error) {
      if (error instanceof WorkspaceDenied) {
        if (error.reason === 'inaccessible' && isReadOnlyWriteMode(this.options)) {
          return {
            status: 'denied',
            code: 'MODE_RESTRICTED',
            content: 'Read-only mode refuses file changes. Nothing was written.',
          };
        }
        return {
          status: 'denied',
          code: 'DENIED',
          content: 'Access denied: the path is outside the approved workspace.',
        };
      }
      throw error;
    }
  }
  available(): boolean {
    return this.runtime.available();
  }
  abstract prepare(args: unknown): PreparedTool | ToolOutput;

  /** Lập kế hoạch thay đổi; sau khi áp dụng thành công, nội dung đã ghi được tính là đã đọc. */
  protected planned(
    located: WriteTarget,
    previewDiff: string,
    deferredScopePayload: unknown,
    next: (before: string | null) => string,
  ): PreparedTool | ToolOutput {
    const target = located.key;
    try {
      this.runtime.checkProtectedTargets([located]);
      if (isReadOnlyWriteMode(this.options)) {
        return {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: 'Read-only mode refuses file changes. Nothing was written.',
        };
      }
      this.runtime.checkTargets([located]);
      const plan = needsPreReadWriteAuth(this.options, located, this.ledger, true)
        ? this.runtime.createDeferredPlan(
            [located],
            previewDiff,
            'patch:' +
              contentHash(
                JSON.stringify([
                  this.options.workspace.root,
                  target,
                  deferredScopePayload,
                  `${this.descriptor.name}-deferred-v1`,
                ]),
              ),
            () => this.runtime.verifyFile(target, next),
            [target],
          )
        : this.runtime.verifyFile(target, next);
      return {
        kind: 'patch',
        plan,
        runtime: this.runtime,
        execute: signal => {
          const result = this.runtime.apply(plan, signal);
          if (result.status === 'ok') {
            const change = plan.changes[0]!;
            this.ledger.recordEdit(target, change.after!, change.snapshot.hash, this.options.sessionId?.());
          } else this.ledger.forget(target);
          return result;
        },
      };
    } catch (error) {
      return {...failure(this.descriptor.name, error), lessonPaths: [target]};
    }
  }
}

export class EditHandler extends FileChangeHandler {
  readonly descriptor = editDescriptor;
  prepare(args: unknown): PreparedTool | ToolOutput {
    const parsed = editInput.safeParse(args);
    if (!parsed.success)
      return {
        status: 'error',
        code: 'INVALID_INPUT',
        content: 'edit requires path, a non-empty old_string and new_string (optional replace_all).',
      };
    const input = parsed.data;
    const located = this.targetOf(input.path);
    if (!('key' in located)) return located;
    return this.planned(
      located,
      unifiedDiff(located.key, input.old_string, input.new_string),
      {
        old: contentHash(input.old_string),
        next: contentHash(input.new_string),
        replaceAll: Boolean(input.replace_all),
      },
      before => {
        if (before === null)
          throw new PatchError('NOT_FOUND', `${located.key} does not exist. Use write to create a new file.`);
        requireCurrentRead(this.ledger, located.key, before);
        const after = replaceText(before, input, MAX_CONTENT_BYTES);
        if (Buffer.byteLength(after, 'utf8') > MAX_PATCH_FILE_BYTES) throw editTooLarge();
        return after;
      },
    );
  }
}

export class MultiEditHandler extends FileChangeHandler {
  readonly descriptor = multieditDescriptor;
  prepare(args: unknown): PreparedTool | ToolOutput {
    const parsed = multieditInput.safeParse(args);
    if (!parsed.success)
      return {
        status: 'error',
        code: 'INVALID_INPUT',
        content: 'multiedit requires path and 1–32 edits, each with a non-empty old_string and a new_string.',
      };
    const input = parsed.data;
    const located = this.targetOf(input.path);
    if (!('key' in located)) return located;
    return this.planned(
      located,
      input.edits.map(step => unifiedDiff(located.key, step.old_string, step.new_string)).join(''),
      input.edits.map(step => [contentHash(step.old_string), contentHash(step.new_string), Boolean(step.replace_all)]),
      before => {
        if (before === null)
          throw new PatchError('NOT_FOUND', `${located.key} does not exist. Use write to create a new file.`);
        requireCurrentRead(this.ledger, located.key, before);
        return applyMultiEdit(before, input.edits);
      },
    );
  }
}

export class WriteHandler extends FileChangeHandler {
  readonly descriptor = writeDescriptor;
  prepare(args: unknown): PreparedTool | ToolOutput {
    const parsed = writeInput.safeParse(args);
    if (!parsed.success)
      return {status: 'error', code: 'INVALID_INPUT', content: 'write requires path and content strings.'};
    const input = parsed.data;
    const located = this.targetOf(input.path);
    if (!('key' in located)) return located;
    return this.planned(
      located,
      unifiedDiff(located.key, null, input.content),
      {create: true, content: contentHash(input.content)},
      before => {
        if (before !== null) requireCurrentRead(this.ledger, located.key, before);
        if (Buffer.byteLength(input.content, 'utf8') > MAX_PATCH_FILE_BYTES) throw editTooLarge();
        return input.content;
      },
    );
  }
}
