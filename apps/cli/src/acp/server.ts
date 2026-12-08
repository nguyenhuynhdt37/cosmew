import {realpathSync, statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import type {Readable, Writable} from 'node:stream';
import {FutrynError, type PermissionPromptRequest, type PermissionResolutionScope} from '@cosmew/contracts';
import {parseSlashCommand, SLASH_COMMANDS, type FutrynClient} from '@cosmew/sdk';
import {version} from '../../package.json';
import {verifyHeadlessSelection, waitForHeadlessMetadata} from '../bootstrap/headless';
import {runWithMcpClient} from '../bootstrap/mcp-interactions';
import type {Application} from '../bootstrap/startup';
import {promptContent} from './prompt';
import {AcpConnection, invalidParams, object, RpcError} from './rpc';
import {chunks, planUpdate, textBlock, textContent, TurnUpdates} from './updates';

const MODES = [
  {id: 'default', name: 'Default', description: 'Ask before file edits and commands when required by policy'},
  {id: 'acceptEdits', name: 'Accept edits', description: 'Allow ordinary edits in trusted working directories'},
  {id: 'plan', name: 'Plan', description: 'Read-only mode for investigation and planning'},
] as const;
const METHODS = new Set([
  'authenticate',
  'session/new',
  'session/load',
  'session/prompt',
  'session/set_mode',
  'session/cancel',
]);
const ACP_COMMAND_DESCRIPTIONS: Readonly<Record<string, string>> = {
  '/help': 'Show commands available in this editor session',
  '/status': 'Show workspace, model, permission mode, sandbox, and session status',
  '/model': 'Show the active model and provider for this session (read-only)',
  '/diff': 'Show current workspace diff (read-only)',
};
const ACP_COMMAND_ORDER = ['/help', '/status', '/model', '/diff', '/compact'] as const;
const ACP_COMMAND_SET = new Set<string>(ACP_COMMAND_ORDER);
const AVAILABLE_COMMANDS = ACP_COMMAND_ORDER.flatMap(name => {
  const command = SLASH_COMMANDS.find(entry => entry.command === name);
  if (!command) return [];
  return [
    {
      name: command.command.slice(1),
      description: ACP_COMMAND_DESCRIPTIONS[command.command] ?? command.description,
      ...(command.command === '/compact' ? {input: {hint: 'What to preserve'}} : {}),
    },
  ];
});
const MAX_ACP_DIFF_CHARS = 32 * 1024;

type Turn = {
  controller: AbortController;
  updates: TurnUpdates;
  approvals: Set<Promise<void>>;
};

type Session = {
  id: string;
  client: FutrynClient;
  consent?: Promise<void>;
  consentController?: AbortController;
  permissions: AbortController;
  stopObserving?: () => void;
  turn?: Turn;
};

const MAX_ACP_SESSIONS = 64;
const option = (kind: 'allow_once' | 'allow_always' | 'reject_once', name: string, optionId: string = kind) => ({
  optionId,
  kind,
  name,
});
const REJECT = option('reject_once', 'Deny');
const unknownSession = () => new RpcError(-32002, 'Unknown ACP session');

function workspacePath(cwd: unknown): string {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.length > 4096) throw invalidParams('cwd must be absolute');
  try {
    const path = realpathSync.native(cwd);
    if (path.length <= 4096 && statSync(path).isDirectory()) return path;
  } catch {
    // Report a fixed diagnostic without echoing the supplied path.
  }
  throw invalidParams('cwd must be an existing directory');
}

function launchMode(client: FutrynClient) {
  if (client.permissionMode() === 'bypassPermissions') client.setPermissionMode('default');
}

function stopReason(error: unknown) {
  if (!(error instanceof FutrynError)) return;
  switch (error.code) {
    case 'OUTPUT_LIMIT':
    case 'CONTEXT_LIMIT':
      return 'max_tokens';
    case 'BUDGET':
    case 'STALLED':
      return 'max_turn_requests';
    case 'CANCELLED':
      return 'cancelled';
  }
}

function completedReason(finishReason: string, budgetStop: string | undefined) {
  if (
    ['length', 'max_tokens', 'max_output_tokens'].includes(finishReason) ||
    budgetStop === 'budget_tokens' ||
    budgetStop === 'context_window'
  )
    return 'max_tokens';
  if (
    budgetStop &&
    ['budget_steps', 'budget_tool_calls', 'budget_time', 'budget_cost', 'safety_limit'].includes(budgetStop)
  )
    return 'max_turn_requests';
  if (['content_filter', 'refusal', 'safety', 'blocked'].includes(finishReason)) return 'refusal';
  return 'end_turn';
}

