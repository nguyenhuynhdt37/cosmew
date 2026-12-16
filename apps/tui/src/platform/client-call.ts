import type {RemoteCosmewClient} from '@cosmew/sdk';
import type {CosmewClient} from '@cosmew/sdk';

/** Các thao tác ghi đồng bộ của SDK nằm trong backend; chờ snapshot của nó trước khi đọc kết quả. */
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
  // Gọi ngay trong tiến trình, giữ nguyên hiệu ứng phụ cục bộ của SDK và ngữ cảnh receiver.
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

/** Cầu nối UI từ xa có thể hoàn tất prompt đảo đã đăng ký thay vì gửi RPC quyết định thứ hai. */
export function interceptClientCalls(client: CosmewClient, handler: ClientCallInterceptor): () => void {
  if (interceptors.has(client)) throw new Error('A remote prompt bridge is already installed for this client.');
  interceptors.set(client, handler);
  return () => {
    if (interceptors.get(client) === handler) interceptors.delete(client);
  };
}
