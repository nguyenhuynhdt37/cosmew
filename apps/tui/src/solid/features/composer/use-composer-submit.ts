import {CosmewError} from '@cosmew/contracts';
import {isSlashCommandInput, type CosmewClient as SdkClient} from '@cosmew/sdk';
import {callClient} from '../../hooks/client-call';
import type {CosmewClient} from '../../contexts/client';
import {expandPastes, type PasteState} from '../paste';
import type {SubmitAcceptance} from './types';

export type {SubmitAcceptance};

export interface ComposerSubmitOptions {
  client: CosmewClient;
  busy: () => boolean;
  setShellBusy: (busy: boolean) => void;
  workspaceAccess: () => boolean;
  isAttaching: () => boolean;
  isMounted: () => boolean;
  getDraft: () => PasteState;
  onSubmit: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onCommand?: (command: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onRemember?: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onShellStart?: (command: string) => string | void;
  onShellError?: (code: string) => void;
  onShellResult?: (result: Awaited<ReturnType<SdkClient['runShellCommand']>>) => void;
  onShellOutput?: NonNullable<Parameters<SdkClient['runShellCommand']>[1]>['onOutput'];
  onSendQueuedNow?: () => void;
  dismissMenu: () => void;
  clearSelectedImage?: () => void;
  report: (message: string) => void;
  setNotice: (message: string) => void;
  rerender: () => void;
  onAccepted: (snapshot: PasteState, content: string) => void;
}

export function useComposerSubmit(options: ComposerSubmitOptions) {
  const {client} = options;
  let shellAbort: AbortController | null = null;
  let accepting = false;
  let acceptanceSequence = 0;
  let pendingInput: Promise<void> = Promise.resolve();

  const accepted = (snapshot: PasteState, content: string) => {
    if (!options.isMounted()) return;
    acceptanceSequence++;
    options.clearSelectedImage?.();
    options.onAccepted(snapshot, content);
  };

  const submitInternal = async (override?: string) => {
    const snapshot = options.getDraft();
    const expanded = override ?? expandPastes(snapshot);
    const content = expanded.trim();
    // The quick-note prefix must be visible in the draft, and the note must fit on one logical line.
    const rawDraft = override ?? snapshot.value;
    const quickMemory = rawDraft.trimStart().startsWith('#') && !/[\r\n]/.test(expanded);
    const bashCommand =
      content.startsWith('!') &&
      (override !== undefined ||
        (rawDraft.trimStart().startsWith('!') && !snapshot.pastes.some(paste => paste.start === 0)));
    if (options.isAttaching()) {
      options.report('Image paste is still being prepared; draft kept.');
      return;
    }
    if (!content && !client.imageAttachments().length) return;
    const slashCommand = isSlashCommandInput(content);
    if (client.imageAttachments().length && (options.busy() || bashCommand || slashCommand || quickMemory)) {
      options.report('Images need an idle chat message; draft kept.');
      return;
    }
    if (slashCommand && !client.isSkillCommand(content)) {
      if (!options.onCommand) {
        options.report('Slash command routing is not connected; draft kept.');
        return;
      }
      if (accepting) return;
      accepting = true;
      options.dismissMenu();
      try {
        if ((await options.onCommand(content)) !== false) accepted(snapshot, content);
      } catch {
        options.report('Command failed; draft kept.');
      } finally {
        accepting = false;
      }
      return;
    }
    if (options.busy()) {
      if (bashCommand || quickMemory) {
        options.report('Shell and memory input cannot steer; draft kept. Wait or press Esc.');
        return;
      }
      try {
        if (accepting) return;
        accepting = true;
        const outcome = await callClient(client, 'submitWhileBusy', content);
        if (outcome.disposition === 'rejected') {
          options.report(`Input not accepted (${outcome.reason}); draft kept.`);
          return;
        }
        accepted(snapshot, content);
        options.rerender();
        options.report(
          outcome.disposition === 'steered' ? 'Steering accepted.' : `Queued for next turn (${outcome.position}).`,
        );
      } catch {
        options.report('Steering was not accepted; draft kept.');
      } finally {
        accepting = false;
      }
      return;
    }
    if (accepting) return;
    accepting = true;
    try {
      if (bashCommand) {
        const command = content.slice(1).trim();
        if (!command) {
          options.report('Shell mode: type a command after !.');
          return;
        }
        if (!options.workspaceAccess() || !client.toolsEnabled()) {
          options.report('Shell mode needs folder consent and workspace tools; draft kept.');
          return;
        }
        const abort = new AbortController();
        shellAbort = abort;
        options.setShellBusy(true);
        const callId = options.onShellStart?.(command);
        const result = await client.runShellCommand(command, {
          signal: abort.signal,
          onOutput: options.onShellOutput,
          callId: callId || undefined,
        });
        // A denied/failed command remains visible and is never reported as successful.
        if (options.isMounted()) options.onShellResult?.(result);
        if (result.status === 'ok') accepted(snapshot, content);
        options.setNotice(
          result.status === 'ok' && options.onShellResult
            ? ''
            : `Shell ${result.status}${result.code ? ` [${result.code}]` : ''}${result.sessionId ? ` · running session ${result.sessionId}` : ''}.`,
        );
      } else if (quickMemory) {
        const memory = content.slice(1).trim();
        if (!memory) {
          options.report('Memory mode: type a note after #.');
          return;
        }
        if (!options.onRemember) {
          options.report('Quick memory: Not implemented by the public SDK (write API missing); draft kept.');
          return;
        }
        if ((await options.onRemember(memory)) !== false) accepted(snapshot, content);
      } else if ((await options.onSubmit(content)) !== false) accepted(snapshot, content);
    } catch (error) {
      const code = error instanceof CosmewError ? error.code : 'ERROR';
      if (bashCommand) options.onShellError?.(code);
      options.report(`Input failed [${code}]; draft kept.`);
    } finally {
      accepting = false;
      shellAbort = null;
      if (options.isMounted()) options.setShellBusy(false);
    }
  };

  const submit = (override?: string) => {
    const task = submitInternal(override);
    pendingInput = task;
    return task;
  };

  const shutdown = async () => {
    shellAbort?.abort();
    await pendingInput;
  };

  /** Ctrl+Enter / Ctrl+X Ctrl+S: send what is queued plus the draft now (the turn is interrupted by the host). */
  const sendNow = () => {
    const current = options.getDraft();
    const hasDraft = !!current.value.trim() || client.imageAttachments().length > 0;
    if (!options.busy() && hasDraft) {
      void submit();
      return;
    }
    if (!options.onSendQueuedNow) {
      options.report('Not implemented: sending queued messages now needs a host bridge.');
      return;
    }
    if (hasDraft) {
      const before = acceptanceSequence;
      void submit().then(() => {
        if (acceptanceSequence > before) options.onSendQueuedNow?.();
      });
    } else options.onSendQueuedNow();
  };

  return {
    abortShell: () => {
      if (!shellAbort) return false;
      shellAbort.abort();
      return true;
    },
    submit,
    shutdown,
    sendNow,
  };
}
