import {FileMcpInstallStore} from '@cosmew/persistence';
import {resolveInstallPlan} from './install/resolve-spec';
import {resolveEmptyNpmConfig} from './install/runner';
import {resolveStoredExecutable, stageAndInstallPackage} from './install/stage';
import type {
  ManagedMcpInstallInput,
  ManagedMcpInstallRunner,
  ManagedMcpInstallation,
  ManagedMcpInstallerOptions,
} from './install/types';

export {
  resolveEmptyNpmConfig,
  type ManagedMcpInstallInput,
  type ManagedMcpInstallRunner,
  type ManagedMcpInstallation,
  type ManagedMcpInstallerOptions,
};

/** Chỉ lắp ráp trình quản lý cho người dùng thao tác. Không bao giờ đăng ký làm tool của model hay gọi lúc discovery. */
export function createManagedMcpInstaller(options: ManagedMcpInstallerOptions) {
  const store = new FileMcpInstallStore(options.stateDirectory);
  const fetcher = options.fetcher ?? fetch;
  return {
    async install(input: ManagedMcpInstallInput, signal?: AbortSignal): Promise<ManagedMcpInstallation> {
      const boundedSignal = AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]);
      const plan = await resolveInstallPlan(input, fetcher, boundedSignal);
      return stageAndInstallPackage({store, input, plan, options, boundedSignal, callerSignal: signal});
    },
    resolveExecutable(
      installationId: string,
      expectedPackage: string,
      expectedVersion: string,
      expectedIntegrity?: string,
    ): ManagedMcpInstallation {
      return resolveStoredExecutable({
        store,
        options,
        installationId,
        expectedPackage,
        expectedVersion,
        expectedIntegrity,
      });
    },
    remove(installationId: string): void {
      store.remove(installationId);
    },
    list() {
      return store.list();
    },
  };
}
