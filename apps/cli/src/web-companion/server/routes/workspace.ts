import {FutrynError} from '@cosmew/contracts';
import {canonicalDirectory} from '../security';
import {buildTasksPayload} from '../serializers';
import {
  ALLOWED_IMAGE_MIMES,
  MAX_ATTACHMENT_BODY_BYTES,
  MAX_ATTACHMENT_UPLOAD_BYTES,
  type AllowedImageMime,
  type WebCompanionContext,
} from '../types';
import {decodeRouteId, readGuardedJsonBody} from './helpers';

interface ParsedModelPatch {
  readonly modelId?: string;
  readonly reasoningEffort?: string;
  readonly fastMode?: boolean;
  readonly scope?: 'session';
}

interface ParsedImageUpload {
  readonly mediaType: AllowedImageMime;
  readonly data: string;
}

export function handleGetTasks(ctx: WebCompanionContext): Response {
  return ctx.jsonResponse(200, buildTasksPayload(ctx.client));
}

export async function handlePostTrust(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const parsed = await readGuardedJsonBody(ctx, req);
  if (!parsed.ok) return parsed.response;

  const {decision} = parsed.body;
  if (decision !== 'allow_session' && decision !== 'allow_always') {
    return ctx.jsonError(400, 'decision must be one of: allow_session, allow_always');
  }
  if (ctx.isBusy()) return ctx.jsonError(409, 'Wait for the current operation to finish before trusting this folder.');

  try {
    if (
      canonicalDirectory(ctx.rawWorkspaceOption) !== ctx.workspace ||
      canonicalDirectory(ctx.client.workspace()) !== ctx.workspace
    ) {
      return ctx.jsonError(409, 'Workspace path changed.');
    }
    if (decision === 'allow_always') ctx.client.trustWorkspace();
    else ctx.client.setToolsEnabled(true);
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {status});
  } catch {
    return ctx.jsonError(400, 'Could not grant folder consent.');
  }
}

export async function handlePostMode(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const parsed = await readGuardedJsonBody(ctx, req);
  if (!parsed.ok) return parsed.response;

  const mode = parsed.body.mode;
  if (mode === 'bypassPermissions') {
    return ctx.jsonError(403, 'bypassPermissions is not permitted in cosmew web');
  }
  if (mode !== 'default' && mode !== 'acceptEdits' && mode !== 'plan') {
    return ctx.jsonError(400, 'mode must be one of: default, acceptEdits, plan');
  }

  try {
    ctx.state.selectedMode = mode;
    ctx.client.setPermissionMode(mode);
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {permissionMode: mode, status});
  } catch (error) {
    if (error instanceof FutrynError && error.code === 'POLICY') {
      return ctx.jsonError(403, error.message);
    }
    return ctx.jsonError(400, 'Could not change permission mode');
  }
}

export function handleGetModels(ctx: WebCompanionContext): Response {
  const status = ctx.client.status();
  const models = ctx.client.cachedModels().map(model => ({
    id: model.id,
    name: model.name,
    reasoningEfforts: model.reasoningEfforts ?? [],
    defaultReasoningEffort: model.defaultReasoningEffort ?? null,
    capabilities: model.capabilities,
    contextLimit: model.contextLimit,
    outputLimit: model.outputLimit,
  }));
  return ctx.jsonResponse(200, {
    accountId: status.activeAccount?.id ?? null,
    providerId: status.activeProvider?.id ?? null,
    activeModelId: status.activeModel?.id ?? status.selection?.modelId ?? null,
    reasoningEffort: status.reasoningEffort ?? null,
    fastMode: Boolean(status.fastMode),
    fastModeSupported: Boolean(status.fastModeSupported),
    models,
  });
}

function parseModelPatch(body: Record<string, unknown>): ParsedModelPatch | string {
  const hasModelId = body.modelId !== undefined;
  const hasEffort = body.reasoningEffort !== undefined;
  const hasFastMode = body.fastMode !== undefined;
  if (!hasModelId && !hasEffort && !hasFastMode) {
    return 'Provide at least one of: modelId, reasoningEffort, fastMode';
  }
  if (hasModelId && (typeof body.modelId !== 'string' || !body.modelId.trim() || body.modelId.length > 200)) {
    return 'Invalid modelId';
  }
  if (
    hasEffort &&
    (typeof body.reasoningEffort !== 'string' || !body.reasoningEffort.trim() || body.reasoningEffort.length > 40)
  ) {
    return 'Invalid reasoningEffort';
  }
  if (hasFastMode && typeof body.fastMode !== 'boolean') {
    return 'fastMode must be a boolean';
  }
  const scope = body.scope === 'session' ? ('session' as const) : undefined;
  if (body.scope !== undefined && scope === undefined) {
    return 'scope must be "session" when provided';
  }
  return {
    ...(hasModelId ? {modelId: (body.modelId as string).trim()} : {}),
    ...(hasEffort ? {reasoningEffort: (body.reasoningEffort as string).trim()} : {}),
    ...(hasFastMode ? {fastMode: body.fastMode as boolean} : {}),
    ...(scope ? {scope} : {}),
  };
}

