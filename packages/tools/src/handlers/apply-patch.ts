import {z} from 'zod';
import {WriteBoundaryError} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../context';
import {PatchError, parsePatch} from '../patch/parser';
import {ApplyPatchRuntime, type PatchPlan} from '../runtimes/apply-patch';
import type {ReadLedger} from '../runtimes/read-ledger';
import type {ToolHandler, PreparedTool} from './types';
export const applyPatchDescriptor = {
  name: 'apply_patch',
  description:
    'Approved UTF-8 edits. Send *** Begin Patch through *** End Patch: Add File, Update File (@@ context, optional Move to), Delete File. Refuses protected/stale targets; reports changes and partial failures. No shell or native command runtime writes.',
  capability: 'fs.write' as const,
  inputSchema: {
    type: 'object',
    properties: {
      patch: {type: 'string'},
      expected_files: {
        type: 'object',
        description:
          'Guard all source/destination canonical paths with UTF-8 SHA-256 or null (absent). Any conflict refuses the patch before approval.',
        additionalProperties: {anyOf: [{type: 'string', pattern: '^[a-f0-9]{64}$'}, {type: 'null'}]},
      },
      expected_modes: {
        type: 'object',
        description: 'Permission bits or null (absent). Requires the same keys as expected_files.',
        additionalProperties: {anyOf: [{type: 'integer', minimum: 0, maximum: 511}, {type: 'null'}]},
      },
    },
    required: ['patch'],
    additionalProperties: false,
  },
};
const input = z.strictObject({
  patch: z.string().min(1),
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
export class ApplyPatchHandler implements ToolHandler {
  readonly descriptor = applyPatchDescriptor;
  readonly unavailable: ToolOutput = {
    status: 'error',
    code: 'WRITE_UNAVAILABLE',
    content: 'Safe directory-relative writes are unavailable on this host.',
  };
  private readonly runtime: ApplyPatchRuntime;
  constructor(
    options: ToolDispatcherOptions,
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
      const plan = this.runtime.verify(parsePatch(parsed.data.patch));
      if (parsed.data.expected_modes && !parsed.data.expected_files)
        throw new PatchError('PATCH_CONFLICT', 'Mode guards require expected_files. No changes were made.');
      if (parsed.data.expected_files) {
        const expected = parsed.data.expected_files;
        const touched = new Set(plan.changes.map(change => change.snapshot.identity ?? change.snapshot.path));
        if (
          Object.keys(expected).length !== touched.size ||
          Object.keys(expected).some(path => !touched.has(path)) ||
          plan.changes.some(change => {
            const path = change.snapshot.identity ?? change.snapshot.path;
            return !Object.hasOwn(expected, path) || expected[path] !== change.snapshot.hash;
          })
        )
          throw new PatchError(
            'PATCH_CONFLICT',
            'Expected file hashes do not match every patch target. No changes were made. Review the current files before retrying.',
          );
      }
      if (parsed.data.expected_modes) {
        const expected = parsed.data.expected_modes;
        const touched = new Set(plan.changes.map(change => change.snapshot.identity ?? change.snapshot.path));
        if (
          Object.keys(expected).length !== touched.size ||
          Object.keys(expected).some(path => !touched.has(path)) ||
          plan.changes.some(change => {
            const path = change.snapshot.identity ?? change.snapshot.path;
            const mode = change.snapshot.content === null ? null : change.snapshot.mode & 0o777;
            return !Object.hasOwn(expected, path) || expected[path] !== mode;
          })
        )
          throw new PatchError(
            'PATCH_CONFLICT',
            'Expected file modes do not match every patch target. No changes were made.',
          );
      }
      return {
        kind: 'patch',
        plan,
        runtime: this.runtime,
        execute: signal => this.remember(plan, this.runtime.apply(plan, signal)),
      };
    } catch (error) {
      if (error instanceof WriteBoundaryError)
        return {
          status: 'denied',
          code: 'DENIED',
          content: 'Patch rejected by the workspace write boundary (' + error.code + '). No changes were made.',
        };
      if (error instanceof PatchError) return {status: 'error', code: error.code, content: error.message};
      return {
        status: 'error',
        code: 'PATCH_VERIFY_FAILED',
        content: 'The patch could not be verified. No changes were made.',
      };
    }
  }
}
