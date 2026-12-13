/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, onCleanup, Show} from 'solid-js';
import type {ProviderAuthChallenge} from '@cosmew/contracts';
import {copyToClipboard} from '../../../clipboard';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useUiLanguage, useUiText} from '../../contexts/ui-language';
import {createDialogStack} from '../../ui';
import {useDialogRefresh, useDialogTask, type DialogProps} from '../picker';
import {
  connectionChoices,
  describeProviderError,
  ENV_NAME,
  validateAccountAlias,
  validateEnvVarName,
} from '../../../core/features/connect/logic';
import {
  createEmptyCustomDraft,
  createInitialConnectProviderState,
  type ConnectProviderState,
  type ConnectStep,
} from '../../../core/features/connect/types';
import {
  activateCustomStep,
  startEditCustomProvider,
  submitCustomStep,
  validateCustomStepInput,
  type CustomWizardContext,
} from './custom-provider-wizard';
import {
  activateAccountManagementStep,
  activateAuthMethod,
  authenticateAccount,
  ConnectDialogView,
  STEP_HINTS,
  VI_STEP_HINTS,
  type AuthFlowContext,
} from './connect-auth-views';

export {
  connectionChoices,
  describeProviderError,
  isValidCustomBaseURL,
  maskQuickProviderDraft,
  parseHeaderDraft,
  parseManualModelIds,
  slugifyProviderId,
  validateCustomProviderURL,
} from '../../../core/features/connect/logic';

export interface ConnectDialogProps extends DialogProps {
  initialStep?: 'provider' | 'accounts' | 'method';
  initialProviderId?: string;
  pendingModelId?: string;
  accountId?: string;
  action?: 'logout';
  initialQuery?: string;
  onChanged?: () => void;
  onOpenModels?: (accountId?: string) => void;
  onConnected?: (accountId: string, modelId?: string) => void;
  onCancel?: () => void;
  onOnboardingDone?: () => void;
  onboardingStep?: string;
  isStreaming?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  writeClipboard?: (text: string) => Promise<boolean> | boolean | void;
}

