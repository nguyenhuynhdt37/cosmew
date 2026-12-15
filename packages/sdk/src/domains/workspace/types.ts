import type {AgentMode, ReactiveAgentEventKind} from '../types/client-types';
import type {CosmewBackendPorts} from '../types/ports';

export interface WorkspaceResourcesHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  isSending(): boolean;
  currentMode(): AgentMode;
  toolsEnabled(): boolean;
  toolsReachModel(): boolean;
  invalidateMcpPermissions(): void;
  notify(kind: ReactiveAgentEventKind, detail?: string): void;
  notifyStateChange(): void;
}
