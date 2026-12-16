import {commandPolicyHandler} from './command-auth';
import {FORMAT_TOOLS, patchPolicyHandler} from './fs-patch-auth';
import {
  authorizeLspRule,
  authorizeRead,
  isLspTool,
  readPolicyHandler,
  revalidateRead,
  searchPolicyHandler,
} from './fs-read-auth';
import {imageWritePolicyHandler} from './image-auth';
import {mcpPolicyHandler} from './mcp-auth';
import {outputPolicyHandler} from './output-auth';
import {PermissionService} from './permission';
import {
  agentPolicyHandler,
  settingsReadPolicyHandler,
  statePolicyHandler,
  stateWritePolicyHandler,
} from './state-agent-auth';
import type {
  ActiveHookTurnContext,
  ActivePreparedTool,
  Authorization,
  AuthRuntime,
  InvokePolicyState,
  LspRuleAuthorization,
  PolicyHandler,
} from './types';
import {webFetchPolicyHandler, webSearchPolicyHandler} from './web-auth';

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
  output: outputPolicyHandler,
  patch: patchPolicyHandler,
  command: commandPolicyHandler,
  read: readPolicyHandler,
  'web-search': webSearchPolicyHandler,
  'web-fetch': webFetchPolicyHandler,
  'image-write': imageWritePolicyHandler,
  'state-write': stateWritePolicyHandler,
  'settings-read': settingsReadPolicyHandler,
  state: statePolicyHandler,
  question: statePolicyHandler,
  agent: agentPolicyHandler,
  mcp: mcpPolicyHandler,
  search: searchPolicyHandler,
} satisfies {[K in ActivePreparedTool['kind']]: PolicyHandler<Extract<ActivePreparedTool, {kind: K}>>};

export function policyHandlerFor<P extends ActivePreparedTool>(prepared: P): PolicyHandler<P> {
  return POLICY_HANDLERS[prepared.kind] as unknown as PolicyHandler<P>;
}
