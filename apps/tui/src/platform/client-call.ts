import type {RemoteCosmewClient} from '@cosmew/sdk';
import type {CosmewClient} from '@cosmew/sdk';

/** Sync SDK mutations live in the backend; await its snapshot before reading their results. */
export function callClient<K extends keyof CosmewClient>(
  client: CosmewClient,
  method: K,
  ...args: Parameters<CosmewClient[K]>
): Promise<Awaited<ReturnType<CosmewClient[K]>>> {
  const remote = client as CosmewClient & Partial<Pick<RemoteCosmewClient, 'call'>>;
  if (typeof remote.call === 'function') {
    const intercepted = interceptors.get(client)?.(method, args);
    return intercepted ? (intercepted as Promise<Awaited<ReturnType<CosmewClient[K]>>>) : remote.call(method, ...args);
  }
  // Invoke immediately in process, preserving local SDK side effects and receiver binding.
  try {
    return Promise.resolve(Reflect.apply(client[method], client, args));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function isRemoteClient(client: CosmewClient): client is CosmewClient & Pick<RemoteCosmewClient, 'call'> {
  return typeof (client as Partial<RemoteCosmewClient>).call === 'function';
}

export type ClientCallInterceptor = (
  method: keyof CosmewClient,
  args: readonly unknown[],
) => Promise<unknown> | undefined;
const interceptors = new WeakMap<CosmewClient, ClientCallInterceptor>();

/** A remote UI bridge may complete a registered reverse prompt instead of sending a second decision RPC. */
export function interceptClientCalls(client: CosmewClient, handler: ClientCallInterceptor): () => void {
  if (interceptors.has(client)) throw new Error('A remote prompt bridge is already installed for this client.');
  interceptors.set(client, handler);
  return () => {
    if (interceptors.get(client) === handler) interceptors.delete(client);
  };
}
