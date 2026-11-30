import {z} from 'zod';
import {WorkspaceDenied, WriteBoundaryError, contentHash, type WriteTarget} from '@cosmew/workspace';
import {type ToolDispatcherOptions, type ToolOutput} from '../context';
import {locateWorkspaceWriteTarget} from '../working-roots';
import {PatchError} from '../patch/parser';
import {ApplyPatchRuntime} from '../runtimes/apply-patch';
import type {ReadLedger} from '../runtimes/read-ledger';
import {findEditMatches} from './edit-match';
import type {PreparedTool, ToolHandler} from './types';

/**
 * `edit`, `multiedit` and `write` compile to a one-file patch plan (ADR 0038), so they
 * share apply_patch's path policy, approval with the full diff, revalidation and receipt. Existing
 * files may change only when the model read their current content first (ReadLedger).
 */

const MAX_CONTENT_BYTES = 1024 * 1024;
const path = z.string().min(1).max(1024);

export const editDescriptor = {
  name: 'edit',
  description:
    'Replace text in an existing UTF-8 file after reading it first. Omit read line numbers; use LF (CRLF preserved). Matches uniquely unless replace_all is true, with whitespace/block fallback.',
  capability: 'fs.write' as const,
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string', description: 'Workspace or external path (prompts).'},
      old_string: {type: 'string', description: 'Text to replace.'},
      new_string: {type: 'string', description: 'Replacement text.'},
      replace_all: {type: 'boolean', description: 'Replace every match (default false).'},
    },
    required: ['path', 'old_string', 'new_string'],
    additionalProperties: false,
  },
};

export const multieditDescriptor = {
  name: 'multiedit',
  description:
    'Apply 1-32 ordered edits to one UTF-8 file atomically after reading it first; if any edit fails, nothing is written.',
  capability: 'fs.write' as const,
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string', description: 'Workspace or external path (prompts).'},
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
    'Create or overwrite a UTF-8 file (creates parent dirs). Read existing files first; prefer edit for partial changes.',
  capability: 'fs.write' as const,
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string', description: 'Workspace or external path (prompts).'},
      content: {type: 'string', description: 'Complete file content.'},
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
};

const editStepInput = z.strictObject({
  old_string: z.string().min(1).max(MAX_CONTENT_BYTES),
  new_string: z.string().max(MAX_CONTENT_BYTES),
  replace_all: z.boolean().optional(),
});
const editInput = z.strictObject({path, ...editStepInput.shape});
const multieditInput = z.strictObject({path, edits: z.array(editStepInput).min(1).max(32)});
const writeInput = z.strictObject({path, content: z.string().max(MAX_CONTENT_BYTES)});

type EditStep = z.infer<typeof editStepInput>;

function editTooLarge(): PatchError {
  return new PatchError('FILE_TOO_LARGE', `The edited file exceeds ${MAX_CONTENT_BYTES} bytes.`);
}

/** An LF view matches Read output. Source offsets preserve untouched bytes and each matched line ending. */
export function replaceText(before: string, input: EditStep, maxCodeUnits?: number): string {
  const {old_string: from, new_string: to} = input;
  if (from === to) throw new PatchError('EDIT_NO_CHANGE', 'old_string and new_string are identical; nothing to edit.');
  if (!from) throw new PatchError('EDIT_NO_MATCH', 'old_string cannot be empty. Use write to replace the whole file.');
  const normalize = (text: string) => text.replaceAll('\r\n', '\n');
  const fromLF = normalize(from);
  const toLF = normalize(to);
  // An explicit newline-only edit matches the raw bytes to let the caller change their spelling.
  const endingsOnly = fromLF === toLF;
  const source = endingsOnly ? before : normalize(before);
  const search = endingsOnly ? from : fromLF;
  const matches = findEditMatches(source, search, endingsOnly ? to : toLF, {
    replaceAll: input.replace_all ?? false,
    exactOnly: endingsOnly,
  });
  if (!matches.length)
    throw new PatchError(
      'EDIT_NO_MATCH',
      'old_string was not found in the file. Read the file again and copy the exact text, including whitespace, omitting Read line-number prefixes.' +
        (toLF && normalize(before).includes(toLF) ? ' The replacement text is already present in the file.' : ''),
    );
  const normalizedCRLFOffsets = endingsOnly ? [] : Array.from(before.matchAll(/\r\n/g), (m, i) => m.index - i);
  let removed = 0;
  const rawOffset = (offset: number) => {
    while (normalizedCRLFOffsets[removed] !== undefined && normalizedCRLFOffsets[removed]! < offset) removed++;
    return offset + removed;
  };
  const parts: string[] = [];
  let length = 0;
  const append = (part: string) => {
    // A lower bound on UTF-8 size that prevents replace_all from building an oversized string.
    length += part.length;
    if (maxCodeUnits !== undefined && length > maxCodeUnits) throw editTooLarge();
    parts.push(part);
  };
  let end = 0;
  for (const match of matches) {
    const start = rawOffset(match.start);
    append(before.slice(end, start));
    end = rawOffset(match.end);
    if (endingsOnly || !match.replacement.includes('\n')) append(match.replacement);
    else {
      const regionEndings = before.slice(start, end).match(/\r?\n/g) ?? [];
      const adjacent = before.indexOf('\n', end);
      const nearest = adjacent === -1 ? before.lastIndexOf('\n', start - 1) : adjacent;
      const fallback = regionEndings[0] ?? (nearest > 0 && before[nearest - 1] === '\r' ? '\r\n' : '\n');
      let line = 0;
      append(match.replacement.replace(/\n/g, () => regionEndings[line++] ?? fallback));
    }
  }
  append(before.slice(end));
  const after = parts.join('');
  if (after === before) throw new PatchError('EDIT_NO_CHANGE', 'The replacement leaves the file unchanged.');
  return after;
}

