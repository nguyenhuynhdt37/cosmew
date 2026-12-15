import {createSignal} from 'solid-js';
import type {ToolCall} from '@cosmew/contracts';
import type {CosmewClient as SdkClient} from '@cosmew/sdk';
import type {CosmewClient} from '../../contexts/client';
import type {useTranscript} from '../../features/transcript/use-transcript';
import type {useNotices} from '../../ui/feedback/notices';

export interface InlineShellOptions {
  client: CosmewClient;
  transcript: ReturnType<typeof useTranscript>;
  notices: ReturnType<typeof useNotices>;
  setSession: (id: string | undefined) => void;
  getComposerContent: () => string;
}

export function useInlineShell(options: InlineShellOptions) {
  const {client, transcript, notices} = options;
  const [shellCall, setShellCall] = createSignal<ToolCall>();

  const onShellStart = (command: string) => {
    const call = {id: `shell-${crypto.randomUUID()}`, name: 'exec_command', input: {cmd: command}};
    setShellCall(call);
    transcript.begin(`!${command}`);
    transcript.applyEvent({type: 'toolCallComplete', call});
    return call.id;
  };

  const onShellError = (code: string) => {
    if (shellCall()) transcript.finish({error: `Shell failed [${code}].`});
    setShellCall(undefined);
  };

  const onShellOutput: NonNullable<Parameters<SdkClient['runShellCommand']>[1]>['onOutput'] = chunk => {
    const call = shellCall();
    if (!call) return;
    transcript.applyEvent({
      type: 'toolOutputDelta',
      callId: call.id,
      name: 'exec_command',
      stream: chunk.stream,
      text: chunk.text,
    });
  };

  const onShellResult = (result: Awaited<ReturnType<SdkClient['runShellCommand']>>) => {
    const {learnedLesson, ...toolResult} = result;
    const composerContent = options.getComposerContent();
    const call = shellCall() ?? {
      id: result.callId,
      name: 'exec_command',
      input: {cmd: composerContent.slice(1).trim()},
    };
    if (!shellCall()) {
      transcript.begin(composerContent);
      transcript.applyEvent({type: 'toolCallComplete', call});
    }
    transcript.applyEvent({type: 'toolResult', result: {...toolResult, callId: call.id}});
    if (learnedLesson) notices.addNotice(learnedLesson.message);
    transcript.finish();
    if (result.sessionId)
      notices.addNotice(
        `Shell session ${result.sessionId} is still running. Ask the agent to collect its final result with write_stdin.`,
      );
    setShellCall(undefined);
    options.setSession(client.status().activeSessionId ?? undefined);
  };

  return {
    shellCall,
    onShellStart,
    onShellError,
    onShellOutput,
    onShellResult,
  };
}
