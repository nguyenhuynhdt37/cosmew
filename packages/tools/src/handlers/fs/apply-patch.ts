import {z} from 'zod';
import {contentHash, WriteBoundaryError} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {PatchError, parsePatch, unifiedDiff} from '../../patch/parser';
import {
  ApplyPatchRuntime,
  isReadOnlyWriteMode,
  needsPreReadWriteAuth,
  type PatchPlan,
} from '../../runtimes/apply-patch';
import type {ReadLedger} from '../../runtimes/read-ledger';
import type {ToolHandler, PreparedTool} from '../types';
export const applyPatchDescriptor = {
  name: 'apply_patch',
  description:
    'Approved UTF-8 edits: *** Begin Patch ... *** End Patch (Add File, Update File with @@/optional Move to, Delete File). Refuses protected/stale targets; reports changes/partial failures. No shell writes.',
  capability: 'fs.write' as const,
  inputSchema: {
    type: 'object',
    properties: {
      patch: {type: 'string'},
      expected_files: {
        type: 'object',
        description:
          'Guard all source/destination canonical paths with UTF-8 SHA-256 or null (absent); any mismatch refuses patch.',
        additionalProperties: {anyOf: [{type: 'string', pattern: '^[a-f0-9]{64}$'}, {type: 'null'}]},
      },
      expected_modes: {
        type: 'object',
        description: 'Modes or null; same keys.',
        additionalProperties: {anyOf: [{type: 'integer', minimum: 0, maximum: 511}, {type: 'null'}]},
      },
    },
    required: ['patch'],
    additionalProperties: false,
  },
};
const MAX_PATCH_INPUT_CHARS = 4 * 1024 * 1024;
const input = z.strictObject({
  patch: z.string().min(1).max(MAX_PATCH_INPUT_CHARS),
  expected_files: z
    .record(
      z.string().min(1),
      z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
    )
    .optional(),
  expected_modes: z.record(z.string().min(1), z.number().int().min(0).max(0o777).nullable()).optional(),
});
function verifyExpectedGuards(
  plan: PatchPlan,
  expectedFiles: Record<string, string | null> | undefined,
  expectedModes: Record<string, number | null> | undefined,
): PatchPlan {
  if (expectedModes && !expectedFiles)
    throw new PatchError('PATCH_CONFLICT', 'Mode guards require expected_files. No changes were made.');
  if (expectedFiles) {
    const touched = new Set(plan.changes.map(change => change.snapshot.identity ?? change.snapshot.path));
    if (
      Object.keys(expectedFiles).length !== touched.size ||
      Object.keys(expectedFiles).some(path => !touched.has(path)) ||
      plan.changes.some(change => {
        const path = change.snapshot.identity ?? change.snapshot.path;
        return !Object.hasOwn(expectedFiles, path) || expectedFiles[path] !== change.snapshot.hash;
      })
    )
      throw new PatchError(
        'PATCH_CONFLICT',
        'Expected file hashes do not match every patch target. No changes were made. Review the current files before retrying.',
      );
  }
  if (expectedModes) {
    const touched = new Set(plan.changes.map(change => change.snapshot.identity ?? change.snapshot.path));
    if (
      Object.keys(expectedModes).length !== touched.size ||
      Object.keys(expectedModes).some(path => !touched.has(path)) ||
      plan.changes.some(change => {
        const path = change.snapshot.identity ?? change.snapshot.path;
        const mode = change.snapshot.content === null ? null : change.snapshot.mode & 0o777;
        return !Object.hasOwn(expectedModes, path) || expectedModes[path] !== mode;
      })
    )
      throw new PatchError(
        'PATCH_CONFLICT',
        'Expected file modes do not match every patch target. No changes were made.',
      );
  }
  return plan;
}

export class ApplyPatchHandler implements ToolHandler {
  readonly descriptor = applyPatchDescriptor;
  readonly unavailable: ToolOutput = {
    status: 'error',
    code: 'WRITE_UNAVAILABLE',
    content: 'Safe directory-relative writes are unavailable on this host.',
  };
  private readonly runtime: ApplyPatchRuntime;
  constructor(
    private readonly options: ToolDispatcherOptions,
    private readonly ledger?: ReadLedger,
  ) {
    this.runtime = new ApplyPatchRuntime(options);
  }
  /** Content the model just wrote counts as seen; anything else must be read again. */
  private remember(plan: PatchPlan, result: ToolOutput): ToolOutput {
    for (const change of plan.changes) {
      const path = change.snapshot.identity ?? change.snapshot.path;
      if (result.status === 'ok' && change.after !== null) this.ledger?.record(path, change.after);
      else this.ledger?.forget(path);
    }
    return result;
  }
  available(): boolean {
    return this.runtime.available();
  }
  prepare(args: unknown): PreparedTool | ToolOutput {
    const parsed = input.safeParse(args);
    if (!parsed.success)
      return {
        status: 'error',
        code: 'INVALID_INPUT',
        content: 'apply_patch requires a JSON object with one patch string.',
      };
    try {
      const operations = parsePatch(parsed.data.patch);
      const {located, targets, caseMoves} = this.runtime.locateOperations(operations);
      this.runtime.checkProtectedTargets(targets);
      if (isReadOnlyWriteMode(this.options)) {
        return {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: 'Read-only mode refuses file changes. Nothing was written.',
        };
      }
      this.runtime.checkTargets(targets, caseMoves);
      const defer = targets.some(target => needsPreReadWriteAuth(this.options, target, this.ledger, false));
      const plan = defer
        ? this.runtime.createDeferredPlan(
            targets,
            operations.every(op => op.kind === 'add')
              ? operations.map(op => unifiedDiff(located.get(op.path)!.key, null, op.content)).join('')
              : parsed.data.patch,
            'patch:' +
              contentHash(
                JSON.stringify([
                  this.options.workspace.root,
                  targets.map(target => target.key),
                  contentHash(parsed.data.patch),
                  parsed.data.expected_files ?? null,
                  parsed.data.expected_modes ?? null,
                  'patch-deferred-v1',
                ]),
              ),
            () =>
              verifyExpectedGuards(
                this.runtime.verify(operations),
                parsed.data.expected_files,
                parsed.data.expected_modes,
              ),
          )
        : verifyExpectedGuards(this.runtime.verify(operations), parsed.data.expected_files, parsed.data.expected_modes);
      return {
        kind: 'patch',
        plan,
        runtime: this.runtime,
        execute: signal => this.remember(plan, this.runtime.apply(plan, signal)),
      };
    } catch (error) {
      if (error instanceof WriteBoundaryError) {
        if (error.code === 'MODE_RESTRICTED')
          return {
            status: 'denied',
            code: 'MODE_RESTRICTED',
            content: 'Read-only mode refuses file changes. Nothing was written.',
          };
        return {
          status: 'denied',
          code: 'DENIED',
          content: 'Patch rejected by the workspace write boundary (' + error.code + '). No changes were made.',
        };
      }
      if (error instanceof PatchError) return {status: 'error', code: error.code, content: error.message};
      return {
        status: 'error',
        code: 'PATCH_VERIFY_FAILED',
        content: 'The patch could not be verified. No changes were made.',
      };
    }
  }
}