export function ConnectDialog(input: ConnectDialogProps) {
  const props = input;
  const {
    initialStep = 'provider',
    initialProviderId,
    pendingModelId,
    accountId,
    action,
    initialQuery = '',
    onChanged,
    onConnected,
    onCancel,
    onOnboardingDone,
  } = input;
  const client = useClient();
  const router = useOverlay();
  const {language} = useUiLanguage();
  const copy = useUiText(
    {
      skip: 'Skip for now',
      skipHint: 'Connect a provider later with /login',
      providerHint: 'Type to search · ↑/↓ move · Enter select · Esc back',
    },
    {
      skip: 'Tạm bỏ qua',
      skipHint: 'Có thể kết nối sau bằng /login',
      providerHint: 'Gõ để tìm · ↑/↓ di chuyển · Enter chọn · Esc quay lại',
    },
  );
  const {revision} = useDialogRefresh();
  const task = useDialogTask();

  const integrations = createMemo(() => {
    revision();
    return client.listIntegrations();
  });
  const integrationFor = (id?: string) =>
    id ? integrations().find(i => i.provider.id === id || i.providerIds?.includes(id)) : undefined;
  const initialIntegration = initialProviderId ? integrationFor(initialProviderId) : undefined;
  const initialAccount = accountId ? client.listAccounts().find(a => a.id === accountId) : undefined;
  const startStep: ConnectStep =
    accountId && action
      ? 'confirm'
      : initialProviderId && initialIntegration
        ? 'method'
        : initialStep === 'method' && initialIntegration
          ? 'method'
          : initialStep;

  const stepStack = createDialogStack<ConnectStep>(startStep);
  const [state, setState] = createSignal<ConnectProviderState>({
    ...createInitialConnectProviderState(),
    providerId: initialAccount?.providerId ?? initialIntegration?.provider.id ?? initialProviderId,
    providerLabel: initialAccount?.alias ?? initialIntegration?.provider.name ?? initialProviderId,
    step: startStep,
    history: [],
    accountId,
    pendingAction: action,
    logoutOnly: action === 'logout',
    query: initialQuery,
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
      onChanged?.();
      router.close();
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
    if (onCancel) onCancel();
    else router.close();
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

  const openModels = (id?: string) => {
    onChanged?.();
    if (props.onOpenModels) props.onOpenModels(id);
    else router.close();
  };

  const aliasFor = (providerId: string) => {
    const accounts = client.listAccounts();
    let alias = providerId.slice(0, 90);
    let suffix = 2;
    while (accounts.some(a => a.alias === alias)) alias = `${providerId.slice(0, 90)}-${suffix++}`;
    return alias;
  };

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

  const execute = (work: (signal: AbortSignal) => Promise<void> | void) =>
    void task.run(async signal => {
      if (input.isStreaming) {
        task.setMessage('Cancel the active response before changing accounts.');
        return;
      }
      try {
        await work(signal);
      } catch (error) {
        if (!signal.aborted && live.current) {
          task.setMessage(describeProviderError(client, error, state().providerId));
          if (state().step === 'busy') {
            if (stepStack.canPop()) stepStack.pop();
            else stepStack.replace('method');
            setState(s => ({
              ...s,
              step: stepStack.current(),
              history: stepStack.stack().slice(0, -1),
            }));
          }
        }
      }
    });

  const customCtx: CustomWizardContext = {
    client,
    customKeyRef,
    live,
    getState: state,
    pushStep,
    replaceStep,
    popBusyStep,
    setTaskMessage: task.setMessage,
    aliasFor,
    onChanged,
    onOnboardingDone,
    onConnected,
    pendingModelId,
  };

  const authCtx: AuthFlowContext = {
    client,
    challengeRef,
    live,
    getState: state,
    setState,
    getHistory: () => stepStack.stack().slice(0, -1),
    replaceStepOnly: step => stepStack.replace(step),
    pushStep,
    replaceStep,
    setTaskMessage: task.setMessage,
    integrationFor,
    aliasFor,
    onChanged,
    onOnboardingDone,
    onConnected,
    pendingModelId,
    hasOnOpenModels: Boolean(props.onOpenModels),
    openModels,
    closeDialog: () => router.close(),
    goBack,
  };

  const activate = (id: string) =>
    execute(async signal => {
      const st = state();
      if ((st.step === 'provider' || st.step === 'accounts') && id === '__custom') {
        customKeyRef.current = '';
        pushStep('custom-name', {
          custom: createEmptyCustomDraft(),
          providerId: undefined,
          providerLabel: undefined,
          accountId: undefined,
        });
        return;
      }
      if (st.step === 'provider') {
        if (id === '__skip-onboarding' && onOnboardingDone) {
          onOnboardingDone();
          return;
        }
        const integration = integrationFor(id);
        pushStep('method', {
          providerId: id,
          providerLabel: integration?.provider.name ?? id,
          accountId: undefined,
        });
      } else if (st.step === 'method') {
        if (id === '__manage-accounts') {
          pushStep('accounts');
          return;
        }
        if (id === '__edit-custom') {
          const existing = client.listProviders().find(p => p.id === st.providerId);
          if (existing) startEditCustomProvider(customCtx, existing);
          return;
        }
        if (id === '__remove-custom') {
          pushStep('confirm-remove-provider');
          return;
        }
        await activateAuthMethod(authCtx, st, id, signal);
      } else if (await activateCustomStep(customCtx, st, id, signal, goBack)) {
        return;
      } else if (st.step === 'done') {
        if (id === 'models') openModels(st.connectedAccountId);
        else if (id === 'providers')
          replaceStep('provider', {
            history: [],
            providerId: undefined,
            providerLabel: undefined,
            accountId: undefined,
            connectedAccountId: undefined,
            verificationSummary: undefined,
          });
        else {
          onChanged?.();
          router.close();
        }
      } else {
        await activateAccountManagementStep(authCtx, st, id, signal);
      }
    });

  const submit = (value: string) =>
    execute(async signal => {
      const st = state();
      if (st.step === 'secret' || st.step === 'env' || st.step === 'oauth') {
        const trimmed = value.trim();
        if (st.step === 'env') {
          setState(s => ({...s, draft: value}));
          if (!ENV_NAME.test(trimmed)) {
            task.setMessage('Enter the environment variable NAME (e.g. OPENAI_API_KEY), not its value.');
            return;
          }
        }
        await authenticateAccount(authCtx, st, trimmed, signal);
      } else if (await submitCustomStep(customCtx, st, value, signal)) {
        return;
      } else if (st.step === 'rename') {
        const trimmed = value.trim();
        const problem = validateAccountAlias(trimmed);
        setState(s => ({...s, draft: value}));
        if (problem) {
          task.setMessage(problem);
          return;
        }
        await callClient(client, 'renameAccount', st.accountId!, trimmed);
        replaceStep('accounts', {accountId: undefined});
        onChanged?.();
      }
    });

  const validateInput = (value: string): string | undefined => {
    const st = state();
    if (st.step === 'env') return validateEnvVarName(value, false);
    if (st.step === 'rename') return validateAccountAlias(value);
    return validateCustomStepInput(client, st, value);
  };

  const accounts = createMemo(() => {
    revision();
    return client.listAccounts();
  });

  const choices = createMemo(() => {
    revision();
    const entries = connectionChoices(
      state(),
      integrations(),
      accounts(),
      client.status().activeAccount?.id,
      language() === 'vi',
    );
    if (onOnboardingDone && state().step === 'provider') {
      entries.unshift({
        id: '__skip-onboarding',
        label: copy().skip,
        description: copy().skipHint,
      });
    }
    return entries;
  });

  const connectedCount = createMemo(() => accounts().filter(a => a.status !== 'logged-out').length);
  const brokenAccountCount = createMemo(
    () => accounts().filter(a => a.status === 'invalid' || (a.status as string) === 'expired').length,
  );

  const message = () => task.message() || state().statusMessage;
  const hintFor = (step: ConnectStep) => {
    if (props.onboardingStep) return false as const;
    if (step === 'provider' && onCancel) return copy().providerHint;
    return (language() === 'vi' ? VI_STEP_HINTS : STEP_HINTS)[step];
  };

  return (
    <Show when={`${state().step}:${state().providerId ?? ''}:${state().custom.editingId ?? ''}`} keyed>
      {_ => (
        <ConnectDialogView
          state={state()}
          dialogProps={props}
          onboardingStep={props.onboardingStep}
          onOnboardingDone={onOnboardingDone}
          integrations={integrations()}
          accounts={accounts()}
          integrationFor={integrationFor}
          choices={choices()}
          message={message()}
          hintFor={hintFor}
          readClipboard={props.readClipboard}
          validateInput={validateInput}
          busy={task.busy()}
          connectedCount={connectedCount()}
          brokenAccountCount={brokenAccountCount()}
          hasCustomApiKey={Boolean(customKeyRef.current)}
          onCopyUrl={url => {
            void copySignInUrl(url);
          }}
          onSwitchView={nextStep =>
            replaceStep(nextStep, {
              history: nextStep === 'accounts' ? ['provider'] : [],
              accountId: undefined,
              providerId: undefined,
              providerLabel: undefined,
            })
          }
          onCancel={goBack}
          onActivate={activate}
          onSubmit={submit}
        />
      )}
    </Show>
  );
}
