import {toCodePointColumn, type LspDiagnostic} from '@cosmew/code-intel';
import type {PermissionDecision, ToolResult} from '@cosmew/contracts';
import {evaluateWrite} from '@cosmew/security';
import {WriteBoundaryError, type ResolvedPath, type WriteTarget} from '@cosmew/workspace';
import {join} from 'node:path';
import {sandboxConfig, type Audit, type ToolDispatcherOptions, type ToolOutput} from '../context';
import type {PreparedTool} from '../handlers/types';
import {lessonPaths} from '../lesson-evidence';
import {PatchError} from '../patch/parser';
import {
  isReadOnlyWriteMode,
  singlePathRuleDecision,
  targetReadDecisionForWrite,
  writeRuleForTarget,
} from '../runtimes/apply-patch';
import {readTargetDecision, resolveWorkspacePath, outsideWorkingDirectories} from '../working-roots';
import {readDenialMessage} from './permission';
import type {
  Authorization,
  CheckpointWritePolicySnapshot,
  LspRuleAuthorization,
  PermissionGateway,
  PolicyHandler,
} from './types';

export const FORMAT_TOOLS = new Set(['edit', 'multiedit', 'write', 'apply_patch']);
export const isLspTool = (name: string): boolean => name === 'lsp' || name === 'lsp_rename';

type PreparedRead = Extract<PreparedTool, {kind: 'read'}>;
type PreparedSearch = Extract<PreparedTool, {kind: 'search'}>;
type PreparedPatch = Extract<PreparedTool, {kind: 'patch'}>;

function readDecisionExact(options: ToolDispatcherOptions, file: ResolvedPath, skillRead = false): PermissionDecision {
  const decision = readTargetDecision(options, file, skillRead);
  if (decision.effect === 'deny') return decision;
  const rules = options.permissionRules?.();
  if (rules && file.relative.includes(', ')) {
    const exact = singlePathRuleDecision(rules, 'Read', file.relative);
    if (exact === 'deny') return {effect: 'deny', reason: 'project-read-rule'};
    if (exact === 'ask' && decision.effect === 'allow') return {effect: 'ask', reason: 'project-read-rule'};
  }
  return decision;
}

export async function authorizeRead(
  options: ToolDispatcherOptions,
  gateway: PermissionGateway,
  tool: string,
  file: ResolvedPath,
  audit: Audit,
  signal?: AbortSignal,
  allowPrompt = true,
  skillRead = false,
): Promise<Authorization> {
  const decision = readDecisionExact(options, file, skillRead);
  const requestTarget =
    file.kind === 'directory' && file.relative !== '/'
      ? file.relative === '.'
        ? '**'
        : `${file.relative.replace(/\/+$/, '')}/**`
      : file.relative;
  const result = await gateway.permission(
    decision,
    {
      tool,
      capability: 'fs.read',
      target: requestTarget,
      reason: decision.reason,
      ...(decision.reason === 'outside-working-directories' ? {review: {outsideWorkspace: true}} : {}),
    },
    file.absolute,
    file.relative,
    audit,
    readDenialMessage(decision.reason),
    'The user denied reading this file.',
    signal,
    allowPrompt,
  );
  return {...result, readDecision: decision};
}

export function revalidateRead(
  options: ToolDispatcherOptions,
  file: ResolvedPath,
  viaSession: boolean,
  audit: Audit,
  allowPrompt = true,
  resolve?: () => ResolvedPath,
  authorizedDecision?: PermissionDecision,
): ToolOutput | null {
  const again = resolve ? resolve() : resolveWorkspacePath(options, file.relative);
  const current = readDecisionExact(options, again, !!resolve);
  if (
    again.absolute !== file.absolute ||
    again.kind !== file.kind ||
    current.effect === 'deny' ||
    (authorizedDecision?.effect === 'allow' && current.effect === 'ask') ||
    (viaSession && !options.grants.has('fs.read', file.absolute))
  ) {
    audit({target: file.relative, phase: 'decided', decision: 'deny', reason: 'revalidation'});
    return {
      status: 'denied',
      code: !allowPrompt && current.effect === 'ask' ? 'APPROVAL_REQUIRED' : 'DENIED',
      content: 'Read access changed before execution.',
      target: file.relative,
    };
  }
  return null;
}

