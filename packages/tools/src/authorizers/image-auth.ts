import {permissionRuleDecision, type PermissionDecision} from '@cosmew/contracts';
import {evaluateWrite} from '@cosmew/security';
import {contentHash, type WriteTarget} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../context/types';
import {lessonPaths} from '../dispatch/lesson-evidence';
import {isReadOnlyWriteMode, writeRuleForTarget} from '../runtimes/apply-patch';
import {outsideWorkingDirectories} from '../working-roots';
import {sanitizePreviewText} from './fs-patch-auth';
import {authorizeRead, revalidateRead} from './fs-read-auth';
import type {ActivePreparedTool, ImageWriteAuthSnapshot, InvokePolicyState, PolicyHandler} from './types';

type PreparedImageWrite = Extract<ActivePreparedTool, {kind: 'image-write'}>;

const READ_ONLY_DENIED_MESSAGE = 'Read-only mode refuses image generation and file writes. Nothing was written.';
const POLICY_DENIED_MESSAGE = 'Image generation write is denied by policy. Nothing was written.';
const USER_DENIED_MESSAGE = 'The user denied image generation. Nothing was written.';
const MAX_PROMPT_PREVIEW_CHARS = 200;

function toolRuleForImage(options: ToolDispatcherOptions, tool: string): 'allow' | 'ask' | 'deny' | undefined {
  const direct = options.toolPolicy?.(tool);
  const rules = options.permissionRules?.();
  const fromRules = rules ? permissionRuleDecision(rules, {tool: 'Tool', target: tool}) : undefined;
  if (direct === 'deny' || fromRules === 'deny') return 'deny';
  if (direct === 'ask' || fromRules === 'ask') return 'ask';
  return direct ?? fromRules;
}

function readFallbackContext(options: ToolDispatcherOptions, prepared: PreparedImageWrite) {
  if (prepared.preview?.source === 'explicit') return {fallbackEnabled: false, candidateCount: 1};
  try {
    const status = options.web?.imageGeneration?.status?.();
    if (!status) return {fallbackEnabled: false, candidateCount: 0};
    return {fallbackEnabled: status.fallbackEnabled, candidateCount: status.candidates.length};
  } catch {
    return {fallbackEnabled: false, candidateCount: 0};
  }
}

function evaluateImageWrite(options: ToolDispatcherOptions, tool: string, destination: WriteTarget) {
  const outsideWorkspace = outsideWorkingDirectories(options, destination.absolute);
  const base = evaluateWrite(destination.relative, destination.absolute, {
    stateDirectory: options.stateDirectory,
    writable: !outsideWorkspace,
  });
  const editRule = writeRuleForTarget(options, destination.key, destination.absolute);
  const toolRule = toolRuleForImage(options, tool);

  let decision: PermissionDecision;
  if (base.effect === 'deny') {
    decision = base;
  } else if (editRule === 'deny' || toolRule === 'deny') {
    decision = {effect: 'deny', reason: toolRule === 'deny' ? 'tool-policy' : 'project-write-rule'};
  } else if (base.reason === 'secret-file-write') {
    // Rule allow và acceptEdits không bao giờ bỏ qua hỏi duyệt cho tệp có tên bí mật (ADR 0191).
    decision = base;
  } else if (editRule === 'ask' || toolRule === 'ask') {
    decision = {
      effect: 'ask',
      reason: base.reason === 'outside-writable-roots' ? 'outside-writable-roots' : 'project-write-rule',
    };
  } else if (base.reason === 'outside-writable-roots') {
    // Chỉ rule allow Edit tường minh cho đích bên ngoài mới bỏ qua được hỏi duyệt ngoài workspace.
    decision = editRule === 'allow' ? {effect: 'allow', reason: 'project-write-rule'} : base;
  } else if (editRule === 'allow' || toolRule === 'allow') {
    decision = {effect: 'allow', reason: 'project-write-rule'};
  } else {
    decision = base;
  }

  return {decision, outsideWorkspace, editRule, toolRule};
}

function safeLivePreview(options: ToolDispatcherOptions, prepared: PreparedImageWrite): PreparedImageWrite['preview'] {
  if (!options.web?.imageGeneration?.preview) return null;
  try {
    return (
      options.web.imageGeneration.preview({
        model: prepared.request.model,
        account: prepared.request.account,
      }) ?? null
    );
  } catch {
    return null;
  }
}

