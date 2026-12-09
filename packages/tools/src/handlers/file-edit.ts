import {z} from 'zod';
import {
  MAX_PATCH_FILE_BYTES,
  WorkspaceDenied,
  WriteBoundaryError,
  contentHash,
  type WriteTarget,
} from '@cosmew/workspace';
import {type ToolDispatcherOptions, type ToolOutput} from '../context';
import {clipBytes} from '../limits';
import {locateWorkspaceWriteTarget} from '../working-roots';
import {PatchError, unifiedDiff} from '../patch/parser';
import {ApplyPatchRuntime, isReadOnlyWriteMode, needsPreReadWriteAuth} from '../runtimes/apply-patch';
import type {ReadLedger} from '../runtimes/read-ledger';
import {findEditMatches} from './edit-match';
import type {PreparedTool, ToolHandler} from './types';

/**
 * `edit`, `multiedit` and `write` compile to a one-file patch plan (ADR 0038), so they
 * share apply_patch's path policy, approval with the full diff, revalidation and receipt. Existing
 * files may change only when the model read their current content first (ReadLedger).
 */

const MAX_CONTENT_BYTES = MAX_PATCH_FILE_BYTES;
const MAX_MISS_HINT_LINES = 50_000;
const MAX_MISS_HINT_LINE_CHARS = 200;
const MAX_MISS_HINT_BYTES = 1_200;
const MISS_HINT_TOKEN_RE = /[a-z0-9_]{2,}/g;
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

function extractHintTokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(MISS_HINT_TOKEN_RE) ?? []);
}

/** Return a bounded line-numbered window around the closest matching lines when an edit misses. */
export function buildEditMissHint(source: string, search: string): string | undefined {
  const sourceLines = source.split('\n');
  if (sourceLines.at(-1) === '') sourceLines.pop();
  if (!sourceLines.length || sourceLines.length > MAX_MISS_HINT_LINES) return undefined;

  const searchLines = search
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  if (!searchLines.length) return undefined;

  const anchor = searchLines[0]!;
  const anchorTokens = extractHintTokens(anchor);
  const searchTokens = extractHintTokens(search);
  const refTokens = anchorTokens.size > 0 ? anchorTokens : searchTokens;
  const lineTokens = refTokens.size > 0 ? sourceLines.map(line => extractHintTokens(line)) : [];

  let bestIdx = -1;
  let bestScore = 0;
  let bestTieBreak = -1;

  for (let i = 0; i < sourceLines.length; i++) {
    const trimmed = sourceLines[i]!.trim();
    if (!trimmed) continue;

    let score = 0;
    if (trimmed === anchor) {
      score = searchLines.length > 1 && anchor.length < 4 ? 0.35 : 1.0;
    } else if (anchor.length >= 4 && trimmed.length >= 4 && (trimmed.includes(anchor) || anchor.includes(trimmed))) {
      score = 0.75;
    }

    if (score < 1.0 && refTokens.size > 0) {
      const ownTokens = lineTokens[i]!;
      let ownHits = 0;
      let windowHits = 0;
      const winStart = Math.max(0, i - 1);
      const winEnd = Math.min(sourceLines.length - 1, i + 1);
      for (const token of refTokens) {
        if (ownTokens.has(token)) {
          ownHits++;
          windowHits++;
          continue;
        }
        for (let j = winStart; j <= winEnd; j++) {
          if (j !== i && lineTokens[j]!.has(token)) {
            windowHits++;
            break;
          }
        }
      }
      const overlap = (windowHits / refTokens.size) * 0.6 + (ownHits / refTokens.size) * 0.1;
      if (overlap > score) score = overlap;
    }

    if (score < 0.4) continue;

    let tieBreak = 0;
    if (searchTokens.size > 0) {
      const spanEnd = Math.min(sourceLines.length - 1, i + Math.max(2, searchLines.length));
      for (const token of searchTokens) {
        for (let j = i; j <= spanEnd; j++) {
          if (lineTokens[j]!.has(token)) {
            tieBreak++;
            break;
          }
        }
      }
    }

    if (score > bestScore || (score === bestScore && tieBreak > bestTieBreak)) {
      bestScore = score;
      bestTieBreak = tieBreak;
      bestIdx = i;
    }
  }

  if (bestIdx < 0 || bestScore < 0.4) return undefined;

  const start = Math.max(0, bestIdx - 3);
  const end = Math.min(sourceLines.length - 1, bestIdx + 6);
  const rendered: string[] = [];
  for (let n = start; n <= end; n++) {
    const rawLine = sourceLines[n]!;
    const clippedLine =
      rawLine.length > MAX_MISS_HINT_LINE_CHARS
        ? rawLine.slice(0, MAX_MISS_HINT_LINE_CHARS).replace(/[\uD800-\uDBFF]$/, '') + '…'
        : rawLine;
    rendered.push(`L${n + 1}: ${clippedLine}`);
  }
  const formatted = rendered.join('\n');
  const clipped = clipBytes(formatted, MAX_MISS_HINT_BYTES);
  return clipped.clipped ? `${clipBytes(formatted, MAX_MISS_HINT_BYTES - 3).text}…` : clipped.text;
}