export async function authorizeLspRule(
  options: ToolDispatcherOptions,
  gateway: PermissionGateway,
  tool: string,
  file: ResolvedPath,
  audit: Audit,
  signal?: AbortSignal,
): Promise<LspRuleAuthorization> {
  const initial = options.toolPolicy?.(tool);
  const generation = options.grants.generationFor('fs.read');
  // The named approval is scoped separately from ordinary Read and the later rename patch.
  const grant = `Tool(${tool}) ${file.absolute}`;
  let viaSession = false;
  const revalidate = (): ToolOutput | null => {
    const current = options.toolPolicy?.(tool);
    if (
      current !== 'deny' &&
      (current !== 'ask' || initial === 'ask') &&
      generation === options.grants.generationFor('fs.read') &&
      (!viaSession || options.grants.has('fs.read', grant))
    )
      return null;
    audit({target: file.relative, phase: 'decided', decision: 'deny', reason: 'revalidation'});
    return {status: 'denied', code: 'DENIED', content: 'Language server permission changed.', target: file.relative};
  };
  if (initial !== 'ask' && initial !== 'deny') return {gate: null, revalidate};
  if (initial === 'ask' && readTargetDecision(options, file).effect === 'deny') {
    const {gate} = await authorizeRead(options, gateway, tool, file, audit, signal);
    return {gate, revalidate};
  }
  const reason = 'lsp-tool-rule';
  const result = await gateway.permission(
    {effect: initial, reason},
    {tool, capability: 'fs.read', target: file.relative, reason, scopeKey: grant},
    grant,
    file.relative,
    audit,
    'Language server access denied by policy.',
    'The user denied language server access.',
    signal,
  );
  viaSession = result.viaSession;
  return {gate: result.gate, revalidate};
}

function searchTargetDecision(options: ToolDispatcherOptions, file: ResolvedPath): PermissionDecision {
  const decision = readTargetDecision(options, file);
  if (decision.effect === 'ask' && decision.reason === 'outside-working-directories' && file.kind === 'directory') {
    const dirTarget = file.relative === '/' ? '/' : `${file.relative.replace(/\/+$/, '')}/`;
    const dirAbsolute = file.absolute === '/' ? '/' : `${file.absolute.replace(/\/+$/, '')}/`;
    const dirRule = options.readPolicy?.(dirTarget, dirAbsolute);
    if (dirRule === 'deny') return {effect: 'deny', reason: 'project-read-rule'};
    if (dirRule === 'allow') return {effect: 'allow', reason: 'project-read-rule'};
  }
  return decision;
}

