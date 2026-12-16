import {permissionRuleDecision, type PermissionDecision} from '@cosmew/contracts';
import {evaluateWrite} from '@cosmew/security';
import {contentHash, type WriteTarget} from '@cosmew/workspace';
import {type ToolDispatcherOptions} from '../context/main';
import {lessonPaths} from '../dispatch/lesson-evidence';
import {isReadOnlyWriteMode, writeRuleForTarget} from '../runtimes/apply-patch';
import {outsideWorkingDirectories} from '../working-roots';
import type {ActivePreparedTool, InvokePolicyState, PolicyHandler} from './types';

type PreparedImageWrite = Extract<ActivePreparedTool, {kind: 'image-write'}>;

interface ImageAuthSnapshot {
  scopeKey: string;
  decisionEffect: PermissionDecision['effect'];
  decisionReason: string;
  generation: number;
  outsideWorkspace: boolean;
  editRule?: 'allow' | 'ask' | 'deny';
  toolRule?: 'allow' | 'ask' | 'deny';
}

const READ_ONLY_DENIED_MESSAGE = 'Read-only mode refuses image generation and file writes. Nothing was written.';
const POLICY_DENIED_MESSAGE = 'Image generation write is denied by policy. Nothing was written.';
const USER_DENIED_MESSAGE = 'The user denied image generation. Nothing was written.';
const MAX_PROMPT_PREVIEW_CHARS = 200;

const imageAuthSnapshots = new WeakMap<InvokePolicyState, ImageAuthSnapshot>();

