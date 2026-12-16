import {z} from 'zod';
import {WriteBoundaryError} from '@cosmew/workspace';
import type {ToolHandler} from '../types';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {PatchError} from '../../patch/parser';
import {ApplyPatchRuntime} from '../../runtimes/apply-patch';

/** Chỉ khám phá ở phía host; lời gọi thực thi vẫn đi trọn vòng đời dispatcher fs.write thông thường. */
export function restoreCheckpointHandler(options: ToolDispatcherOptions): ToolHandler {
  const runtime = new ApplyPatchRuntime(options);
  return {
    descriptor: {
      name: 'restore_checkpoint',
      capability: 'fs.write',
      description: 'Restore saved checkpoint files after poststate conflict checks.',
      inputSchema: {type: 'object', properties: {id: {type: 'string'}}, required: ['id'], additionalProperties: false},
    },
    available: () => !!options.checkpoints && runtime.available(),
    prepare(input) {
      const parsed = z.strictObject({id: z.string().uuid()}).safeParse(input);
      if (!parsed.success) return {status: 'error', code: 'INVALID_INPUT', content: 'A checkpoint id is required.'};
      try {
        const restore = options.checkpoints!.restore(parsed.data.id);
        const plan = runtime.verifyRestore(restore.changes, restore.trustedRootsOnly);
        return {
          kind: 'patch',
          runtime,
          plan,
          execute: signal => {
            const output = runtime.apply(plan, signal, {
              beforeWrite: restore.beforeWrite ? () => restore.beforeWrite!(runtime.inverse(plan)) : undefined,
            });
            restore.afterWrite?.(output);
            return output;
          },
        };
      } catch (error) {
        if (error instanceof PatchError && error.code === 'SECRET_FILE_NOT_RESTORABLE')
          return {status: 'error', code: error.code, content: error.message};
        if (error instanceof WriteBoundaryError && ['PROTECTED_PATH', 'OUTSIDE_WORKSPACE'].includes(error.code))
          return {status: 'denied', code: 'DENIED', content: 'Restore target denied by workspace policy.'};
        return {
          status: 'error',
          code: 'CHECKPOINT_CONFLICT',
          content: 'Checkpoint unavailable or a file changed. No files were restored.',
        } satisfies ToolOutput;
      }
    },
  };
}
