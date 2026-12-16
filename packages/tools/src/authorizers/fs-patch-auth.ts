import {toCodePointColumn, type LspDiagnostic} from '@cosmew/code-intel';
import type {ToolResult} from '@cosmew/contracts';
import {evaluateWrite} from '@cosmew/security';
import {WriteBoundaryError, type WriteTarget} from '@cosmew/workspace';
import {join} from 'node:path';
import {sandboxConfig, type Audit, type ToolDispatcherOptions, type ToolOutput} from '../context/main';
import type {PreparedTool} from '../handlers/types';
import {lessonPaths} from '../dispatch/lesson-evidence';
import {PatchError} from '../patch/parser';
import {isReadOnlyWriteMode, targetReadDecisionForWrite, writeRuleForTarget} from '../runtimes/apply-patch';
import {outsideWorkingDirectories, readTargetDecision, resolveWorkspacePath} from '../working-roots';
import type {Authorization, CheckpointWritePolicySnapshot, PermissionGateway, PolicyHandler} from './types';

export const FORMAT_TOOLS = new Set(['edit', 'multiedit', 'write', 'apply_patch']);

type PreparedPatch = Extract<PreparedTool, {kind: 'patch'}>;

function checkpointWritePolicy(
  options: ToolDispatcherOptions,
  plan: PreparedPatch['plan'],
): CheckpointWritePolicySnapshot {
  const config = sandboxConfig(options);
  return {
    mode: config.permissionMode,
    roots: JSON.stringify(config.additionalDirectories),
    effects: [
      options.toolPolicy?.('restore_checkpoint'),
      ...plan.changes.map(({snapshot}) =>
        writeRuleForTarget(
          options,
          snapshot.identity ?? snapshot.path,
          join(snapshot.base ?? options.workspace.root, snapshot.path),
        ),
      ),
    ],
  };
}

async function authorizePatch(
  options: ToolDispatcherOptions,
  gateway: PermissionGateway,
  tool: string,
  prepared: PreparedPatch,
  audit: Audit,
  signal?: AbortSignal,
): Promise<Authorization> {
  const {plan} = prepared;
  if (isReadOnlyWriteMode(options))
    return {
      gate: {
        status: 'denied',
        code: 'MODE_RESTRICTED',
        content: 'Read-only mode refuses file changes. Nothing was written.',
      },
      viaSession: false,
    };
  const targets: WriteTarget[] =
    plan.deferred?.targets ??
    plan.changes.map(c => {
      const base = c.snapshot.base ?? options.workspace.root;
      return {
        base,
        relative: c.snapshot.path,
        key: c.snapshot.identity ?? c.snapshot.path,
        absolute: join(base, c.snapshot.path),
      };
    });
  // Ghi trong thư mục làm việc tuân theo chế độ quyền (acceptEdits duyệt sẵn); hồ sơ subagent
  // chỉ đọc không có thư mục gốc nào được ghi.
  const decisions = targets.map(t => {
    const decision = evaluateWrite(t.relative, t.absolute, {
      stateDirectory: options.stateDirectory,
      writable: !outsideWorkingDirectories(options, t.absolute),
    });
    const rule = writeRuleForTarget(options, t.key, t.absolute);
    if (decision.effect === 'deny') return decision;
    if (plan.deferred) {
      const read = targetReadDecisionForWrite(options, t);
      if (read.effect === 'deny') return {effect: 'deny' as const, reason: 'project-read-rule'};
      if (read.effect === 'ask' && read.reason === 'project-read-rule') {
        if (rule === 'deny') return {effect: 'deny' as const, reason: 'project-write-rule'};
        return decision.reason === 'secret-file-write' || decision.reason === 'outside-writable-roots'
          ? decision
          : {effect: 'ask' as const, reason: 'project-write-rule'};
      }
    }
    // Rule allow không bao giờ bỏ qua hỏi duyệt cho tệp tên bí mật; rule deny và ask vẫn áp dụng.
    if (decision.reason === 'secret-file-write' && rule === 'allow') return decision;
    return rule ? {effect: rule, reason: 'project-write-rule'} : decision;
  });
  if (tool === 'restore_checkpoint') {
    const effect = options.toolPolicy?.(tool);
    if (effect) decisions.push({effect, reason: 'project-write-rule'});
  }
  const hasOutsideWrite = targets.some(t => outsideWorkingDirectories(options, t.absolute));
  const denied = decisions.find(d => d.effect === 'deny');
  const decision = denied ??
    decisions.find(d => d.effect === 'ask' && d.reason === 'secret-file-write') ??
    decisions.find(d => d.effect === 'ask' && d.reason === 'outside-writable-roots') ??
    decisions.find(d => d.effect === 'ask') ?? {effect: 'allow' as const, reason: 'project-write-rule'};
  const target = targets
    .map(t => t.key)
    .join(', ')
    .slice(0, 1024);
  return gateway.permission({
    decision,
    request: {
      tool,
      capability: 'fs.write',
      target,
      reason: decision.reason,
      scopeKey: plan.scopeKey,
      ...(hasOutsideWrite ? {review: {outsideWorkspace: true}} : {}),
      diffPreview: options.redact(sanitizePreviewText(plan.diff)),
    },
    grant: plan.scopeKey,
    target,
    audit,
    deniedByPolicy: 'Patch writes are denied by policy. No changes were made.',
    deniedByUser: 'The user denied this patch. No changes were made.',
    signal,
  });
}

