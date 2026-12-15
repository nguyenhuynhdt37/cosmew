import type {Account, ModelInfo, Provider, Selection, TokenOptimizationAudit} from '@cosmew/contracts';
import type {summarizeUsage} from '../../telemetry';
import type {AccountVerification, AgentMode, ClientSessionState, ReactiveAgentEventKind} from '../types/client-types';
import type {CosmewBackendPorts} from '../types/ports';

export interface AccountsStatusSnapshot {
  activeAccount: Account | null;
  activeProvider: Provider | null;
  activeModel: ModelInfo | null;
  selection: Selection | null;
  fastModeSupported: boolean;
}

export interface AccountsAndModelsHost {
  readonly ports: CosmewBackendPorts;
  isSending(): boolean;
  currentSession(): ClientSessionState | null;
  setCurrentSession(session: ClientSessionState | null): void;
  sessionSelection(): Selection | null;
  setSessionSelection(selection: Selection | null): void;
  clearLastUsage(): void;
  currentMode(): AgentMode;
  rememberSessionMode(sessionId: string, mode: AgentMode): void;
  setTransientSessionMode(sessionId: string, mode: AgentMode): void;
  clearSessionView(): void;
  clearSessionAuthorization(): void;
  pauseActiveGoal(reason: string): void;
  status(projectScoped?: boolean): AccountsStatusSnapshot;
  usage(): ReturnType<typeof summarizeUsage>;
  contextTokenOptimization(): TokenOptimizationAudit | undefined;
  notifyAuthSuccess?(input: {id: string; sessionId?: string; body: string}): void;
  notifyStateChange(): void;
  emitReactiveEvent(kind: ReactiveAgentEventKind, detail?: string): void;
}

export interface AccountsModelState {
  readonly accountVerifications: Map<string, Promise<AccountVerification>>;
  readonly metadataRefreshes: Map<string, Promise<void> | null>;
  readonly sessionEfforts: Map<string, string>;
  readonly sessionFastMode: Map<string, boolean>;
}