function imageWriteScopeKey(
  options: ToolDispatcherOptions,
  prepared: PreparedImageWrite,
  preview?: PreparedImageWrite['preview'],
): string {
  const resolvedPreview = preview === undefined ? prepared.preview : preview;
  const {fallbackEnabled} = readFallbackContext(options, prepared);
  const modelScope = resolvedPreview
    ? [resolvedPreview.candidate.accountId, resolvedPreview.candidate.providerId, resolvedPreview.candidate.modelId]
    : [prepared.request.account ?? null, prepared.request.model ?? null];
  const refScope = prepared.referenceFiles?.length ? prepared.referenceFiles.map(f => f.absolute) : null;
  return (
    'image:' +
    contentHash(
      JSON.stringify([
        options.workspace.root,
        prepared.destination.base,
        prepared.destination.relative,
        prepared.destination.absolute,
        prepared.overwrite,
        fallbackEnabled,
        modelScope,
        ...(refScope ? [refScope] : []),
        'image-write-v1',
      ]),
    )
  );
}

function buildDiffPreview(options: ToolDispatcherOptions, prepared: PreparedImageWrite): string {
  const lines = [`Output: ${prepared.target} (${prepared.overwrite ? 'overwrite allowed' : 'create new'})`];
  if (prepared.referenceFiles?.length) {
    lines.push(`References: ${prepared.referenceFiles.map(f => f.relative).join(', ')}`);
  }
  if (prepared.preview) {
    const {candidate, source} = prepared.preview;
    const {fallbackEnabled, candidateCount} = readFallbackContext(options, prepared);
    const fallbackNote =
      fallbackEnabled && candidateCount > 1 ? ` · fallback enabled across ${candidateCount} models` : '';
    lines.push(
      `Model: ${candidate.accountAlias} · ${candidate.providerId}/${candidate.modelId} [${source}${fallbackNote}]`,
    );
  }
  const redactedPrompt = options.redact(prepared.request.prompt).replace(/\s+/g, ' ').trim();
  const shortPrompt =
    redactedPrompt.length > MAX_PROMPT_PREVIEW_CHARS
      ? `${redactedPrompt.slice(0, MAX_PROMPT_PREVIEW_CHARS - 1)}…`
      : redactedPrompt;
  lines.push(`Prompt: ${shortPrompt}`);
  return options.redact(sanitizePreviewText(lines.join('\n')));
}

function checkImageWriteStillAllowed(
  options: ToolDispatcherOptions,
  toolName: string,
  prepared: PreparedImageWrite,
  snapshot: ImageWriteAuthSnapshot | undefined,
  viaSession: boolean,
  verifyModelScope: boolean,
): {auditReason: string; output: ToolOutput} | null {
  if (isReadOnlyWriteMode(options)) {
    return {
      auditReason: 'mode-restricted',
      output: {
        status: 'denied',
        code: 'MODE_RESTRICTED',
        content: READ_ONLY_DENIED_MESSAGE,
        target: prepared.target,
      },
    };
  }
  const current = evaluateImageWrite(options, toolName, prepared.destination);
  if (current.decision.effect === 'deny') {
    return {
      auditReason: 'revalidation',
      output: {status: 'denied', code: 'DENIED', content: POLICY_DENIED_MESSAGE, target: prepared.target},
    };
  }
  if (!snapshot) return null;
  if (viaSession && !options.grants.has('fs.write', snapshot.scopeKey)) {
    return {
      auditReason: 'revalidation',
      output: {
        status: 'denied',
        code: 'DENIED',
        content: 'Image generation approval was revoked. Nothing was written.',
        target: prepared.target,
      },
    };
  }
  if (options.grants.generationFor('fs.write') !== snapshot.generation) {
    return {
      auditReason: 'approval-revoked',
      output: {
        status: 'denied',
        code: 'APPROVAL_REVOKED',
        content: 'Permissions changed before execution. Nothing was written.',
        target: prepared.target,
      },
    };
  }
  const tightened =
    (snapshot.decisionEffect === 'allow' && current.decision.effect !== 'allow') ||
    (!snapshot.outsideWorkspace && current.outsideWorkspace && current.decision.effect !== 'allow') ||
    (current.decision.reason === 'secret-file-write' && snapshot.decisionReason !== 'secret-file-write') ||
    (current.editRule === 'ask' && snapshot.editRule !== 'ask') ||
    (current.toolRule === 'ask' && snapshot.toolRule !== 'ask');
  if (tightened) {
    return {
      auditReason: 'revalidation',
      output: {
        status: 'denied',
        code: 'DENIED',
        content: 'Image generation permissions tightened before execution. Nothing was written.',
        target: prepared.target,
      },
    };
  }
  if (verifyModelScope && options.web?.imageGeneration?.preview) {
    const livePreview = safeLivePreview(options, prepared);
    if (imageWriteScopeKey(options, prepared, livePreview) !== snapshot.scopeKey) {
      return {
        auditReason: 'revalidation',
        output: {
          status: 'denied',
          code: 'DENIED',
          content: 'Image generation model or account changed before execution. Nothing was written.',
          target: prepared.target,
        },
      };
    }
  }
  return null;
}

