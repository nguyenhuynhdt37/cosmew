import {createHash} from 'node:crypto';
import {
  CosmewError,
  permissionRuleDecision,
  validMcpServerName,
  type Account,
  type ModelInfo,
  type ModelPort,
  type Selection,
  type UserAnswers,
} from '@cosmew/contracts';
import {
  McpHandlerError,
  buildElicitationQuestionPages,
  parseElicitationAnswers,
  validateElicitationUrl,
  type McpElicitationRequest,
  type McpElicitationResult,
} from '@cosmew/mcp';
import type {ModelRouter} from '@cosmew/models';
import type {SqliteConversations} from '@cosmew/persistence';
import {terminalText, type Redactor} from '@cosmew/security';
import {resolveActiveMcpClient, runWithMcpClient, type McpClientLike} from './roots';
import {MAX_MCP_SAMPLING_OUTPUT_BYTES, MCP_SAMPLING_SESSION_TOKEN_BUDGET, createMcpSamplingHandler} from './sampling';

export {MAX_MCP_SAMPLING_OUTPUT_BYTES, MCP_SAMPLING_SESSION_TOKEN_BUDGET};

function isElicitationDenied(client: McpClientLike, serverName: string): boolean {
  if (['plan', 'review'].includes(client.mode()) || client.permissionMode() === 'plan') return true;
  const rules = client.permissionRules();
  const serverTarget = `mcp__${serverName}`;
  const elicitationTarget = `mcp__${serverName}__elicitation`;
  return (
    permissionRuleDecision(rules, {tool: 'Mcp', target: elicitationTarget}) === 'deny' ||
    permissionRuleDecision(rules, {tool: 'Mcp', target: serverTarget}) === 'deny'
  );
}

async function handleFormElicitation(
  client: McpClientLike | undefined,
  req: Extract<McpElicitationRequest, {mode: 'form'}>,
  signal: AbortSignal,
): Promise<McpElicitationResult> {
  if (!client || !client.userInputReady()) return {action: 'cancel'};
  const pages = buildElicitationQuestionPages(req.message, req.requestedSchema, req.serverName);
  const collected: UserAnswers = {};
  try {
    for (const page of pages) {
      signal.throwIfAborted();
      const outcome = await client.askUser(page, signal);
      if (outcome.kind === 'dismissed') return {action: 'decline'};
      if (outcome.kind === 'unavailable') return {action: 'cancel'};
      Object.assign(collected, outcome.answers);
    }
  } catch (error) {
    if (signal.aborted || (error instanceof CosmewError && error.code === 'CANCELLED')) {
      return {action: 'cancel'};
    }
    return {action: 'decline'};
  }
  const parsed = parseElicitationAnswers(req.requestedSchema, collected);
  if (!parsed.ok) return {action: 'decline'};
  return {action: 'accept', content: parsed.content};
}

async function handleUrlElicitation(
  client: McpClientLike | undefined,
  req: Extract<McpElicitationRequest, {mode: 'url'}>,
  signal: AbortSignal,
  redactor: Redactor,
  openMcpUrl: (url: string) => Promise<void>,
): Promise<McpElicitationResult> {
  try {
    validateElicitationUrl(req.url);
  } catch {
    throw new McpHandlerError('invalid_params', 'Invalid MCP elicitation URL.');
  }
  if (!client) return {action: 'cancel'};
  const elicitationTarget = `mcp__${req.serverName}__elicitation`;
  const allowRuleTarget = validMcpServerName(req.serverName);
  const urlHash = createHash('sha256').update(req.url).digest('hex');
  let unavailable = false;
  const resolution = await client.requestPermission(
    {
      capability: 'mcp.call',
      kind: 'other',
      action: `Open MCP URL for ${req.serverName}`.slice(0, 200),
      target: elicitationTarget.slice(0, 1024),
      reason:
        `MCP server "${req.serverName}" requested opening external URL (${req.url}): ${terminalText(redactor.text(req.message))}`.slice(
          0,
          400,
        ),
      riskLevel: 'high',
      ruleTool: 'Mcp',
      ruleTarget: allowRuleTarget ? elicitationTarget : null,
      requiresApproval: true,
      ignoreAllowRules: true,
      scopeKey: `mcp-elicitation-url:${req.serverName}:${req.elicitationId}:${urlHash}`,
      decisions: ['once', 'session'],
      review: {
        target: req.url.slice(0, 8192),
        arguments: terminalText(redactor.text(req.message)).slice(0, 4096),
      },
    },
    signal,
    () => {
      unavailable = true;
    },
  );
  if (unavailable || signal.aborted) return {action: 'cancel'};
  if (resolution === 'deny') return {action: 'decline'};
  await openMcpUrl(req.url);
  return {action: 'accept'};
}

export function createMcpInteractionHandlers(deps: {
  mcpClients: ReadonlySet<McpClientLike>;
  router: ModelRouter;
  redactor: Redactor;
  conversations: SqliteConversations;
  resolveSubagentModel: (
    modelRef: string,
    defaultAccountId: string,
  ) => {selection: Selection; model: ModelInfo} | undefined;
  requireSessionSelection: (selection: Selection) => {account: Account; info: ModelInfo};
  modelPort: (account: Account, selection: Selection, info: ModelInfo) => ModelPort;
  openMcpUrl: (url: string) => Promise<void>;
  samplingSessionTokenBudget?: number;
}) {
  const activeMcpClient = (): McpClientLike | undefined => resolveActiveMcpClient(deps.mcpClients);
  const {handleMcpSampling, clearServerSamplingQuota} = createMcpSamplingHandler({
    activeMcpClient,
    router: deps.router,
    redactor: deps.redactor,
    conversations: deps.conversations,
    resolveSubagentModel: deps.resolveSubagentModel,
    requireSessionSelection: deps.requireSessionSelection,
    modelPort: deps.modelPort,
    samplingSessionTokenBudget: deps.samplingSessionTokenBudget,
  });

  const handleMcpElicitation = async (
    req: McpElicitationRequest,
    signal: AbortSignal,
  ): Promise<McpElicitationResult> => {
    const client = activeMcpClient();
    if (client && isElicitationDenied(client, req.serverName)) return {action: 'decline'};
    if (req.mode === 'form') return handleFormElicitation(client, req, signal);
    return handleUrlElicitation(client, req, signal, deps.redactor, deps.openMcpUrl);
  };

  return {
    handleMcpSampling,
    handleMcpElicitation,
    runWithClient: runWithMcpClient,
    clearServerSamplingQuota,
  };
}