function formatAcpStatus(session: Session): string {
  const status = session.client.status();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const provider = status.activeProvider?.name ?? status.activeProvider?.id ?? 'none';
  const sandboxState = status.sandbox.enabled
    ? status.sandbox.autoAllowBashIfSandboxed
      ? 'enabled (auto-allow sandboxed Bash)'
      : 'enabled'
    : 'disabled';
  return [
    `Session: ${session.id}${status.sessionTitle ? ` (${status.sessionTitle})` : ''}`,
    `Workspace: ${status.workspace}`,
    `Model: ${modelId} (${provider})`,
    `Permission mode: ${status.permissionMode}`,
    `Tools: ${session.client.toolsEnabled() ? 'enabled' : 'chat-only'}`,
    `Sandbox: ${sandboxState}`,
  ].join('\n');
}

function formatAcpModel(client: FutrynClient, args: string): string {
  const status = client.status();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const providerId = status.activeProvider?.id ?? 'none';
  const providerName = status.activeProvider?.name ?? providerId;
  const lines = [
    `Model: ${modelId}`,
    `Provider: ${providerName}${providerName !== providerId ? ` (${providerId})` : ''}`,
  ];
  if (status.activeAccount?.alias) lines.push(`Account: ${status.activeAccount.alias}`);
  if (status.activeModel?.contextLimit) {
    lines.push(`Context limit: ${status.activeModel.contextLimit.toLocaleString('en-US')} tokens`);
  }
  if (status.activeModel?.outputLimit) {
    lines.push(`Output limit: ${status.activeModel.outputLimit.toLocaleString('en-US')} tokens`);
  }
  if (status.reasoningEffort) lines.push(`Reasoning effort: ${status.reasoningEffort}`);
  if (status.fastModeSupported) lines.push(`Fast mode: ${status.fastMode ? 'on' : 'off'}`);
  if (args.trim()) {
    lines.push('Note: /model is read-only in ACP. Switch models in the Cosmew TUI or CLI.');
  }
  return lines.join('\n');
}

async function formatAcpDiff(client: FutrynClient, redact: (text: string) => string): Promise<string> {
  if (!client.toolsEnabled()) {
    return 'Workspace diff is unavailable in chat-only mode (workspace access not granted).';
  }
  let report = await client.refreshWorkspaceDiff({base: 'uncommitted'});
  if (report.state === 'not-repository' || report.state === 'git-unavailable') {
    const sessionReport = await client.refreshWorkspaceDiff({base: 'session'});
    if (sessionReport.state === 'ready') report = sessionReport;
  }
  if (report.state !== 'ready') {
    return redact(report.message ?? 'Workspace diff is unavailable.');
  }
  if (!report.files.length) return 'No workspace changes.';

  const header = `Workspace diff (${report.base ?? 'uncommitted'}${report.branch ? ` · ${report.branch}` : ''}): ${report.files.length} file(s), +${report.totalAdditions} / -${report.totalDeletions}`;
  const out: string[] = [header];
  let chars = header.length;
  let truncated = Boolean(report.truncated);

  const append = (line: string): boolean => {
    if (chars + line.length + 1 > MAX_ACP_DIFF_CHARS) {
      truncated = true;
      return false;
    }
    out.push(line);
    chars += line.length + 1;
    return true;
  };

  for (const file of report.files) {
    if (!append('')) break;
    if (!append(`--- a/${file.oldPath ?? file.path}`)) break;
    if (!append(`+++ b/${file.path}`)) break;
    if (file.binary) {
      if (!append('Binary file changed')) break;
      continue;
    }
    for (const line of file.lines) {
      const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : '';
      if (!append(`${prefix}${line.content}`)) break;
    }
    if (truncated) break;
  }

  if (truncated) out.push('[Diff truncated]');
  return redact(out.join('\n'));
}