function denyRevalidation(
  state: InvokePolicyState,
  prepared: PreparedImageWrite,
  auditReason: string,
  output: ToolOutput,
) {
  state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: auditReason});
  return state.finish(output);
}

export const imageWritePolicyHandler: PolicyHandler<PreparedImageWrite> = {
  async authorize(runtime, state, prepared) {
    const {options, gateway} = runtime;
    if (isReadOnlyWriteMode(options)) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mode-restricted'});
      return {
        gate: {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: READ_ONLY_DENIED_MESSAGE,
          target: prepared.target,
        },
        viaSession: false,
      };
    }

    const referenceReads: Array<NonNullable<ImageWriteAuthSnapshot['referenceReads']>[number]> = [];
    for (const refFile of prepared.referenceFiles ?? []) {
      const readAuth = await authorizeRead({
        options,
        gateway,
        tool: state.call.name,
        file: refFile,
        audit: state.audit,
        signal: state.signal,
      });
      if (readAuth.gate) return {gate: readAuth.gate, viaSession: false};
      referenceReads.push({file: refFile, viaSession: readAuth.viaSession, decision: readAuth.readDecision});
    }

    const evaluated = evaluateImageWrite(options, state.call.name, prepared.destination);
    const scopeKey = imageWriteScopeKey(options, prepared);
    const generation = options.grants.generationFor('fs.write');
    state.imageAuth = {
      scopeKey,
      decisionEffect: evaluated.decision.effect,
      decisionReason: evaluated.decision.reason,
      generation,
      outsideWorkspace: evaluated.outsideWorkspace,
      editRule: evaluated.editRule,
      toolRule: evaluated.toolRule,
      ...(referenceReads.length > 0 ? {referenceReads} : {}),
    };

    return gateway.permission({
      decision: evaluated.decision,
      request: {
        tool: state.call.name,
        capability: 'fs.write',
        target: prepared.target,
        reason: evaluated.decision.reason,
        scopeKey,
        ...(evaluated.outsideWorkspace ? {review: {outsideWorkspace: true}} : {}),
        diffPreview: buildDiffPreview(options, prepared),
      },
      grant: scopeKey,
      target: prepared.target,
      audit: state.audit,
      deniedByPolicy: POLICY_DENIED_MESSAGE,
      deniedByUser: USER_DENIED_MESSAGE,
      signal: state.signal,
    });
  },

  revalidate(runtime, state, prepared, authorization) {
    const {options} = runtime;
    for (const ref of state.imageAuth?.referenceReads ?? []) {
      const readFailure = revalidateRead({
        options,
        file: ref.file,
        viaSession: ref.viaSession,
        audit: state.audit,
        authorizedDecision: ref.decision,
      });
      if (readFailure) return state.finish(readFailure);
    }
    const failure = checkImageWriteStillAllowed(
      options,
      state.call.name,
      prepared,
      state.imageAuth,
      authorization.viaSession,
      true,
    );
    if (failure) return denyRevalidation(state, prepared, failure.auditReason, failure.output);

    // Phòng vệ trường hợp chế độ/policy/grant bị siết chặt hơn trong lúc chờ provider tạo ảnh từ xa.
    const snapshot = state.imageAuth;
    const toolName = state.call.name;
    const viaSession = authorization.viaSession;
    prepared.revalidateBeforeWrite = () => {
      const postFailure = checkImageWriteStillAllowed(options, toolName, prepared, snapshot, viaSession, false);
      if (!postFailure) return null;
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: postFailure.auditReason});
      return postFailure.output;
    };
    return null;
  },

  afterExecute(runtime, state, prepared, output) {
    if (output.status === 'ok' && state.learn) {
      state.changedPaths = lessonPaths([prepared.destination.key], runtime.options.redact);
      if (state.changedPaths.length !== 1) state.unscopedChange = true;
    }
    return output;
  },
};
