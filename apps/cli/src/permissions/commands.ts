import {FutrynError} from '@cosmew/contracts';
import {
  UnsupportedRuntime,
  commandBackendFromEnv,
  platformCommandRuntime,
  type CommandRuntime,
  type NativeRuntimeOptions,
} from '@cosmew/tools';

export {
  PERMISSION_CLI_OPTIONS,
  resolvePermissionFlags,
  parsePermissionFlags,
  permissionFlagsToCliArgs,
  type LaunchPermissionFlags,
} from '../bootstrap/permission-flags';

/**
 * Runtime thực thi lệnh cho host này (ADR 0035, 0062): sandbox của hệ điều hành, hoặc rỗng khi tắt.
 * `COSMEW_COMMAND_BACKEND` chọn backend. Các tên biến môi trường cũ không còn được đọc.
 */
export function createCommandRuntime(
  workspaceRoot: string,
  stateDirectory: string,
  env = process.env,
  skills: Pick<NativeRuntimeOptions, 'skillDirectories' | 'readOnlySkillDirectories' | 'loadSkillDirectories'> = {},
): CommandRuntime {
  const requested = env.COSMEW_COMMAND_BACKEND;
  if (requested === 'docker')
    return new UnsupportedRuntime('The Docker command backend was removed (ADR 0062). Unset COSMEW_COMMAND_BACKEND.');
  const backend = commandBackendFromEnv(requested);
  if (backend === 'none') return new UnsupportedRuntime('Commands are disabled (COSMEW_COMMAND_BACKEND).');
  return platformCommandRuntime({
    workspaceRoot,
    stateDirectory,
    backend,
    ...skills,
    hideSecrets: env.COSMEW_SANDBOX_HIDE_SECRETS === '1',
  });
}

/** Các runtime lệnh thuộc quyền sở hữu; khi tắt sẽ đóng tiếp nhận một lần và dọn từng runtime đúng một lần. */
export class CommandRuntimes {
  private readonly owned = new Set<CommandRuntime>();
  private shutdownPromise?: Promise<void>;

  get closed(): boolean {
    return this.shutdownPromise !== undefined;
  }

  add(runtime: CommandRuntime): void {
    this.owned.add(runtime);
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    const owned = [...this.owned];
    return (this.shutdownPromise = (async () => {
      try {
        const results = await Promise.allSettled(
          owned.map(runtime => Promise.resolve().then(() => runtime.shutdown?.())),
        );
        if (results.some(result => result.status === 'rejected')) throw new FutrynError('TRANSPORT');
      } finally {
        for (const runtime of owned) this.owned.delete(runtime);
      }
    })());
  }
}
