import {isJsonContentType, readBoundedJsonBody, readOptionalBoundedJsonBody} from '../security';
import {MAX_BODY_BYTES, type WebCompanionContext} from '../types';

export type GuardedBodyResult = {ok: true; body: Record<string, unknown>} | {ok: false; response: Response};

export interface GuardedBodyOptions {
  readonly maxBytes?: number;
  readonly optional?: boolean;
  readonly busyMessage?: string;
}

export function requireJsonContentType(ctx: WebCompanionContext, req: Request): Response | null {
  if (isJsonContentType(req.headers.get('content-type'))) return null;
  return ctx.jsonError(415, 'Content-Type must be application/json');
}

export function decodeRouteId(
  ctx: WebCompanionContext,
  rawId: string,
  invalidMessage: string,
  maxLength?: number,
): string | Response {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawId);
  } catch {
    return ctx.jsonError(400, invalidMessage);
  }
  if (maxLength !== undefined && (!decoded || decoded.length > maxLength)) {
    return ctx.jsonError(400, invalidMessage);
  }
  return decoded;
}

/**
 * Kiểm tra điều kiện đang đóng/đang bận cả trước và sau khi đọc body yêu cầu
 * để quá trình tắt máy hoặc turn đồng thời không lọt qua khoảng hở TOCTOU.
 */
export async function readGuardedJsonBody(
  ctx: WebCompanionContext,
  req: Request,
  options: GuardedBodyOptions = {},
): Promise<GuardedBodyResult> {
  if (!options.optional) {
    const contentTypeErr = requireJsonContentType(ctx, req);
    if (contentTypeErr) return {ok: false, response: contentTypeErr};
  }
  if (ctx.state.closing) return {ok: false, response: ctx.jsonError(503, 'Server is shutting down')};
  if (options.busyMessage && ctx.isBusy()) return {ok: false, response: ctx.jsonError(409, options.busyMessage)};

  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;
  const body = options.optional
    ? await readOptionalBoundedJsonBody(req, maxBytes)
    : await readBoundedJsonBody(req, maxBytes);

  if (ctx.state.closing) return {ok: false, response: ctx.jsonError(503, 'Server is shutting down')};
  if (options.busyMessage && ctx.isBusy()) return {ok: false, response: ctx.jsonError(409, options.busyMessage)};

  return {ok: true, body};
}
