import {permissionRuleDecision} from '@cosmew/contracts';
import {isSensitiveConfigKey} from '@cosmew/security';
import {sandboxConfig, type Audit, type ToolDispatcherOptions, type ToolOutput} from '../context/main';
import type {PreparedTool} from '../handlers/types';
import type {Authorization, AuthRuntime, PolicyHandler} from './types';

type PreparedWebSearch = Extract<PreparedTool, {kind: 'web-search'}>;
type PreparedWebFetch = Extract<PreparedTool, {kind: 'web-fetch'}>;

function isWebAccessDeniedByRule(
  options: ToolDispatcherOptions,
  tool: string,
  origin: string,
  search: boolean,
): boolean {
  if (options.toolPolicy?.(tool) === 'deny') return true;
  if (search && tool !== 'web_search' && options.toolPolicy?.('web_search') === 'deny') return true;
  const rules = options.permissionRules?.();
  if (!rules) return false;
  if (permissionRuleDecision(rules, {tool: 'Tool', target: tool}) === 'deny') return true;
  if (search) {
    if (tool !== 'web_search' && permissionRuleDecision(rules, {tool: 'Tool', target: 'web_search'}) === 'deny')
      return true;
    return permissionRuleDecision(rules, {tool: 'WebSearch', target: 'web_search'}) === 'deny';
  }
  return permissionRuleDecision(rules, {tool: 'WebFetch', target: origin}) === 'deny';
}

function webRestriction(
  options: ToolDispatcherOptions,
  tool: string,
  origin: string,
  search: boolean,
  audit: Audit,
): ToolOutput | null {
  if (sandboxConfig(options).permissionMode === 'plan') {
    audit({target: origin, phase: 'decided', decision: 'deny', reason: 'web-plan-mode'});
    return {
      status: 'denied',
      code: 'MODE_RESTRICTED',
      content: 'Web access is denied in plan mode.',
      target: origin,
    };
  }
  if (isWebAccessDeniedByRule(options, tool, origin, search)) {
    audit({target: origin, phase: 'decided', decision: 'deny', reason: 'web-policy'});
    return {
      status: 'denied',
      code: 'DENIED',
      content: 'Web access was denied by policy.',
      target: origin,
    };
  }
  return null;
}

function revalidateWeb(
  options: ToolDispatcherOptions,
  tool: string,
  origin: string,
  search: boolean,
  viaSession: boolean,
  audit: Audit,
): ToolOutput | null {
  const restricted = webRestriction(options, tool, origin, search, audit);
  if (restricted) return restricted;
  const capability = search ? 'network.search' : 'network.connect';
  if (viaSession && !options.grants.has(capability, origin)) {
    audit({target: origin, phase: 'decided', decision: 'deny', reason: 'revalidation'});
    return {
      status: 'denied',
      code: 'DENIED',
      content: 'Web access approval was revoked before execution.',
      target: origin,
    };
  }
  return null;
}

function parsePublicOrigin(rawUrl: string): string | null {
  try {
    const target = new URL(rawUrl);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return null;
    return target.origin;
  } catch {
    return null;
  }
}

const INVALID_WEB_URL_OUTPUT: ToolOutput = {
  status: 'denied',
  code: 'DENIED',
  content: 'Only public HTTP(S) URLs without credentials are supported.',
};

async function authorizeWeb(
  runtime: AuthRuntime,
  tool: string,
  url: string,
  search: boolean,
  audit: Audit,
  signal?: AbortSignal,
  query?: string,
): Promise<Authorization> {
  const {options, gateway} = runtime;
  let target: URL;
  try {
    target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error();
  } catch {
    return {gate: {...INVALID_WEB_URL_OUTPUT}, viaSession: false};
  }
  const origin = target.origin;
  const restricted = webRestriction(options, tool, origin, search, audit);
  if (restricted) return {gate: restricted, viaSession: false};
  const previewQuery = new URLSearchParams();
  let masked = false;
  for (const [key, value] of target.searchParams) {
    const visible = isSensitiveConfigKey(key) ? '[REDACTED]' : options.redact(value);
    previewQuery.append(key, visible);
    masked ||= visible !== value;
  }
  if (masked) target.search = previewQuery.toString();
  const result = await gateway.permission({
    decision: {effect: 'ask', reason: search ? 'web-search' : 'web-fetch'},
    request: {
      tool,
      capability: search ? 'network.search' : 'network.connect',
      target: origin,
      reason: search ? 'web-search' : 'web-fetch',
      scopeKey: origin,
      review: {
        target: options.redact(target.href.replaceAll('%5BREDACTED%5D', '[REDACTED]')).slice(0, 8192),
        ...(query === undefined ? {} : {arguments: options.redact(query).slice(0, 4096)}),
      },
    },
    grant: origin,
    target: origin,
    audit,
    deniedByPolicy: 'Web access was denied by policy.',
    deniedByUser: 'The user denied web access.',
    signal,
  });
  if (result.gate) return result;
  const revalidated = revalidateWeb(options, tool, origin, search, result.viaSession, audit);
  if (revalidated) return {gate: revalidated, viaSession: false, scopeHash: result.scopeHash};
  return result;
}

export const webSearchPolicyHandler: PolicyHandler<PreparedWebSearch> = {
  authorize(runtime, state, prepared) {
    return authorizeWeb(runtime, state.call.name, prepared.target, true, state.audit, state.signal, prepared.query);
  },
  revalidate(runtime, state, prepared, authorization) {
    const origin = parsePublicOrigin(prepared.target);
    if (!origin) return state.finish({...INVALID_WEB_URL_OUTPUT});
    const denied = revalidateWeb(runtime.options, state.call.name, origin, true, authorization.viaSession, state.audit);
    return denied ? state.finish(denied) : null;
  },
};

export const webFetchPolicyHandler: PolicyHandler<PreparedWebFetch> = {
  beforeAuthorize(runtime, state, prepared) {
    prepared.authorize = async (url, fetchSignal) => {
      const gate = await authorizeWeb(runtime, state.call.name, url, false, state.audit, fetchSignal);
      if (gate.gate) return false;
      fetchSignal?.throwIfAborted();
      const route = runtime.resolveRoute(state.call.name);
      return 'handler' in route && route.handler === state.resolvedHandler;
    };
  },
  authorize(runtime, state, prepared) {
    const origin = parsePublicOrigin(prepared.url);
    if (!origin) return {gate: {...INVALID_WEB_URL_OUTPUT}, viaSession: false};
    const restricted = webRestriction(runtime.options, state.call.name, origin, false, state.audit);
    return {gate: restricted, viaSession: false};
  },
  revalidate(runtime, state, prepared, authorization) {
    const origin = parsePublicOrigin(prepared.url);
    if (!origin) return state.finish({...INVALID_WEB_URL_OUTPUT});
    const denied = revalidateWeb(
      runtime.options,
      state.call.name,
      origin,
      false,
      authorization.viaSession,
      state.audit,
    );
    return denied ? state.finish(denied) : null;
  },
};
