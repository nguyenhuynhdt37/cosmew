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
import {resolveActiveMcpClient, runWithMcpClient, type McpClientLike} from './interactions-roots';
import {
  MAX_MCP_SAMPLING_OUTPUT_BYTES,
  MCP_SAMPLING_SESSION_TOKEN_BUDGET,
  createMcpSamplingHandler,
} from './interactions-sampling';

export {MAX_MCP_SAMPLING_OUTPUT_BYTES, MCP_SAMPLING_SESSION_TOKEN_BUDGET};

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
    const serverTarget = `mcp__${req.serverName}`;
    const elicitationTarget = `mcp__${req.serverName}__elicitation`;
    if (client) {
      if (['plan', 'review'].includes(client.mode()) || client.permissionMode() === 'plan') {
        return {action: 'decline'};
      }
      const rules = client.permissionRules();
      if (
        permissionRuleDecision(rules, {tool: 'Mcp', target: elicitationTarget}) === 'deny' ||
        permissionRuleDecision(rules, {tool: 'Mcp', target: serverTarget}) === 'deny'
      ) {
        return {action: 'decline'};
      }
    }
    if (req.mode === 'form') {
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

    try {
      validateElicitationUrl(req.url);
    } catch {
      throw new McpHandlerError('invalid_params', 'Invalid MCP elicitation URL.');
    }
    if (!client) return {action: 'cancel'};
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
          `MCP server "${req.serverName}" requested opening external URL (${req.url}): ${terminalText(deps.redactor.text(req.message))}`.slice(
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
          arguments: terminalText(deps.redactor.text(req.message)).slice(0, 4096),
        },
      },
      signal,
      () => {
        unavailable = true;
      },
    );
    if (unavailable || signal.aborted) return {action: 'cancel'};
    if (resolution === 'deny') return {action: 'decline'};
    await deps.openMcpUrl(req.url);
    return {action: 'accept'};
  };

  return {
    handleMcpSampling,
    handleMcpElicitation,
    runWithClient: runWithMcpClient,
    clearServerSamplingQuota,
  };
}