export async function handlePostModel(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const parsed = await readGuardedJsonBody(ctx, req, {
    busyMessage: 'Cannot change model settings while a turn is running',
  });
  if (!parsed.ok) return parsed.response;

  const patch = parseModelPatch(parsed.body);
  if (typeof patch === 'string') return ctx.jsonError(400, patch);

  const scopeOpt = patch.scope ? {scope: patch.scope} : undefined;
  try {
    if (patch.modelId !== undefined) ctx.client.selectModel(patch.modelId, scopeOpt);
    if (patch.reasoningEffort !== undefined) ctx.client.setReasoningEffort(patch.reasoningEffort, scopeOpt);
    if (patch.fastMode !== undefined) ctx.client.setFastMode(patch.fastMode);
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {status});
  } catch (error) {
    if (error instanceof FutrynError) {
      if (error.code === 'NOT_FOUND') return ctx.jsonError(404, error.message);
      if (error.code === 'POLICY') return ctx.jsonError(409, error.message);
      if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED' || error.code === 'AUTH') {
        return ctx.jsonError(400, error.message);
      }
    }
    return ctx.jsonError(400, 'Could not update model settings');
  }
}

export async function handlePostCompact(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const parsed = await readGuardedJsonBody(ctx, req, {
    optional: true,
    busyMessage: 'Cannot compact while a turn is running',
  });
  if (!parsed.ok) return parsed.response;

  let focus: string | undefined;
  if (parsed.body.focus !== undefined) {
    if (typeof parsed.body.focus !== 'string' || parsed.body.focus.length > 4000) {
      return ctx.jsonError(400, 'focus must be a string up to 4000 characters');
    }
    focus = parsed.body.focus.trim() || undefined;
  }

  ctx.state.opInFlight = true;
  ctx.broadcast('status', ctx.buildStatus());
  try {
    const outcome = await ctx.client.compact(focus, {signal: ctx.lifecycle.signal});
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {outcome, status});
  } catch (error) {
    if (error instanceof FutrynError) {
      if (error.code === 'NOT_FOUND') return ctx.jsonError(404, 'No active session to compact');
      if (error.code === 'POLICY') return ctx.jsonError(409, error.message);
      if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED') return ctx.jsonError(400, error.message);
    }
    return ctx.jsonError(500, 'Compaction failed');
  } finally {
    ctx.state.opInFlight = false;
    ctx.broadcast('status', ctx.buildStatus());
  }
}

function parseImageUpload(body: Record<string, unknown>): ParsedImageUpload | {status: number; message: string} {
  // Tuyệt đối không cho phép client trình duyệt đính kèm đường dẫn hệ thống tệp host tùy ý.
  if (body.path !== undefined) {
    return {status: 400, message: 'Only base64 image uploads are accepted via the Web Companion'};
  }
  const mediaType = body.mediaType;
  if (typeof mediaType !== 'string' || !ALLOWED_IMAGE_MIMES.has(mediaType as AllowedImageMime)) {
    return {status: 400, message: 'mediaType must be one of: image/png, image/jpeg, image/gif, image/webp'};
  }
  const data = body.data;
  if (typeof data !== 'string' || !data.length) {
    return {status: 400, message: 'Expected non-empty base64 string field "data"'};
  }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const decodedBytes = Math.floor((data.length * 3) / 4) - padding;
  if (decodedBytes > MAX_ATTACHMENT_UPLOAD_BYTES) {
    return {status: 413, message: 'Image attachment exceeds 2 MiB limit'};
  }
  return {mediaType: mediaType as AllowedImageMime, data};
}

export async function handlePostAttachment(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const parsed = await readGuardedJsonBody(ctx, req, {
    maxBytes: MAX_ATTACHMENT_BODY_BYTES,
    busyMessage: 'Cannot attach images while a turn is running',
  });
  if (!parsed.ok) return parsed.response;

  const upload = parseImageUpload(parsed.body);
  if ('status' in upload) return ctx.jsonError(upload.status, upload.message);

  try {
    const attachment = await ctx.client.attachImage(upload);
    const attachments = ctx.client.imageAttachments();
    ctx.broadcast('status', ctx.buildStatus());
    return ctx.jsonResponse(201, {attachment, attachments});
  } catch (error) {
    if (error instanceof FutrynError) {
      if (error.code === 'POLICY') return ctx.jsonError(409, error.message);
      if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED') {
        return ctx.jsonError(400, 'Invalid or unsupported image attachment');
      }
    }
    return ctx.jsonError(400, 'Invalid image attachment');
  }
}

export function handleDeleteAttachment(ctx: WebCompanionContext, rawId: string): Response {
  const attachmentId = decodeRouteId(ctx, rawId, 'Invalid attachment ID', 128);
  if (attachmentId instanceof Response) return attachmentId;

  const removed = ctx.client.removeImageAttachment(attachmentId);
  if (!removed) return ctx.jsonError(404, 'Attachment not found');
  const attachments = ctx.client.imageAttachments();
  ctx.broadcast('status', ctx.buildStatus());
  return ctx.jsonResponse(200, {deleted: true, attachments});
}
