// Thin compatibility entry until Phase 7A updates `interactive-entry.ts` and tests to `./backend/main`.
export {
  buildBackendSpawnArgs,
  CHILD_SHUTDOWN_TIMEOUT_MS,
  DEFAULT_CLOSE_TIMEOUT_MS,
  isCompiledBunfsPath,
  runBackendHost,
  spawnBackendProcess,
  type BackendProcessHandle,
  type SpawnBackendProcessOptions,
} from './backend/main';
