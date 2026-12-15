import type {Integration, ProviderAuthChallenge} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {createEffect, createSignal, onCleanup} from 'solid-js';
import {copyToClipboard} from '../../platform/clipboard/main';
import {callClient} from '../../platform/client-call';
import {createKeybindings} from '../../contexts/keymap';
import {createDialogStack} from '../../ui/dialog/dialog-stack';
import {createInitialConnectProviderState, type ConnectProviderState, type ConnectStep} from './types';
import type {ConnectDialogProps} from './view-types';

interface ConnectTaskHandle {
  busy: () => boolean;
  cancel: () => void;
  setMessage: (msg: string) => void;
}

export function useConnectStack(params: {
  props: ConnectDialogProps;
  client: CosmewClient;
  closeDialog: () => void;
  task: ConnectTaskHandle;
  integrationFor: (id?: string) => Integration | undefined;
}) {
  const {props, client, closeDialog, task, integrationFor} = params;
  const initialStep = props.initialStep ?? 'provider';
  const initialIntegration = props.initialProviderId ? integrationFor(props.initialProviderId) : undefined;
  const initialAccount = props.accountId ? client.listAccounts().find(a => a.id === props.accountId) : undefined;
  const startStep: ConnectStep =
    props.accountId && props.action
      ? 'confirm'
      : props.initialProviderId && initialIntegration
        ? 'method'
        : initialStep === 'method' && initialIntegration
          ? 'method'
          : initialStep;

  const stepStack = createDialogStack<ConnectStep>(startStep);
  const [state, setState] = createSignal<ConnectProviderState>({
    ...createInitialConnectProviderState(),
    providerId: initialAccount?.providerId ?? initialIntegration?.provider.id ?? props.initialProviderId,
    providerLabel: initialAccount?.alias ?? initialIntegration?.provider.name ?? props.initialProviderId,
    step: startStep,
    history: [],
    accountId: props.accountId,
    pendingAction: props.action,
    logoutOnly: props.action === 'logout',
    query: props.initialQuery ?? '',
  });

  // Transient in-memory API key for the custom provider wizard; cleared on save, back, or unmount.
  const customKeyRef = {current: ''};
  const challengeRef: {current: ProviderAuthChallenge | null} = {current: null};
  const live = {current: true};

  onCleanup(() => {
    live.current = false;
    customKeyRef.current = '';
    const challenge = challengeRef.current;
    if (challenge) void client.cancelProviderAuth(challenge.id).catch(() => {});
    challengeRef.current = null;
  });

  const syncStackHistory = (step: ConnectStep, history: ConnectStep[]) => {
    if (!history.length) {
      stepStack.reset(step);
      return;
    }
    stepStack.reset(history[0]!);
    for (let i = 1; i < history.length; i++) stepStack.push(history[i]!);
    stepStack.push(step);
  };

  const pushStep = (step: ConnectStep, patch: Partial<ConnectProviderState> = {}) => {
    task.setMessage('');
    if (patch.history) syncStackHistory(step, patch.history);
    else if (stepStack.current() === 'busy' || stepStack.current() === step) stepStack.replace(step);
    else stepStack.push(step);
    setState(s => ({
      ...s,
      draft: '',
      query: '',
      ...patch,
      step: stepStack.current(),
      history: stepStack.stack().slice(0, -1),
    }));
  };

  const replaceStep = (step: ConnectStep, patch: Partial<ConnectProviderState> = {}) => {
    task.setMessage('');
    if (patch.history) syncStackHistory(step, patch.history);
    else stepStack.replace(step);
    setState(s => ({
      ...s,
      draft: '',
      query: '',
      ...patch,
      step: stepStack.current(),
      history: stepStack.stack().slice(0, -1),
    }));
  };

  const popBusyStep = (fallbackStep: ConnectStep, patch: Partial<ConnectProviderState> = {}) => {
    task.setMessage('');
    if (stepStack.current() === 'busy' && stepStack.canPop()) stepStack.pop();
    else if (stepStack.current() !== fallbackStep) stepStack.replace(fallbackStep);
    setState(s => ({
      ...s,
      draft: '',
      query: '',
      ...patch,
      step: stepStack.current(),
      history: stepStack.stack().slice(0, -1),
    }));
  };

  const copySignInUrl = async (url: string) => {
    try {
      const copied = props.writeClipboard
        ? await props.writeClipboard(url)
        : await copyToClipboard(url, {
            terminal: process.stdout?.isTTY ? sequence => process.stdout.write(sequence) : undefined,
          });
      if (!live.current) return;
      task.setMessage(
        copied !== false ? 'Sign-in URL copied to clipboard.' : 'Clipboard unavailable; copy the sign-in URL above.',
      );
    } catch {
      if (live.current) task.setMessage('Clipboard unavailable; copy the sign-in URL above.');
    }
  };

  const goBack = () => {
    const st = state();
    if (st.step === 'busy' || task.busy()) {
      task.cancel();
      const challenge = challengeRef.current;
      if (challenge) {
        challengeRef.current = null;
        void client.cancelProviderAuth(challenge.id).catch(() => {});
      }
      if (stepStack.canPop()) stepStack.pop();
      else stepStack.replace('provider');
      setState(s => ({
        ...s,
        step: stepStack.current(),
        history: stepStack.stack().slice(0, -1),
        authChallenge: undefined,
        statusMessage: 'Cancelled.',
      }));
      return;
    }
    if (st.step === 'done') {
      props.onChanged?.();
      closeDialog();
      return;
    }
    if (st.step === 'custom-api-key') customKeyRef.current = '';
    if (stepStack.canPop()) {
      stepStack.pop();
      const prev = stepStack.current();
      task.setMessage('');
      setState(s => ({
        ...s,
        draft: '',
        query: '',
        step: prev,
        history: stepStack.stack().slice(0, -1),
        authChallenge: undefined,
        statusMessage: undefined,
        ...(prev === 'provider'
          ? {providerId: undefined, providerLabel: undefined, accountId: undefined, method: undefined}
          : {}),
      }));
      return;
    }
    if (props.onCancel) props.onCancel();
    else closeDialog();
  };

  // Own Esc at the dialog level so Esc steps back one step rather than immediately closing the entire dialog.
  createKeybindings(
    {
      Select: {
        'select:cancel': () => {
          goBack();
        },
      },
    },
    {
      onKey: (ch, key) => {
        if (key.eventType === 'release') return;
        const st = state();
        const authURL = st.authChallenge?.authorizationURL;
        const lower = ch.toLowerCase();
        if (
          authURL &&
          ((key.ctrl && !key.meta && !key.super && lower === 'y') ||
            (st.step === 'busy' && !key.ctrl && !key.meta && !key.super && lower === 'c'))
        ) {
          void copySignInUrl(authURL);
          return true;
        }
        if (key.ctrl && ch === 'a' && !task.busy() && (st.step === 'provider' || st.step === 'accounts')) {
          const toAccounts = st.step === 'provider';
          replaceStep(toAccounts ? 'accounts' : 'provider', {
            history: toAccounts ? ['provider'] : [],
            accountId: undefined,
            providerId: undefined,
            providerLabel: undefined,
          });
          return true;
        }
      },
    },
  );

  createEffect(() => {
    if (!state().authChallenge?.autoComplete || state().step !== 'busy') return;
    const id = state().authChallenge!.id;
    let polling = false;
    let disposed = false;
    const timer = setInterval(async () => {
      if (polling || disposed) return;
      polling = true;
      try {
        const progress = await callClient(client, 'providerAuthProgress', id);
        if (disposed) return;
        setState(s => {
          if (s.step !== 'busy' || s.authChallenge?.id !== id) return s;
          const authorizationURL = progress.authorizationURL ?? s.authChallenge.authorizationURL;
          const message = progress.message ?? s.statusMessage;
          if (
            message === s.statusMessage &&
            authorizationURL === s.authChallenge.authorizationURL &&
            progress.userCode === s.authChallenge.userCode
          )
            return s;
          return {
            ...s,
            statusMessage: message,
            authChallenge: {
              ...s.authChallenge,
              authorizationURL,
              userCode: progress.userCode,
            },
          };
        });
      } catch {
        /* Challenge may have been consumed. */
      } finally {
        polling = false;
      }
    }, 250);
    (timer as {unref?: () => void}).unref?.();
    onCleanup(() => {
      disposed = true;
      clearInterval(timer);
    });
  });

  return {
    stepStack,
    state,
    setState,
    customKeyRef,
    challengeRef,
    live,
    pushStep,
    replaceStep,
    popBusyStep,
    copySignInUrl,
    goBack,
  };
}
