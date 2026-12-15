import type {DesktopNotificationEvent, InteractionEvent, PermissionMode} from '@cosmew/contracts';
import type {AgentMode, ReactiveAgentEventKind} from '../types/client-types';
import type {CosmewBackendPorts} from '../types/ports';

export interface PlanAndQuestionsHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  currentMode(): AgentMode;
  setCurrentMode(mode: AgentMode): void;
  rememberSessionMode(sessionId: string, mode: AgentMode): void;
  deleteTransientSessionMode(sessionId: string): void;
  toolsEnabled(): boolean;
  permissionMode(): PermissionMode;
  setPermissionMode(mode: PermissionMode): PermissionMode;
  notify(kind: ReactiveAgentEventKind, detail?: string): void;
  notifyStateChange(): void;
  notifyDesktop(input: Pick<DesktopNotificationEvent, 'id' | 'kind' | 'sessionId' | 'body'>): void;
  emitInteraction(event: InteractionEvent, sessionId?: string): void;
}