/** An LF view matches Read output. Source offsets preserve untouched bytes and each matched line ending. */
export function replaceText(before: string, input: EditStep, maxCodeUnits?: number): string {
  const {old_string: from, new_string: to} = input;
  if (from === to) throw new PatchError('EDIT_NO_CHANGE', 'old_string and new_string are identical; nothing to edit.');
  if (!from) throw new PatchError('EDIT_NO_MATCH', 'old_string cannot be empty. Use write to replace the whole file.');
  const bom = before.startsWith('\uFEFF') && !from.startsWith('\uFEFF') && !to.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? before.slice(1) : before;
  const normalize = (text: string) => text.replaceAll('\r\n', '\n');
  const fromLF = normalize(from);
  const toLF = normalize(to);
  // An explicit newline-only edit matches the raw bytes to let the caller change their spelling.
  const endingsOnly = fromLF === toLF;
  const source = endingsOnly ? body : normalize(body);
  const search = endingsOnly ? from : fromLF;
  const matches = findEditMatches(source, search, endingsOnly ? to : toLF, {
    replaceAll: input.replace_all ?? false,
    exactOnly: endingsOnly,
  });
  if (!matches.length) {
    const hasLinePrefix = /^\s*\d+\t/m.test(from);
    const missHint = buildEditMissHint(normalize(body), fromLF);
    throw new PatchError(
      'EDIT_NO_MATCH',
      'old_string was not found in the file. Read the file again and copy the exact text, including whitespace, omitting Read line-number prefixes.' +
        (hasLinePrefix ? ' Detected a line-number prefix (e.g. "12\\t") in old_string; strip it before editing.' : '') +
        (toLF && normalize(body).includes(toLF) ? ' The replacement text is already present in the file.' : '') +
        (missHint ? `\nNearest matching lines in file:\n${missHint}` : ''),
    );
  }
  const normalizedCRLFOffsets = endingsOnly ? [] : Array.from(body.matchAll(/\r\n/g), (m, i) => m.index - i);
  let removed = 0;
  const rawOffset = (offset: number) => {
    while (normalizedCRLFOffsets[removed] !== undefined && normalizedCRLFOffsets[removed]! < offset) removed++;
    return offset + removed;
  };
  const parts: string[] = [];
  let length = bom.length;
  const append = (part: string) => {
    // A lower bound on UTF-8 size that prevents replace_all from building an oversized string.
    length += part.length;
    if (maxCodeUnits !== undefined && length > maxCodeUnits) throw editTooLarge();
    parts.push(part);
  };
  let end = 0;
  for (const match of matches) {
    const start = rawOffset(match.start);
    append(body.slice(end, start));
    end = rawOffset(match.end);
    if (endingsOnly || !match.replacement.includes('\n')) append(match.replacement);
    else {
      const regionEndings = body.slice(start, end).match(/\r?\n/g) ?? [];
      const adjacent = body.indexOf('\n', end);
      const nearest = adjacent === -1 ? body.lastIndexOf('\n', start - 1) : adjacent;
      const fallback = regionEndings[0] ?? (nearest > 0 && body[nearest - 1] === '\r' ? '\r\n' : '\n');
      let line = 0;
      append(match.replacement.replace(/\n/g, () => regionEndings[line++] ?? fallback));
    }
  }
  append(body.slice(end));
  const after = bom + parts.join('');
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
    throw new PatchError(
      'READ_REQUIRED',
      `Read ${path} before changing it; existing files are not edited blind.${ledger.readElision ? ' If an earlier read was elided or column-only, call read with force: true.' : ''}`,
    );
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

  /** Plan the change; after a successful apply the written content counts as seen. */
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
