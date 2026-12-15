import {FutrynError} from '@cosmew/contracts';
import {runWithMcpClient} from '../mcp/interactions/roots';
import {completedReason, stopReason} from './formatters';
import {startWorkspaceConsent} from './interactions/workspace-consent';
import {promptContent} from './prompt';
import {resolveSlashCommandMessage} from './slash-commands';
import {invalidParams, RpcError} from './transport/errors';
import {raceWithAbort, type AcpRuntime, type AcpSession} from './types';
import {chunks, planUpdate} from './update-helpers';
import {TurnUpdates} from './updates';

async function sendAgentMessage(
  runtime: AcpRuntime,
  sessionId: string,
  message: string,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return false;
  for (const update of chunks('agent_message_chunk', runtime.app.redactor.text(message))) {
    if (signal.aborted) return false;
    runtime.send(sessionId, update);
    await runtime.rpc.drain(signal);
  }
  return !signal.aborted;
}

async function handleTrustSlashCommand(
  runtime: AcpRuntime,
  session: AcpSession,
  trimmed: string,
  signal: AbortSignal,
): Promise<{stopReason: 'end_turn' | 'cancelled'}> {
  const {client, id} = session;
  const trustArgs = trimmed.slice('/trust'.length).trim();
  let message: string;
  if (trustArgs) {
    message = 'Usage: /trust — Request workspace tool access for this session (takes no arguments).';
  } else if (client.toolsEnabled()) {
    message = client.workspaceTrusted()
      ? 'Workspace tools are already enabled and this folder is trusted.'
      : 'Workspace tools are already enabled for this session.';
  } else {
    const consentTask = startWorkspaceConsent(runtime, session);
    const onTurnAbort = () => session.consentController?.abort();
    signal.addEventListener('abort', onTurnAbort, {once: true});
    try {
      await raceWithAbort(consentTask, signal);
    } finally {
      signal.removeEventListener('abort', onTurnAbort);
    }
    if (signal.aborted) return {stopReason: 'cancelled'};
    message = client.toolsEnabled()
      ? client.workspaceTrusted()
        ? 'Workspace tools enabled and folder trust saved.'
        : 'Workspace tools enabled for this session.'
      : 'Workspace access remains disabled (chat-only mode).';
  }
  return (await sendAgentMessage(runtime, id, message, signal)) ? {stopReason: 'end_turn'} : {stopReason: 'cancelled'};
}

async function tryHandleSlashCommand(
  runtime: AcpRuntime,
  session: AcpSession,
  text: string,
  signal: AbortSignal,
): Promise<{stopReason: 'end_turn' | 'cancelled'} | undefined> {
  const trimmed = text.trim();
  if (/^\/trust(?:\s|$)/i.test(trimmed)) {
    return handleTrustSlashCommand(runtime, session, trimmed, signal);
  }
  const slashMessage = await resolveSlashCommandMessage(
    session,
    trimmed,
    value => runtime.app.redactor.text(value),
    signal,
  );
  if (slashMessage === undefined) return undefined;
  return (await sendAgentMessage(runtime, session.id, slashMessage, signal))
    ? {stopReason: 'end_turn'}
    : {stopReason: 'cancelled'};
}

export async function handlePrompt(
  runtime: AcpRuntime,
  session: AcpSession,
  value: unknown,
  requestSignal: AbortSignal,
) {
  const {app, rpc, maxSessions, send} = runtime;
  if (session.turn) throw invalidParams('Session already has an active prompt');
  runtime.touchSession(session);
  const {text, images, plainText} = promptContent(value);
  const {client, id} = session;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, rpc.signal, requestSignal]);
  const updates = new TurnUpdates(
    client.workspace(),
    update => send(id, update),
    () => app.redactor.stream(),
  );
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
    if (session.consent) await raceWithAbort(session.consent, signal);
    if (signal.aborted) return {stopReason: 'cancelled'};
    if (plainText) {
      const slashOutcome = await tryHandleSlashCommand(runtime, session, text, signal);
      if (slashOutcome) return slashOutcome;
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
    for (const attachmentId of attached) client.removeImageAttachment(attachmentId);
    await Promise.allSettled(approvals);
    updates.finish();
    session.turn = undefined;
    runtime.evictIdleSessions(maxSessions);
  }
}
