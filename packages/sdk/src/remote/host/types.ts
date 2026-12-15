import type {DesktopNotificationEvent, ModelEvent} from '@cosmew/contracts';
import type {FutrynClient} from '../../client';
import type {RemoteBackendMessage, RemoteHostTransport, RemoteStateSnapshot} from '../protocol';

export interface CosmewIpcHostOptions {
  onShutdown?: (options?: {timeoutMs?: number}) => Promise<void> | void;
  detachOnDisconnect?: boolean;
  onClientsChanged?: (count: number) => void;
  onSnapshotChanged?: () => void;
  isBusy?: () => boolean;
  onIdleProtocolMismatch?: () => void;
  redactPrompt?: (prompt: string) => string;
  onBackgroundNotification?: (notification: DesktopNotificationEvent) => void;
}

export type UiHandlers = {permission: boolean; question: boolean; plan: boolean};
export type StreamItem = Extract<RemoteBackendMessage, {type: 'stream-item'}>;

export interface ClientConnection {
  id: number;
  transport: RemoteHostTransport;
  handshakeDone: boolean;
  lastState?: RemoteStateSnapshot;
  focused?: boolean;
  uiHandlers: UiHandlers;
  attachedStreams: Set<string>;
}

export interface PendingReverseCall {
  connection: ClientConnection;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface ActiveStream {
  history: ReturnType<FutrynClient['activeSession']>;
  prompt: string | null;
  replay: Map<StreamItem, number>;
  replayBytes: number;
  controller: AbortController;
  cancelled: boolean;
  iterator?: AsyncIterator<ModelEvent>;
  push(event: ModelEvent): void;
  flush(): void;
}