function sanitizePreviewText(text: string): string {
  return text.replace(
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

function toolRuleForImage(options: ToolDispatcherOptions, tool: string): 'allow' | 'ask' | 'deny' | undefined {
  const direct = options.toolPolicy?.(tool);
  const rules = options.permissionRules?.();
  const fromRules = rules ? permissionRuleDecision(rules, {tool: 'Tool', target: tool}) : undefined;
  if (direct === 'deny' || fromRules === 'deny') return 'deny';
  if (direct === 'ask' || fromRules === 'ask') return 'ask';
  return direct ?? fromRules;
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
    // Allow rules and acceptEdits never waive prompts for secret-named files (ADR 0191).
    decision = base;
  } else if (editRule === 'ask' || toolRule === 'ask') {
    decision = {
      effect: 'ask',
      reason: base.reason === 'outside-writable-roots' ? 'outside-writable-roots' : 'project-write-rule',
    };
  } else if (base.reason === 'outside-writable-roots') {
    // Only an explicit Edit allow rule for the external target can waive outside-workspace prompts.
    decision = editRule === 'allow' ? {effect: 'allow', reason: 'project-write-rule'} : base;
  } else if (editRule === 'allow' || toolRule === 'allow') {
    decision = {effect: 'allow', reason: 'project-write-rule'};
  } else {
    decision = base;
  }

  return {decision, outsideWorkspace, editRule, toolRule};
}

function imageWriteScopeKey(
  options: ToolDispatcherOptions,
  prepared: PreparedImageWrite,
  preview?: PreparedImageWrite['preview'],
): string {
  const resolvedPreview = preview === undefined ? prepared.preview : preview;
  const modelScope = resolvedPreview
    ? [resolvedPreview.candidate.accountId, resolvedPreview.candidate.providerId, resolvedPreview.candidate.modelId]
    : [prepared.request.account ?? null, prepared.request.model ?? null];
  return (
    'image:' +
    contentHash(
      JSON.stringify([
        options.workspace.root,
        prepared.destination.base,
        prepared.destination.relative,
        prepared.destination.absolute,
        prepared.overwrite,
        modelScope,
        'image-write-v1',
      ]),
    )
  );
}

function buildDiffPreview(options: ToolDispatcherOptions, prepared: PreparedImageWrite): string {
  const lines = [`Output: ${prepared.target} (${prepared.overwrite ? 'overwrite allowed' : 'create new'})`];
  if (prepared.preview) {
    const {candidate, source} = prepared.preview;
    lines.push(`Model: ${candidate.accountAlias} · ${candidate.providerId}/${candidate.modelId} [${source}]`);
  }
  const redactedPrompt = options.redact(prepared.request.prompt).replace(/\s+/g, ' ').trim();
  const shortPrompt =
    redactedPrompt.length > MAX_PROMPT_PREVIEW_CHARS
      ? `${redactedPrompt.slice(0, MAX_PROMPT_PREVIEW_CHARS - 1)}…`
      : redactedPrompt;
  lines.push(`Prompt: ${shortPrompt}`);
  return options.redact(sanitizePreviewText(lines.join('\n')));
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

    const evaluated = evaluateImageWrite(options, state.call.name, prepared.destination);
    const scopeKey = imageWriteScopeKey(options, prepared);
    const generation = options.grants.generationFor('fs.write');
    imageAuthSnapshots.set(state, {
      scopeKey,
      decisionEffect: evaluated.decision.effect,
      decisionReason: evaluated.decision.reason,
      generation,
      outsideWorkspace: evaluated.outsideWorkspace,
      editRule: evaluated.editRule,
      toolRule: evaluated.toolRule,
    });

    return gateway.permission(
      evaluated.decision,
      {
        tool: state.call.name,
        capability: 'fs.write',
        target: prepared.target,
        reason: evaluated.decision.reason,
        scopeKey,
        ...(evaluated.outsideWorkspace ? {review: {outsideWorkspace: true}} : {}),
        diffPreview: buildDiffPreview(options, prepared),
      },
      scopeKey,
      prepared.target,
      state.audit,
      POLICY_DENIED_MESSAGE,
      USER_DENIED_MESSAGE,
      state.signal,
    );
  },

  revalidate(runtime, state, prepared, authorization) {
    const {options} = runtime;
    if (isReadOnlyWriteMode(options)) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mode-restricted'});
      return state.finish({
        status: 'denied',
        code: 'MODE_RESTRICTED',
        content: READ_ONLY_DENIED_MESSAGE,
        target: prepared.target,
      });
    }

    const current = evaluateImageWrite(options, state.call.name, prepared.destination);
    if (current.decision.effect === 'deny') {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return state.finish({
        status: 'denied',
        code: 'DENIED',
        content: POLICY_DENIED_MESSAGE,
        target: prepared.target,
      });
    }

    const snapshot = imageAuthSnapshots.get(state);
    if (snapshot) {
      if (authorization.viaSession && !options.grants.has('fs.write', snapshot.scopeKey)) {
        state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
        return state.finish({
          status: 'denied',
          code: 'DENIED',
          content: 'Image generation approval was revoked. Nothing was written.',
          target: prepared.target,
        });
      }
      if (options.grants.generationFor('fs.write') !== snapshot.generation) {
        state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'approval-revoked'});
        return state.finish({
          status: 'denied',
          code: 'APPROVAL_REVOKED',
          content: 'Permissions changed before execution. Nothing was written.',
          target: prepared.target,
        });
      }
      const tightened =
        (snapshot.decisionEffect === 'allow' && current.decision.effect !== 'allow') ||
        (!snapshot.outsideWorkspace && current.outsideWorkspace && current.decision.effect !== 'allow') ||
        (current.decision.reason === 'secret-file-write' && snapshot.decisionReason !== 'secret-file-write') ||
        (current.editRule === 'ask' && snapshot.editRule !== 'ask') ||
        (current.toolRule === 'ask' && snapshot.toolRule !== 'ask');
      if (tightened) {
        state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
        return state.finish({
          status: 'denied',
          code: 'DENIED',
          content: 'Image generation permissions tightened before execution. Nothing was written.',
          target: prepared.target,
        });
      }
      if (options.web?.imageGeneration?.preview) {
        let livePreview: PreparedImageWrite['preview'] = null;
        try {
          livePreview =
            options.web.imageGeneration.preview({
              model: prepared.request.model,
              account: prepared.request.account,
            }) ?? null;
        } catch {
          livePreview = null;
        }
        if (imageWriteScopeKey(options, prepared, livePreview) !== snapshot.scopeKey) {
          state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
          return state.finish({
            status: 'denied',
            code: 'DENIED',
            content: 'Image generation model or account changed before execution. Nothing was written.',
            target: prepared.target,
          });
        }
      }
    }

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
