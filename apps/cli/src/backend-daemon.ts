// Thin compatibility entry until Phase 7A updates `interactive-entry.ts` and tests to `./backend/daemon`.
export {
  connectOrSpawnDetachedBackend,
  daemonPaths,
  DEFAULT_IDLE_TIMEOUT_MS,
  writeDaemonMetadata,
  writeDetachedStartupError,
  type DetachedBackendHandle,
} from './backend/daemon';
