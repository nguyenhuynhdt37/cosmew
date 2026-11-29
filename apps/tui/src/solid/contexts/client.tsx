/** @jsxImportSource @opentui/solid */
import {createContext, createMemo, createSignal, onCleanup, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {FutrynClient, RemoteCosmewClient} from '@cosmew/sdk';

/** Public SDK surface, without the in-process client's private implementation fields. */
export type CosmewClient = Pick<FutrynClient, keyof FutrynClient>;
export type ClientStatus = ReturnType<CosmewClient['status']>;
export interface ClientState {
  client: CosmewClient;
  revision: Accessor<ReturnType<CosmewClient['currentReactiveEvent']>>;
  status: Accessor<ClientStatus>;
  projectStatus: Accessor<ClientStatus>;
}

/** Subscribe synchronously so a command issued during mount cannot lose its first event. */
export function createClientState(client: CosmewClient): ClientState {
  const [revision, setRevision] = createSignal(client.currentReactiveEvent(), {equals: false});
  const remote = client as CosmewClient & Partial<Pick<RemoteCosmewClient, 'onSnapshotChanged'>>;
  const snapshotBacked = typeof remote.onSnapshotChanged === 'function';
  let streaming: ReturnType<CosmewClient['currentReactiveEvent']> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = (event: ReturnType<CosmewClient['currentReactiveEvent']>) => {
    clearTimeout(timer);
    timer = undefined;
    streaming = undefined;
    setRevision(() => event);
  };
  onCleanup(() => clearTimeout(timer));
  onCleanup(
    client.onReactiveEvent(event => {
      if ((event.kind === 'streaming' || event.kind === 'reasoning') && event.detail !== 'state-changed') {
        streaming = event;
        timer ??= setTimeout(() => {
          if (streaming) publish(streaming);
        }, 50);
      } else if (!snapshotBacked) publish(event);
    }),
  );
  if (typeof remote.onSnapshotChanged === 'function')
    onCleanup(remote.onSnapshotChanged(() => publish(client.currentReactiveEvent())));
  const readStatus = (projectScoped: boolean) =>
    createMemo(() => {
      revision();
      return client.status(projectScoped);
    });
  return {client, revision, status: readStatus(false), projectStatus: readStatus(true)};
}

const ClientContext = createContext<ClientState>();
export function ClientProvider(props: {client: CosmewClient; children: JSX.Element}) {
  const state = createClientState(props.client);
  return <ClientContext.Provider value={state}>{props.children}</ClientContext.Provider>;
}
export function useClientState(): ClientState {
  const state = useContext(ClientContext);
  if (!state) throw new Error('useClient requires ClientProvider');
  return state;
}
export function useClient(): CosmewClient {
  return useClientState().client;
}
export function useStatus(projectScoped = false): Accessor<ClientStatus> {
  const state = useClientState();
  return projectScoped ? state.projectStatus : state.status;
}

export interface ClientEventHandlers {
  reactive?: Parameters<CosmewClient['onReactiveEvent']>[0];
  interaction?: Parameters<CosmewClient['onInteractionEvent']>[0];
  subagent?: Parameters<CosmewClient['onSubagentNotice']>[0];
  background?: Parameters<CosmewClient['onBackgroundTaskEvent']>[0];
  plan?: Parameters<CosmewClient['onPlanProposed']>[0];
}
/** Observer subscriptions never resolve an interaction or grant a permission. */
export function useClientEvents(handlers: ClientEventHandlers): void {
  const client = useClient();
  const remote = client as CosmewClient & Partial<Pick<RemoteCosmewClient, 'onSnapshotChanged'>>;
  const deferred: (() => void)[] = [];
  const publish = (handler: () => void, immediate = false) => {
    if (!immediate && typeof remote.onSnapshotChanged === 'function') deferred.push(handler);
    else handler();
  };
  const stops = [
    client.onReactiveEvent(event =>
      publish(() => handlers.reactive?.(event), ['streaming', 'reasoning', 'tool', 'thinking'].includes(event.kind)),
    ),
    client.onInteractionEvent(event => publish(() => handlers.interaction?.(event))),
    client.onSubagentNotice(event => publish(() => handlers.subagent?.(event))),
    client.onBackgroundTaskEvent(event => publish(() => handlers.background?.(event))),
    client.onPlanProposed(event => publish(() => handlers.plan?.(event))),
  ];
  if (typeof remote.onSnapshotChanged === 'function')
    stops.push(
      remote.onSnapshotChanged(() => {
        for (const publish of deferred.splice(0)) publish();
      }),
    );
  onCleanup(() => {
    deferred.length = 0;
    stops.forEach(stop => stop());
  });
}
export const useEvents = useClientEvents;
