import type {PermissionDecision} from '@cosmew/contracts';
import type {ResolvedPath} from '@cosmew/workspace';
import type {Audit, ToolDispatcherOptions, ToolOutput} from '../context/types';
import type {PreparedTool} from '../handlers/types';
import {singlePathRuleDecision} from '../runtimes/apply-patch';
import {outsideWorkingDirectories, readTargetDecision, resolveWorkspacePath} from '../working-roots';
import {readDenialMessage} from './permission';
import type {Authorization, LspRuleAuthorization, PermissionGateway, PolicyHandler} from './types';

export const isLspTool = (name: string): boolean => name === 'lsp' || name === 'lsp_rename';

type PreparedRead = Extract<PreparedTool, {kind: 'read'}>;
type PreparedSearch = Extract<PreparedTool, {kind: 'search'}>;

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