/** Thoát các ký tự điều khiển và ghi đè hướng chữ trước khi hiển thị văn bản không tin cậy ở xem trước duyệt. */
export function sanitizePreviewText(text: string): string {
  return text.replace(
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

function knownErrors(options: ToolDispatcherOptions, plan: PreparedPatch['plan']) {
  const lsp = options.codeIntel;
  if (!lsp?.available()) return undefined;
  const known = new Map<string, LspDiagnostic[] | undefined>();
  for (const change of plan.changes) {
    if (change.after === null) continue;
    try {
      const key = change.snapshot.identity ?? change.snapshot.path;
      const file = resolveWorkspacePath(options, key);
      if (readTargetDecision(options, file).effect !== 'allow') continue;
      known.set(key, lsp.knownErrors(file));
    } catch {
      known.set(change.snapshot.identity ?? change.snapshot.path, undefined);
    }
  }
  return known;
}

/**
 * Sau khi ghi xong, các lỗi mới từ language server (chỉ mức ERROR, tối đa 20 mỗi tệp) được thêm
 * vào biên nhận dưới trường `diagnostics` (OpenCode v1 `edit.ts`). Không có server thì bỏ qua.
 */
async function withDiagnostics(
  options: ToolDispatcherOptions,
  output: ToolOutput,
  before: Map<string, LspDiagnostic[] | undefined>,
  signal?: AbortSignal,
): Promise<ToolOutput> {
  if (output.status !== 'ok') return output;
  let receipt: Record<string, unknown>;
  try {
    receipt = JSON.parse(output.content) as Record<string, unknown>;
  } catch {
    return output;
  }
  const lines: string[] = [];
  for (const [path, baseline] of before) {
    let file;
    try {
      file = resolveWorkspacePath(options, path);
      if (readTargetDecision(options, file).effect !== 'allow') continue;
    } catch {
      continue;
    }
    const result = await options.codeIntel!.newErrors(file, baseline, signal).catch(() => undefined);
    if (!result) continue;
    const sourceLines = result.text.split('\n');
    for (const error of result.errors)
      lines.push(
        `${path}:${error.range.start.line + 1}:${toCodePointColumn(sourceLines[error.range.start.line] ?? '', error.range.start.character)}: error: ${error.message.split('\n')[0]!.slice(0, 300)}`,
      );
    if (result.more) lines.push(`${path}: ${result.more} more new error(s) not shown`);
  }
  if (!lines.length) return output;
  return {...output, content: JSON.stringify({...receipt, diagnostics: lines})};
}

export const patchPolicyHandler: PolicyHandler<PreparedPatch> = {
  beforeAuthorize(runtime, state, prepared) {
    if (!prepared.plan.deferred && FORMAT_TOOLS.has(state.call.name) && runtime.patchFormatter.enabled()) {
      return runtime.patchFormatter.format(prepared, state.audit, state.signal).then(() => {
        if (state.checkpointRestore) state.restorePolicy = checkpointWritePolicy(runtime.options, prepared.plan);
      });
    }
    if (state.checkpointRestore) {
      state.restorePolicy = checkpointWritePolicy(runtime.options, prepared.plan);
    }
  },
  authorize(runtime, state, prepared) {
    return authorizePatch(runtime.options, runtime.gateway, state.call.name, prepared, state.audit, state.signal);
  },
  prepareExecution(runtime, state, prepared, authorization): ToolResult | null {
    const lspDenied = state.lspRule?.revalidate();
    if (lspDenied) return state.finish(lspDenied);
    if (isReadOnlyWriteMode(runtime.options))
      return state.finish({
        status: 'denied',
        code: 'MODE_RESTRICTED',
        content: 'Read-only mode refuses file changes. Nothing was written.',
      });
    if (authorization.viaSession && !runtime.options.grants.has('fs.write', prepared.plan.scopeKey))
      return state.finish({
        status: 'denied',
        code: 'DENIED',
        content: 'Patch approval was revoked. No changes were made.',
      });
    if (state.restorePolicy) {
      const currentPolicy = checkpointWritePolicy(runtime.options, prepared.plan);
      if (
        state.restorePolicy.mode !== currentPolicy.mode ||
        state.restorePolicy.roots !== currentPolicy.roots ||
        currentPolicy.effects.some(
          (effect, index) => effect !== 'allow' && effect !== state.restorePolicy!.effects[index],
        )
      )
        return state.finish({
          status: 'denied',
          code: 'DENIED',
          content: 'Restore permissions changed before execution.',
        });
    }
    if (prepared.plan.deferred) {
      for (const target of prepared.plan.deferred.targets) {
        if (
          evaluateWrite(target.relative, target.absolute, {
            stateDirectory: runtime.options.stateDirectory,
            writable: !outsideWorkingDirectories(runtime.options, target.absolute),
          }).effect === 'deny' ||
          writeRuleForTarget(runtime.options, target.key, target.absolute) === 'deny'
        )
          throw new WriteBoundaryError('PROTECTED_PATH');
        if (targetReadDecisionForWrite(runtime.options, target).effect === 'deny') {
          state.audit({target: target.key, phase: 'decided', decision: 'deny', reason: 'revalidation'});
          return state.finish({
            status: 'denied',
            code: 'DENIED',
            content: 'Patch writes are denied by policy. No changes were made.',
          });
        }
      }
      const {lessonPaths: deferredLessonPaths, materialize} = prepared.plan.deferred;
      let materialized: PreparedPatch['plan'];
      try {
        materialized = materialize();
      } catch (error) {
        if (error instanceof PatchError) {
          return state.finish({
            status: 'error',
            code: error.code,
            content: error.message,
            ...(deferredLessonPaths ? {lessonPaths: deferredLessonPaths} : {}),
          });
        }
        throw error;
      }
      prepared.plan.files = materialized.files;
      prepared.plan.changes = materialized.changes;
      prepared.plan.diff = materialized.diff;
      prepared.plan.scopeKey = materialized.scopeKey;
      prepared.plan.trustedRootsOnly = materialized.trustedRootsOnly;
      prepared.plan.deferred = undefined;
    }
    prepared.runtime.revalidate(prepared.plan);
    prepared.plan.onAppliedChanges = changes => {
      if (state.learn) {
        state.changedPaths = lessonPaths(
          changes.map(change => change.path),
          runtime.options.redact,
        );
        if (state.changedPaths.length !== changes.length) state.unscopedChange = true;
      }
      runtime.patchFormatter.recordWrites(changes);
    };
    // Các lỗi language server đã biết trước khi ghi (ADR 0043): chỉ báo cáo lỗi phát sinh mới.
    if (state.checkpointRestore !== 'one-step') {
      state.beforeDiagnostics = knownErrors(runtime.options, prepared.plan);
    }
    return null;
  },
  afterExecute(runtime, state, _prepared, output) {
    if (!state.beforeDiagnostics) return output;
    return withDiagnostics(runtime.options, output, state.beforeDiagnostics, state.signal);
  },
};
