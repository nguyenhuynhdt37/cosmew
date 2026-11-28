/** @jsxImportSource @opentui/solid */
import {createContext, createMemo, createSignal, onCleanup, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {FutrynClient} from '@cosmew/sdk';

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
  onCleanup(client.onReactiveEvent(event => setRevision(() => event)));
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
  const stops = [
    client.onReactiveEvent(event => handlers.reactive?.(event)),
    client.onInteractionEvent(event => handlers.interaction?.(event)),
    client.onSubagentNotice(event => handlers.subagent?.(event)),
    client.onBackgroundTaskEvent(event => handlers.background?.(event)),
    client.onPlanProposed(event => handlers.plan?.(event)),
  ];
  onCleanup(() => stops.forEach(stop => stop()));
}
export const useEvents = useClientEvents;
