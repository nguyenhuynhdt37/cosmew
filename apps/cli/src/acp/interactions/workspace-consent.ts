import {invalidParams} from '../transport/errors';
import {DEFAULT_PERMISSION_TIMEOUT_MS, workspacePath, type AcpRuntime, type AcpSession} from '../types';
import {textContent} from '../update-helpers';
import {permissionOption, REJECT_OPTION, selectedOption} from './tool-permission';

async function requestWorkspaceConsent(runtime: AcpRuntime, session: AcpSession, signal: AbortSignal): Promise<void> {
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
  runtime.send(id, {sessionUpdate: 'tool_call', ...toolCall});
  const answer = await selectedOption(
    runtime,
    id,
    toolCall,
    [
      permissionOption('allow_once', 'Allow for this session', 'allow_session'),
      permissionOption('allow_always', 'Allow and remember this folder', 'allow_always'),
      REJECT_OPTION,
    ],
    signal,
    {allow_once: 'allow_always'},
  );
  let allowed = false;
  if ((answer === 'allow_session' || answer === 'allow_always') && !signal.aborted) {
    try {
      if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
      if (answer === 'allow_session') client.setToolsEnabled(true);
      else client.trustWorkspace();
      allowed = true;
    } catch {
      runtime.notice(id, 'Workspace consent could not be saved', 'This session will continue in chat-only mode.');
    }
  }
  runtime.send(id, {
    sessionUpdate: 'tool_call_update',
    toolCallId: toolCall.toolCallId,
    status: allowed ? 'completed' : 'failed',
  });
}

export function startWorkspaceConsent(runtime: AcpRuntime, opened: AcpSession): Promise<void> {
  const controller = new AbortController();
  opened.consentController = controller;
  const consentSignal = AbortSignal.any([
    controller.signal,
    runtime.rpc.signal,
    AbortSignal.timeout(DEFAULT_PERMISSION_TIMEOUT_MS),
  ]);
  const task = requestWorkspaceConsent(runtime, opened, consentSignal).finally(() => {
    if (opened.consent === task) opened.consent = undefined;
    if (opened.consentController === controller) opened.consentController = undefined;
  });
  opened.consent = task;
  return task;
}
