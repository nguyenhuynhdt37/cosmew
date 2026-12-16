import {timingSafeEqual} from 'node:crypto';
import {FutrynError, type ProviderAuthProgress} from '@cosmew/contracts';
import {RESOURCE, TOKEN_SHARING_SCOPE} from './types';

const REGISTRATION_CLIENT_ID = 'dynamic_agent_client';
const AGENT_NAME = 'Cosmew';

export interface PendingChatGPTLogin {
  server: ReturnType<typeof Bun.serve>;
  received: Promise<{code: string; clientID?: string}>;
  progress: ProviderAuthProgress;
  pkce: {verifier: string};
  nonce: string;
  redirect: string;
  timer: ReturnType<typeof setTimeout>;
  reject(error: unknown): void;
  respond?(message: string, status: number): void;
  clientID?: string;
  recoveryUsed: boolean;
  abort: AbortController;
}

export function htmlPage(message: string, status = 200): Response {
  return new Response(`<!doctype html><meta charset="utf-8"><title>Cosmew</title><p>${message}</p>`, {
    status,
    headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'},
  });
}

export function buildAuthorizationURL(params: {
  issuer: string;
  hostID: string;
  redirect: string;
  state: string;
  nonce: string;
  challenge: string;
  clientID?: string;
}): string {
  return `${params.issuer}/api/accounts/authorize?${new URLSearchParams({
    client_id: params.clientID ?? REGISTRATION_CLIENT_ID,
    ...(params.clientID ? {} : {agent_name_hint: AGENT_NAME}),
    ext_agent_host_id: params.hostID,
    response_type: 'code',
    redirect_uri: params.redirect,
    scope: `openid profile email offline_access resource.invoke ${TOKEN_SHARING_SCOPE}`,
    resource: RESOURCE,
    state: params.state,
    nonce: params.nonce,
    code_challenge_method: 'S256',
    code_challenge: params.challenge,
  })}`;
}

export function startCallbackServer(params: {
  id: string;
  state: string;
  getLogin: (id: string) => PendingChatGPTLogin | undefined;
  resolve: (value: {code: string; clientID?: string}) => void;
  reject: (error: unknown) => void;
}): ReturnType<typeof Bun.serve> {
  let settled = false;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      if (url.pathname !== '/auth/callback') return new Response('Not found', {status: 404});
      // Chỉ yêu cầu mang đúng state của lần đăng nhập này mới được quyết định kết quả; mọi yêu cầu khác
      // (tiến trình cục bộ khác, trang web) nhận mã 400 và không thể hủy hay hoàn tất phiên đăng nhập đang chờ.
      const given = Buffer.from(url.searchParams.get('state') ?? '');
      const expected = Buffer.from(params.state);
      if (given.length !== expected.length || !timingSafeEqual(given, expected))
        return htmlPage('This request does not belong to the pending sign-in.', 400);
      if (settled) return htmlPage('This sign-in was already answered.', 409);
      settled = true;
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      if (error || !code) {
        params.reject(new FutrynError('AUTH'));
        setTimeout(() => server.stop(), 0);
        return htmlPage('Sign-in failed. Return to Cosmew and try again.', 400);
      }
      // Giữ phản hồi trình duyệt ở trạng thái chờ cho tới khi đổi mã và xác minh danh tính hoàn tất.
      // Chỉ riêng việc nhận được mã ủy quyền chưa đồng nghĩa đăng nhập đã thành công.
      return new Promise<Response>(respond => {
        const login = params.getLogin(params.id);
        if (!login) {
          respond(htmlPage('Sign-in cancelled. Return to Cosmew to start again.', 400));
          return;
        }
        login.respond = (message, status) => respond(htmlPage(message, status));
        params.resolve({code, clientID: url.searchParams.get('client_id') ?? undefined});
      });
    },
  });
  return server;
}
