import {commandPolicyHandler} from './command-auth';
import {
  authorizeLspRule,
  authorizeRead,
  FORMAT_TOOLS,
  isLspTool,
  patchPolicyHandler,
  readPolicyHandler,
  revalidateRead,
  searchPolicyHandler,
} from './fs-auth';
import {
  agentPolicyHandler,
  mcpPolicyHandler,
  outputPolicyHandler,
  settingsReadPolicyHandler,
  statePolicyHandler,
  stateWritePolicyHandler,
  verificationHttpPolicyHandler,
  verificationPlanPolicyHandler,
  verificationQaPolicyHandler,
  webFetchPolicyHandler,
  webSearchPolicyHandler,
} from './network-mcp-auth';
import {PermissionService} from './permission';
import type {
  ActiveHookTurnContext,
  ActivePreparedTool,
  Authorization,
  AuthRuntime,
  InvokePolicyState,
  LspRuleAuthorization,
  PolicyHandler,
} from './types';

export {
  authorizeLspRule,
  authorizeRead,
  FORMAT_TOOLS,
  isLspTool,
  PermissionService,
  revalidateRead,
  type ActiveHookTurnContext,
  type ActivePreparedTool,
  type Authorization,
  type AuthRuntime,
  type InvokePolicyState,
  type LspRuleAuthorization,
  type PolicyHandler,
};

/** Exhaustive kind-indexed dispatch table replacing branching policy checks in ToolOrchestrator. */
export const POLICY_HANDLERS = {
  'verification-http': verificationHttpPolicyHandler,
  output: outputPolicyHandler,
  patch: patchPolicyHandler,
  command: commandPolicyHandler,
  read: readPolicyHandler,
  'web-search': webSearchPolicyHandler,
  'web-fetch': webFetchPolicyHandler,
  'state-write': stateWritePolicyHandler,
  'settings-read': settingsReadPolicyHandler,
  'verification-plan': verificationPlanPolicyHandler,
  'verification-qa': verificationQaPolicyHandler,
  state: statePolicyHandler,
  question: statePolicyHandler,
  agent: agentPolicyHandler,
  mcp: mcpPolicyHandler,
  search: searchPolicyHandler,
} satisfies {[K in ActivePreparedTool['kind']]: PolicyHandler<Extract<ActivePreparedTool, {kind: K}>>};

export function policyHandlerFor<P extends ActivePreparedTool>(prepared: P): PolicyHandler<P> {
  return POLICY_HANDLERS[prepared.kind] as unknown as PolicyHandler<P>;
}