export function serveAcp(
  app: Application,
  input: Readable,
  output: Writable,
  signal?: AbortSignal,
  options?: {maxSessions?: number},
): Promise<void> {
  const maxSessions = Math.max(1, options?.maxSessions ?? MAX_ACP_SESSIONS);
  const rpc = new AcpConnection(input, output, value => app.redactor.text(value));
  const sessions = new Map<string, Session>();
  const loading = new Set<string>();
  const permissionTasks = new Set<Promise<void>>();
  let initialized = false;
  let clientNotices = false;

  const touchSession = (session: Session) => {
    if (!sessions.has(session.id)) return;
    sessions.delete(session.id);
    sessions.set(session.id, session);
  };

  const disposeSession = (session: Session) => {
    session.stopObserving?.();
    session.stopObserving = undefined;
    session.consentController?.abort();
    session.permissions.abort();
    session.client.setToolsEnabled(false);
    session.client.revokeToolGrants();
    session.client.clearSessionView();
    sessions.delete(session.id);
  };

  const evictIdleSessions = (limit: number, excludeId?: string) => {
    if (sessions.size <= limit) return;
    for (const [candidateId, candidate] of [...sessions.entries()]) {
      if (sessions.size <= limit) break;
      if (candidateId === excludeId) continue;
      if (candidate.turn || candidate.consent || loading.has(candidateId)) continue;
      disposeSession(candidate);
    }
  };

  const send = (sessionId: string, update: object) => rpc.notify('session/update', {sessionId, update});
  const notice = (sessionId: string, title: string, description: string) => {
    if (clientNotices) send(sessionId, {sessionUpdate: 'notice', title, description, severity: 'warning'});
    else send(sessionId, {sessionUpdate: 'agent_message_chunk', content: textBlock(title + '\n\n' + description)});
  };
  const modeState = (client: FutrynClient) => ({currentModeId: client.permissionMode(), availableModes: MODES});

  async function selectedOption(
    sessionId: string,
    toolCall: {toolCallId: string} & Record<string, unknown>,
    options: ReturnType<typeof option>[],
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const result = await rpc.request('session/request_permission', {sessionId, toolCall, options}, signal);
    const outcome = object(object(result)?.outcome);
    if (signal.aborted || outcome?.outcome !== 'selected') return;
    return options.find(option => option.optionId === outcome.optionId)?.optionId;
  }

  async function workspaceConsent(session: Session, signal: AbortSignal): Promise<void> {
    const {id, client} = session;
    const cwd = client.workspace();
    const toolCall = {
      toolCallId: crypto.randomUUID(),
      title: `Allow Cosmew to work in ${cwd}?`,
      kind: 'other',
      status: 'pending',
      content: [
        textContent(
          'Allow for this session enables workspace tools without saving folder trust. Remembering saves folder consent. Denying keeps this session chat-only.',
        ),
      ],
    };
    send(id, {sessionUpdate: 'tool_call', ...toolCall});
    const answer = await selectedOption(
      id,
      toolCall,
      [
        option('allow_once', 'Allow for this session', 'allow_session'),
        option('allow_always', 'Allow and remember this folder', 'allow_once'),
        REJECT,
      ],
      signal,
    );
    let allowed = false;
    if (answer === 'allow_session' && !signal.aborted) {
      try {
        if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
        client.setToolsEnabled(true);
        allowed = true;
      } catch {
        notice(id, 'Workspace consent could not be saved', 'This session will continue in chat-only mode.');
      }
    } else if ((answer === 'allow_once' || answer === 'allow_always') && !signal.aborted) {
      try {
        if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
        client.trustWorkspace();
        allowed = true;
      } catch {
        notice(id, 'Workspace consent could not be saved', 'This session will continue in chat-only mode.');
      }
    }
    send(id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: toolCall.toolCallId,
      status: allowed ? 'completed' : 'failed',
    });
  }

  async function toolPermission(session: Session, request: PermissionPromptRequest, turnSignal?: AbortSignal) {
    const {client, id} = session;
    const expires = AbortSignal.timeout(Math.max(1, Date.parse(request.expiresAt) - Date.now()));
    const signal = AbortSignal.any([
      rpc.signal,
      session.permissions.signal,
      expires,
      ...(turnSignal ? [turnSignal] : []),
    ]);
    if (signal.aborted || request.capability === 'settings.trust') {
      client.dismissPermissionDialog(request.approvalId);
      return;
    }
    const options = [
      ...(request.decisions.includes('once') ? [option('allow_once', 'Allow once')] : []),
      ...(request.decisions.includes('session') ? [option('allow_always', 'Allow for this Cosmew session')] : []),
      REJECT,
    ];
    const review = request.review;
    const details = [
      request.reason.split(' "Always" saves ', 1)[0],
      review?.target && `Target: ${review.target}`,
      request.commandSandbox && `Command sandbox: ${request.commandSandbox}`,
      review?.outsideWorkspace && 'Target is outside the working directories.',
      review?.cwd && `Working directory: ${review.cwd}`,
      review?.arguments && `Arguments: ${review.arguments}`,
      review?.justification && `Justification: ${review.justification}`,
      request.subagent && `Subagent: ${request.subagent.agentType} (${request.subagent.description})`,
      request.diffPreview,
    ]
      .filter(Boolean)
      .join('\n\n');
    const kind = {
      'fs.read': 'read',
      'fs.write': 'edit',
      'agent.state.write': 'edit',
      'process.execute': 'execute',
      'network.connect': 'fetch',
      'network.search': 'fetch',
      'settings.read': 'read',
    } as const;
    const toolCall = {
      toolCallId: crypto.randomUUID(),
      title: `${request.commandSandbox === 'escape' ? 'NO SANDBOX · ' : ''}${request.action} → ${request.target}`,
      status: 'pending',
      kind: Object.hasOwn(kind, request.capability) ? kind[request.capability as keyof typeof kind] : 'other',
      content: [textContent(details)],
    };
    send(id, {sessionUpdate: 'tool_call', ...toolCall});
    let allowed = false;
    try {
      const answer = await selectedOption(id, toolCall, options, signal);
      const decision: PermissionResolutionScope =
        answer === 'allow_once' ? 'once' : answer === 'allow_always' ? 'session' : 'deny';
      client.resolvePermission(request.approvalId, request.scopeHash, signal.aborted ? 'deny' : decision);
      allowed = !signal.aborted && decision !== 'deny';
    } catch {
      // Expired, rejected or revoked requests cannot authorize a tool.
      try {
        client.dismissPermissionDialog(request.approvalId);
      } catch {}
    } finally {
      send(id, {
        sessionUpdate: 'tool_call_update',
        toolCallId: toolCall.toolCallId,
        status: allowed ? 'completed' : 'failed',
      });
    }
  }

  async function open(params: Record<string, unknown>, afterReply: (callback: () => void) => void, load: boolean) {
    const cwd = workspacePath(params.cwd);
    const {mcpServers, additionalDirectories} = params;
    if (!Array.isArray(mcpServers)) throw invalidParams('Expected mcpServers array');
    if (
      additionalDirectories !== undefined &&
      (!Array.isArray(additionalDirectories) ||
        additionalDirectories.some(dir => typeof dir !== 'string' || !isAbsolute(dir)))
    )
      throw invalidParams('additionalDirectories must contain absolute paths');

    const existingId = load ? params.sessionId : undefined;
    if (load && (typeof existingId !== 'string' || !existingId)) throw invalidParams('Expected sessionId');
    const resumeId = typeof existingId === 'string' ? existingId : undefined;
    if (resumeId && loading.has(resumeId)) throw invalidParams('Session is already loading');
    if (resumeId) loading.add(resumeId);
    let session: Session | undefined;
    let createdClient: FutrynClient | undefined;
    const existing = resumeId ? sessions.get(resumeId) : undefined;
    try {
      if (existing && (existing.client.workspace() !== cwd || existing.turn))
        throw existing.turn ? invalidParams('Session has an active turn') : unknownSession();
      const client: FutrynClient =
        existing?.client ??
        (createdClient = app.createFutrynClient(
          cwd,
          {},
          {
            deferWorkspaceDiscovery: true,
            migrateLegacyRules: 'overlay',
            waitForMcp: async () => {
              try {
                await app.connectMcp(rpc.signal);
              } catch {
                if (session)
                  notice(session.id, 'Cosmew MCP startup failed', 'Check the user MCP configuration with cosmew mcp.');
              }
            },
          },
        ));
      client.setSettingsTrustPrompts(false);
      client.setUserInputAvailable(false);
      client.setPromptsAvailable(true);
      launchMode(client);
      if (!existing && resumeId) {
        try {
          client.resumeSession(resumeId);
        } catch {
          throw unknownSession();
        }
      }
      const verification = await verifyHeadlessSelection(client, rpc.signal);
      if (rpc.signal.aborted) throw new RpcError(-32603, 'ACP connection closed');
      if (!verification.ok) {
        if (verification.error.code === 'AUTH')
          throw new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
        throw new RpcError(-32603, new FutrynError(verification.error.code).message);
      }
      await waitForHeadlessMetadata(client.refreshModelMetadata({effortOnly: true}), rpc.signal);
      if (rpc.signal.aborted) throw new RpcError(-32603, 'ACP connection closed');
      if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
      const id = resumeId ?? client.createSession().id;
      launchMode(client); // Session creation resets the SDK mode to its settings default.
      session = existing ?? {id, client, permissions: new AbortController()};
      sessions.delete(id);
      evictIdleSessions(maxSessions - 1, id);
      sessions.set(id, session);
      if (load) {
        for (const message of client.activeSession()?.messages ?? []) {
          if (message.role !== 'user' && message.role !== 'assistant') continue;
          const kind = message.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk';
          for (const update of chunks(kind, app.redactor.text(message.content), crypto.randomUUID())) {
            if (rpc.signal.aborted) throw new RpcError(-32603, 'ACP connection closed');
            send(id, update);
            await rpc.drain();
          }
        }
      }
      const opened = session;
      afterReply(() => {
        if (!existing) {
          opened.stopObserving = client.onInteractionEvent(event => {
            if (event.type !== 'permission.requested') return;
            const turn = opened.turn;
            turn?.updates.flush();
            const task = toolPermission(opened, event.request, turn?.controller.signal)
              .catch(() => {
                try {
                  client.dismissPermissionDialog(event.request.approvalId);
                } catch {}
              })
              .finally(() => {
                permissionTasks.delete(task);
                turn?.approvals.delete(task);
              });
            permissionTasks.add(task);
            turn?.approvals.add(task);
          });
          if (client.workspaceTrusted()) client.setToolsEnabled(true);
          else {
            const controller = new AbortController();
            opened.consentController = controller;
            const consentSignal = AbortSignal.any([controller.signal, rpc.signal, AbortSignal.timeout(120_000)]);
            opened.consent = workspaceConsent(opened, consentSignal).finally(() => {
              opened.consent = undefined;
              opened.consentController = undefined;
            });
          }
        }
        if (mcpServers.length)
          notice(
            id,
            'Editor MCP servers ignored',
            'Cosmew uses user-configured MCP servers. Add servers with /mcp or cosmew mcp import.',
          );
        if (Array.isArray(additionalDirectories) && additionalDirectories.length)
          notice(
            id,
            'Editor additional directories ignored',
            'Cosmew uses additional directories from trusted permission settings.',
          );
        if (client.permissionSettings().pendingTrust.length)
          notice(
            id,
            'Repository settings need approval',
            'Loosening settings require approval of the exact file in the Cosmew TUI.',
          );
        send(id, {sessionUpdate: 'available_commands_update', availableCommands: AVAILABLE_COMMANDS});
      });
      return {...(load ? {} : {sessionId: id}), modes: modeState(client)};
    } catch (error) {
      if (createdClient && !session) {
        createdClient.setToolsEnabled(false);
        createdClient.revokeToolGrants();
        createdClient.clearSessionView();
      }
      throw error;
    } finally {
      if (resumeId) loading.delete(resumeId);
    }
  }

  async function prompt(session: Session, value: unknown) {
    if (session.turn) throw invalidParams('Session already has an active prompt');
    touchSession(session);
    const {text, images, plainText} = promptContent(value);
    const {client, id} = session;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, rpc.signal]);
    const updates = new TurnUpdates(client.workspace(), update => send(id, update));
    const approvals = new Set<Promise<void>>();
    session.turn = {controller, updates, approvals};
    const offPlan = client.onReactiveEvent(event => {
      if (event.kind === 'plan.updated') {
        updates.flush();
        send(id, planUpdate(client.plan()));
      }
    });
    const attached: string[] = [];
    try {
      await session.consent;
      if (signal.aborted) return {stopReason: 'cancelled'};
      const command = plainText ? parseSlashCommand(text) : undefined;
      if (command?.definition?.command && ACP_COMMAND_SET.has(command.definition.command)) {
        if (command.error) throw invalidParams(command.error);
        let message: string;
        switch (command.definition.command) {
          case '/help':
            message = AVAILABLE_COMMANDS.map(entry => `/${entry.name} — ${entry.description}`).join('\n');
            break;
          case '/status':
            message = formatAcpStatus(session);
            break;
          case '/model':
            message = formatAcpModel(client, command.args);
            break;
          case '/diff':
            message = await formatAcpDiff(client, value => app.redactor.text(value));
            break;
          default:
            message = (await runWithMcpClient(client, () => client.compact(command.args, {signal}))).compacted
              ? 'Context compacted.'
              : 'No older context to compact.';
            break;
        }
        if (signal.aborted) return {stopReason: 'cancelled'};
        for (const update of chunks('agent_message_chunk', app.redactor.text(message))) {
          if (signal.aborted) return {stopReason: 'cancelled'};
          send(id, update);
          await rpc.drain();
        }
        return {stopReason: 'end_turn'};
      }
      for (const image of images) attached.push((await client.attachImage(image)).id);
      if (signal.aborted) return {stopReason: 'cancelled'};
      let finishReason = '';
      await runWithMcpClient(client, async () => {
        for await (const event of client.sendMessage(text, {signal})) {
          updates.event(event);
          if (event.type === 'completed') finishReason = event.finishReason;
        }
      });
      if (signal.aborted) return {stopReason: 'cancelled'};
      return {stopReason: completedReason(finishReason, client.getSession(id)?.turns?.at(-1)?.stopReason)};
    } catch (error) {
      const reason = signal.aborted ? 'cancelled' : stopReason(error);
      if (reason) return {stopReason: reason};
      if (error instanceof FutrynError) {
        if (error.code === 'INVALID_INPUT') throw invalidParams();
        throw new RpcError(-32603, new FutrynError(error.code).message);
      }
      throw error;
    } finally {
      controller.abort();
      offPlan();
      for (const id of attached) client.removeImageAttachment(id);
      await Promise.allSettled(approvals);
      updates.finish();
      session.turn = undefined;
      evictIdleSessions(maxSessions);
    }
  }

  return rpc
    .run((method, params, afterReply) => {
      const args = object(params ?? {});
      if (method === 'session/cancel') {
        const session = typeof args?.sessionId === 'string' ? sessions.get(args.sessionId) : undefined;
        if (session) {
          session.consentController?.abort();
          session.turn?.controller.abort();
          session.permissions.abort();
          session.permissions = new AbortController();
        }
        return {};
      }
      if (method === 'initialize') {
        if (!Number.isInteger(args?.protocolVersion) || Number(args?.protocolVersion) < 1)
          throw invalidParams('Expected positive integer protocolVersion');
        initialized = true;
        clientNotices = object(object(object(args?.clientCapabilities)?.session)?.notices) !== undefined;
        return {
          protocolVersion: 1,
          agentInfo: {name: 'cosmew', version},
          authMethods: [],
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: {image: true, audio: false, embeddedContext: true},
            mcpCapabilities: {http: false, sse: false},
          },
        };
      }
      if (!METHODS.has(method)) throw new RpcError(-32601, 'Method not found');
      if (!initialized) throw new RpcError(-32600, 'Initialize ACP first');
      if (!args) throw invalidParams();
      if (method === 'authenticate') return {};
      if (method === 'session/new' || method === 'session/load')
        return open(args, afterReply, method === 'session/load');
      if (typeof args.sessionId !== 'string') throw invalidParams('Expected sessionId');
      const session = sessions.get(args.sessionId);
      if (!session) throw unknownSession();
      if (loading.has(session.id)) throw invalidParams('Session is already loading');
      if (method === 'session/prompt') return prompt(session, args.prompt);
      const mode = MODES.find(mode => mode.id === args.modeId);
      if (!mode) throw invalidParams('Unsupported Cosmew permission mode');
      touchSession(session);
      const previousModeId = session.client.permissionMode();
      const currentModeId = session.client.setPermissionMode(mode.id);
      if (currentModeId !== previousModeId) {
        session.permissions.abort();
        session.permissions = new AbortController();
      }
      send(session.id, {sessionUpdate: 'current_mode_update', currentModeId});
      return {};
    }, signal)
    .finally(async () => {
      const remaining = [...sessions.values()];
      for (const session of remaining) {
        disposeSession(session);
      }
      await Promise.allSettled([...permissionTasks, ...remaining.map(session => session.consent)]);
    });
}