export function applyMultiEdit(before: string, edits: readonly EditStep[]): string {
  let current = before;
  for (const [index, step] of edits.entries()) {
    try {
      const next = replaceText(current, step, MAX_CONTENT_BYTES);
      if (Buffer.byteLength(next, 'utf8') > MAX_CONTENT_BYTES) throw editTooLarge();
      current = next;
    } catch (error) {
      if (error instanceof PatchError) throw new PatchError(error.code, `edit #${index + 1} failed: ${error.message}`);
      throw error;
    }
  }
  if (current === before) throw new PatchError('EDIT_NO_CHANGE', 'The edits leave the file unchanged.');
  return current;
}

/** Refuse a change to an existing file whose current content the model has not seen. */
function requireCurrentRead(ledger: ReadLedger, path: string, before: string): void {
  const state = ledger.check(path, contentHash(before));
  if (state === 'unread')
    throw new PatchError('READ_REQUIRED', `Read ${path} before changing it; existing files are not edited blind.`);
  if (state === 'stale')
    throw new PatchError(
      'FILE_CHANGED_SINCE_READ',
      `${path} changed since you last read it (by the user, a command or a tool). Read it again before changing it.`,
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
  /** Ledger key for this path. A granted-directory file is keyed by its canonical absolute path. */
  protected targetOf(input: string): WriteTarget | ToolOutput {
    try {
      return locateWorkspaceWriteTarget(this.options, input);
    } catch (error) {
      if (error instanceof WorkspaceDenied)
        return {
          status: 'denied',
          code: 'DENIED',
          content: 'Access denied: the path is outside the approved workspace.',
        };
      throw error;
    }
  }
  available(): boolean {
    return this.runtime.available();
  }
  abstract prepare(args: unknown): PreparedTool | ToolOutput;

  /** Plan the change; after a successful apply the written content counts as seen. */
  protected planned(target: string, next: (before: string | null) => string): PreparedTool | ToolOutput {
    try {
      const plan = this.runtime.verifyFile(target, next);
      const after = plan.changes[0]!.after!;
      return {
        kind: 'patch',
        plan,
        runtime: this.runtime,
        execute: signal => {
          const result = this.runtime.apply(plan, signal);
          if (result.status === 'ok') this.ledger.record(target, after);
          else this.ledger.forget(target);
          return result;
        },
      };
    } catch (error) {
      return failure(this.descriptor.name, error);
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
    return this.planned(located.key, before => {
      if (before === null)
        throw new PatchError('NOT_FOUND', `${located.key} does not exist. Use write to create a new file.`);
      requireCurrentRead(this.ledger, located.key, before);
      return replaceText(before, input);
    });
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
    return this.planned(located.key, before => {
      if (before === null)
        throw new PatchError('NOT_FOUND', `${located.key} does not exist. Use write to create a new file.`);
      requireCurrentRead(this.ledger, located.key, before);
      return applyMultiEdit(before, input.edits);
    });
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
    return this.planned(located.key, before => {
      if (before !== null) requireCurrentRead(this.ledger, located.key, before);
      return input.content;
    });
  }
}
