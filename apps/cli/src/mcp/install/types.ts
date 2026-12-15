export interface ManagedMcpInstallInput {
  id: string;
  packageName: string;
  version: string;
  integrity?: string;
  /** Complete lock v3, including integrity for every transitive artifact. No lock generation executes. */
  lockfile?: string;
  bin?: string;
}

export interface ManagedMcpInstallation {
  installationId: string;
  packageName: string;
  version: string;
  integrity: string;
  bin: string;
  spec: {transport: 'stdio'; command: string; args: string[]; env: Record<string, string>};
}

export type ManagedMcpInstallRunner = (request: {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  signal: AbortSignal;
}) => Promise<void>;

export interface ManagedMcpInstallerOptions {
  stateDirectory: string;
  runner?: ManagedMcpInstallRunner;
  fetcher?: typeof fetch;
  nodeCommand?: string;
  npmCommand?: string;
}

export interface ResolvedInstallPlan {
  lock?: Record<string, unknown>;
  resolvedIntegrity: string;
  expectedTarball?: string;
}

export const MAX_GENERATED_LOCKFILE_BYTES = 2 * 1024 * 1024;