async function authorizeSearch(
  options: ToolDispatcherOptions,
  gateway: PermissionGateway,
  tool: string,
  prepared: PreparedSearch,
  audit: Audit,
  signal?: AbortSignal,
): Promise<Authorization> {
  const decision = searchTargetDecision(options, prepared.file);
  if (decision.effect === 'deny') {
    audit({target: prepared.file.relative, phase: 'decided', decision: 'deny', reason: decision.reason});
    return {
      gate: {
        status: 'denied',
        code: 'DENIED',
        content: readDenialMessage(decision.reason),
        target: prepared.file.relative,
      },
      viaSession: false,
      readDecision: decision,
    };
  }
  if (outsideWorkingDirectories(options, prepared.file.absolute) && decision.effect !== 'allow') {
    const requestTarget =
      prepared.file.kind === 'directory'
        ? prepared.file.relative === '/'
          ? '/**'
          : `${prepared.file.relative.replace(/\/+$/, '')}/**`
        : prepared.file.relative;
    const result = await gateway.permission(
      decision,
      {
        tool,
        capability: 'fs.read',
        target: requestTarget,
        reason: decision.reason,
        ...(decision.reason === 'outside-working-directories' ? {review: {outsideWorkspace: true}} : {}),
      },
      prepared.file.absolute,
      prepared.file.relative,
      audit,
      readDenialMessage(decision.reason),
      'The user denied reading this file.',
      signal,
    );
    return {...result, readDecision: decision};
  }
  // Listing returns names; grep independently authorizes every content read and skips asks.
  audit({target: prepared.file.relative, phase: 'decided', decision: 'allow', reason: prepared.reason});
  return {gate: null, viaSession: false, readDecision: decision};
}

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
  // Writes in the working directory follow the permission mode (acceptEdits approves them); a
  // read-only subagent profile has no writable root.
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
    // An allow rule never waives the prompt for a secret-named file; deny and ask rules still apply.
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
  return gateway.permission(
    decision,
    {
      tool,
      capability: 'fs.write',
      target,
      reason: decision.reason,
      scopeKey: plan.scopeKey,
      ...(hasOutsideWrite ? {review: {outsideWorkspace: true}} : {}),
      diffPreview: options.redact(
        plan.diff.replace(
          /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
          ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
        ),
      ),
    },
    plan.scopeKey,
    target,
    audit,
    'Patch writes are denied by policy. No changes were made.',
    'The user denied this patch. No changes were made.',
    signal,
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
 * After an applied write, the language server's new errors (ERROR only, at most 20 per file) are
 * added to the receipt as `diagnostics` (OpenCode v1 `edit.ts`). No server: nothing is added.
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

export const readPolicyHandler: PolicyHandler<PreparedRead> = {
  authorize(runtime, state, prepared) {
    return authorizeRead(
      runtime.options,
      runtime.gateway,
      state.call.name,
      prepared.file,
      state.audit,
      state.signal,
      true,
      !!prepared.revalidate,
    );
  },
  revalidate(runtime, state, prepared, authorization) {
    const denied = revalidateRead(
      runtime.options,
      prepared.file,
      authorization.viaSession,
      state.audit,
      true,
      prepared.revalidate,
      prepared.readDecision ?? authorization.readDecision,
    );
    return denied ? state.finish(denied) : null;
  },
  beforeExecute(_runtime, state) {
    return state.lspRule?.revalidate() ?? undefined;
  },
  afterExecute(_runtime, state, _prepared, output) {
    const lspDenied = state.lspRule?.revalidate();
    if (lspDenied) return {early: state.finish(lspDenied)};
    return output;
  },
  beforeReturn(runtime, state, prepared, output, authorization, extraHookContext) {
    const lspDenied = state.lspRule?.revalidate();
    if (lspDenied) return state.finish(lspDenied);
    if (state.call.name === 'read' && output.readCursor) {
      const denied = revalidateRead(
        runtime.options,
        prepared.file,
        authorization.viaSession,
        state.audit,
        true,
        undefined,
        authorization.readDecision,
      );
      if (denied) return state.finish(denied);
      return state.finish(output, extraHookContext);
    }
  },
};

export const searchPolicyHandler: PolicyHandler<PreparedSearch> = {
  authorize(runtime, state, prepared) {
    return authorizeSearch(runtime.options, runtime.gateway, state.call.name, prepared, state.audit, state.signal);
  },
  revalidate(runtime, state, prepared, authorization) {
    const again = resolveWorkspacePath(runtime.options, prepared.file.relative);
    const current = searchTargetDecision(runtime.options, again);
    if (
      again.absolute !== prepared.file.absolute ||
      again.kind !== prepared.file.kind ||
      current.effect === 'deny' ||
      (authorization.readDecision?.effect === 'allow' && current.effect === 'ask') ||
      (authorization.viaSession && !runtime.options.grants.has('fs.read', prepared.file.absolute))
    ) {
      state.audit({target: prepared.file.relative, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return state.finish({
        status: 'denied',
        code: 'DENIED',
        content: 'Read access changed before execution.',
        target: prepared.file.relative,
      });
    }
    return null;
  },
  beforeExecute(_runtime, state) {
    return state.lspRule?.revalidate() ?? undefined;
  },
  afterExecute(_runtime, state, _prepared, output) {
    const lspDenied = state.lspRule?.revalidate();
    if (lspDenied) return {early: state.finish(lspDenied)};
    return output;
  },
  beforeReturn(_runtime, state) {
    const lspDenied = state.lspRule?.revalidate();
    if (lspDenied) return state.finish(lspDenied);
  },
};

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
    // Errors the language server already knew before a write (ADR 0043): only new ones are reported.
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
