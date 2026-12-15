import {FutrynError} from '@cosmew/contracts';
import {canonicalDirectory, isJsonContentType, readBoundedJsonBody, readOptionalBoundedJsonBody} from './security';
import {buildTasksPayload} from './serializers';
import {
  ALLOWED_IMAGE_MIMES,
  MAX_ATTACHMENT_BODY_BYTES,
  MAX_ATTACHMENT_UPLOAD_BYTES,
  MAX_BODY_BYTES,
  type AllowedImageMime,
  type WebCompanionContext,
} from './types';

export interface WorkspaceRoutes {
  handleGetTasks(): Response;
  handlePostTrust(req: Request): Promise<Response>;
  handlePostMode(req: Request): Promise<Response>;
  handleGetModels(): Response;
  handlePostModel(req: Request): Promise<Response>;
  handlePostCompact(req: Request): Promise<Response>;
  handlePostAttachment(req: Request): Promise<Response>;
  handleDeleteAttachment(rawId: string): Response;
}

export function createWorkspaceRoutes(ctx: WebCompanionContext): WorkspaceRoutes {
  const {client, workspace, rawWorkspaceOption, lifecycle, state, isBusy, buildStatus, broadcast} = ctx;
  const {jsonResponse, jsonError} = ctx;

  const handleGetTasks = (): Response => jsonResponse(200, buildTasksPayload(client));

  const handlePostTrust = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (state.closing) return jsonError(503, 'Server is shutting down');
    const {decision} = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (decision !== 'allow_session' && decision !== 'allow_always') {
      return jsonError(400, 'decision must be one of: allow_session, allow_always');
    }
    if (isBusy()) return jsonError(409, 'Wait for the current operation to finish before trusting this folder.');
    try {
      if (
        canonicalDirectory(rawWorkspaceOption) !== workspace ||
        canonicalDirectory(client.workspace()) !== workspace
      ) {
        return jsonError(409, 'Workspace path changed.');
      }
      if (decision === 'allow_always') client.trustWorkspace();
      else client.setToolsEnabled(true);
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {status});
    } catch {
      return jsonError(400, 'Could not grant folder consent.');
    }
  };

  const handlePostMode = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (state.closing) return jsonError(503, 'Server is shutting down');
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (state.closing) return jsonError(503, 'Server is shutting down');
    const mode = body.mode;
    if (mode === 'bypassPermissions') {
      return jsonError(403, 'bypassPermissions is not permitted in cosmew web');
    }
    if (mode !== 'default' && mode !== 'acceptEdits' && mode !== 'plan') {
      return jsonError(400, 'mode must be one of: default, acceptEdits, plan');
    }
    try {
      state.selectedMode = mode;
      client.setPermissionMode(mode);
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {permissionMode: mode, status});
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'POLICY') {
        return jsonError(403, error.message);
      }
      return jsonError(400, 'Could not change permission mode');
    }
  };

  const handleGetModels = (): Response => {
    const status = client.status();
    const models = client.cachedModels().map(m => ({
      id: m.id,
      name: m.name,
      reasoningEfforts: m.reasoningEfforts ?? [],
      defaultReasoningEffort: m.defaultReasoningEffort ?? null,
      capabilities: m.capabilities,
      contextLimit: m.contextLimit,
      outputLimit: m.outputLimit,
    }));
    return jsonResponse(200, {
      accountId: status.activeAccount?.id ?? null,
      providerId: status.activeProvider?.id ?? null,
      activeModelId: status.activeModel?.id ?? status.selection?.modelId ?? null,
      reasoningEffort: status.reasoningEffort ?? null,
      fastMode: Boolean(status.fastMode),
      fastModeSupported: Boolean(status.fastModeSupported),
      models,
    });
  };

  const handlePostModel = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot change model settings while a turn is running');
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot change model settings while a turn is running');

    const hasModelId = body.modelId !== undefined;
    const hasEffort = body.reasoningEffort !== undefined;
    const hasFastMode = body.fastMode !== undefined;
    if (!hasModelId && !hasEffort && !hasFastMode) {
      return jsonError(400, 'Provide at least one of: modelId, reasoningEffort, fastMode');
    }
    if (hasModelId && (typeof body.modelId !== 'string' || !body.modelId.trim() || body.modelId.length > 200)) {
      return jsonError(400, 'Invalid modelId');
    }
    if (
      hasEffort &&
      (typeof body.reasoningEffort !== 'string' || !body.reasoningEffort.trim() || body.reasoningEffort.length > 40)
    ) {
      return jsonError(400, 'Invalid reasoningEffort');
    }
    if (hasFastMode && typeof body.fastMode !== 'boolean') {
      return jsonError(400, 'fastMode must be a boolean');
    }
    const scope = body.scope === 'session' ? ('session' as const) : undefined;
    if (body.scope !== undefined && scope === undefined) {
      return jsonError(400, 'scope must be "session" when provided');
    }

    try {
      if (hasModelId) {
        client.selectModel((body.modelId as string).trim(), scope ? {scope} : undefined);
      }
      if (hasEffort) {
        client.setReasoningEffort((body.reasoningEffort as string).trim(), scope ? {scope} : undefined);
      }
      if (hasFastMode) {
        client.setFastMode(body.fastMode as boolean);
      }
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {status});
    } catch (error) {
      if (error instanceof FutrynError) {
        if (error.code === 'NOT_FOUND') return jsonError(404, error.message);
        if (error.code === 'POLICY') return jsonError(409, error.message);
        if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED' || error.code === 'AUTH') {
          return jsonError(400, error.message);
        }
      }
      return jsonError(400, 'Could not update model settings');
    }
  };

  const handlePostCompact = async (req: Request): Promise<Response> => {
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot compact while a turn is running');
    const body = await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot compact while a turn is running');

    let focus: string | undefined;
    if (body.focus !== undefined) {
      if (typeof body.focus !== 'string' || body.focus.length > 4000) {
        return jsonError(400, 'focus must be a string up to 4000 characters');
      }
      focus = body.focus.trim() || undefined;
    }

    state.opInFlight = true;
    broadcast('status', buildStatus());
    try {
      const outcome = await client.compact(focus, {signal: lifecycle.signal});
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {outcome, status});
    } catch (error) {
      if (error instanceof FutrynError) {
        if (error.code === 'NOT_FOUND') return jsonError(404, 'No active session to compact');
        if (error.code === 'POLICY') return jsonError(409, error.message);
        if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED') return jsonError(400, error.message);
      }
      return jsonError(500, 'Compaction failed');
    } finally {
      state.opInFlight = false;
      broadcast('status', buildStatus());
    }
  };

  const handlePostAttachment = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot attach images while a turn is running');
    const body = await readBoundedJsonBody(req, MAX_ATTACHMENT_BODY_BYTES);
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot attach images while a turn is running');

    // Never allow browser clients to attach arbitrary host filesystem paths.
    if (body.path !== undefined) {
      return jsonError(400, 'Only base64 image uploads are accepted via the Web Companion');
    }
    const mediaType = body.mediaType;
    if (typeof mediaType !== 'string' || !ALLOWED_IMAGE_MIMES.has(mediaType as AllowedImageMime)) {
      return jsonError(400, 'mediaType must be one of: image/png, image/jpeg, image/gif, image/webp');
    }
    const data = body.data;
    if (typeof data !== 'string' || !data.length) {
      return jsonError(400, 'Expected non-empty base64 string field "data"');
    }
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const decodedBytes = Math.floor((data.length * 3) / 4) - padding;
    if (decodedBytes > MAX_ATTACHMENT_UPLOAD_BYTES) {
      return jsonError(413, 'Image attachment exceeds 2 MiB limit');
    }

    try {
      const attachment = await client.attachImage({
        mediaType: mediaType as AllowedImageMime,
        data,
      });
      const attachments = client.imageAttachments();
      broadcast('status', buildStatus());
      return jsonResponse(201, {attachment, attachments});
    } catch (error) {
      if (error instanceof FutrynError) {
        if (error.code === 'POLICY') return jsonError(409, error.message);
        if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED') {
          return jsonError(400, 'Invalid or unsupported image attachment');
        }
      }
      return jsonError(400, 'Invalid image attachment');
    }
  };

  const handleDeleteAttachment = (rawId: string): Response => {
    let attachmentId: string;
    try {
      attachmentId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid attachment ID');
    }
    if (!attachmentId || attachmentId.length > 128) return jsonError(400, 'Invalid attachment ID');
    const removed = client.removeImageAttachment(attachmentId);
    if (!removed) return jsonError(404, 'Attachment not found');
    const attachments = client.imageAttachments();
    broadcast('status', buildStatus());
    return jsonResponse(200, {deleted: true, attachments});
  };

  return {
    handleGetTasks,
    handlePostTrust,
    handlePostMode,
    handleGetModels,
    handlePostModel,
    handlePostCompact,
    handlePostAttachment,
    handleDeleteAttachment,
  };
}
