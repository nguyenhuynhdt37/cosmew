import {createMemo} from 'solid-js';
import {callClient} from '../../platform/client-call';
import {useClient} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useUiLanguage, useUiText} from '../../contexts/ui-language';
import {useDialogRefresh, useDialogTask} from '../../ui/dialog/picker-dialog';
import {connectionChoices, describeProviderError} from './auth-flow';
import {ENV_NAME, validateAccountAlias, validateEnvVarName} from './providers';
import {createEmptyCustomDraft, type ConnectProviderState, type ConnectStep} from './types';
import {activateAccountManagementStep, activateAuthMethod, authenticateAccount} from './auth-actions';
import {isBrokenAccountStatus, STEP_HINTS, VI_STEP_HINTS} from './constants';
import type {AuthFlowContext, ConnectDialogProps, CustomWizardContext} from './view-types';
import {useConnectStack} from './use-connect-stack';
import {startEditCustomProvider, validateCustomStepInput} from './wizard/wizard-state';
import {activateCustomStep, submitCustomStep} from './wizard/wizard-steps';

export function useConnect(props: ConnectDialogProps) {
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

  const stack = useConnectStack({
    props,
    client,
    closeDialog: () => router.close(),
    task,
    integrationFor,
  });

  const openModels = (id?: string) => {
    props.onChanged?.();
    if (props.onOpenModels) props.onOpenModels(id);
    else router.close();
  };

  const aliasFor = (providerId: string) => {
    const list = client.listAccounts();
    let alias = providerId.slice(0, 90);
    let suffix = 2;
    while (list.some(a => a.alias === alias)) alias = `${providerId.slice(0, 90)}-${suffix++}`;
    return alias;
  };

  const execute = (work: (signal: AbortSignal) => Promise<void> | void) =>
    void task.run(async signal => {
      if (props.isStreaming) {
        task.setMessage('Cancel the active response before changing accounts.');
        return;
      }
      try {
        await work(signal);
      } catch (error) {
        if (signal.aborted || !stack.live.current) return;
        task.setMessage(describeProviderError(client, error, stack.state().providerId));
        if (stack.state().step !== 'busy') return;
        if (stack.stepStack.canPop()) stack.stepStack.pop();
        else stack.stepStack.replace('method');
        stack.setState(s => ({
          ...s,
          step: stack.stepStack.current(),
          history: stack.stepStack.stack().slice(0, -1),
        }));
      }
    });

  const customCtx: CustomWizardContext = {
    client,
    customKeyRef: stack.customKeyRef,
    live: stack.live,
    getState: stack.state,
    pushStep: stack.pushStep,
    replaceStep: stack.replaceStep,
    popBusyStep: stack.popBusyStep,
    setTaskMessage: task.setMessage,
    aliasFor,
    get onChanged() {
      return props.onChanged;
    },
    get onOnboardingDone() {
      return props.onOnboardingDone;
    },
    get onConnected() {
      return props.onConnected;
    },
    get pendingModelId() {
      return props.pendingModelId;
    },
  };

  const authCtx: AuthFlowContext = {
    client,
    challengeRef: stack.challengeRef,
    live: stack.live,
    getState: stack.state,
    setState: next => stack.setState(next),
    getHistory: () => stack.stepStack.stack().slice(0, -1),
    replaceStepOnly: step => stack.stepStack.replace(step),
    pushStep: stack.pushStep,
    replaceStep: stack.replaceStep,
    setTaskMessage: task.setMessage,
    integrationFor,
    aliasFor,
    get onChanged() {
      return props.onChanged;
    },
    get onOnboardingDone() {
      return props.onOnboardingDone;
    },
    get onConnected() {
      return props.onConnected;
    },
    get pendingModelId() {
      return props.pendingModelId;
    },
    get hasOnOpenModels() {
      return Boolean(props.onOpenModels);
    },
    openModels,
    closeDialog: () => router.close(),
    goBack: stack.goBack,
  };

  const handleMethodSelection = async (st: ConnectProviderState, id: string, signal: AbortSignal) => {
    if (id === '__manage-accounts') return stack.pushStep('accounts');
    if (id === '__edit-custom') {
      const existing = client.listProviders().find(p => p.id === st.providerId);
      if (existing) startEditCustomProvider(customCtx, existing);
      return;
    }
    if (id === '__remove-custom') return stack.pushStep('confirm-remove-provider');
    await activateAuthMethod(authCtx, st, id, signal);
  };

  const handleDoneSelection = (st: ConnectProviderState, id: string) => {
    if (id === 'models') return openModels(st.connectedAccountId);
    if (id === 'providers') {
      stack.replaceStep('provider', {
        history: [],
        providerId: undefined,
        providerLabel: undefined,
        accountId: undefined,
        connectedAccountId: undefined,
        verificationSummary: undefined,
      });
      return;
    }
    props.onChanged?.();
    router.close();
  };

  const activate = (id: string) =>
    execute(async signal => {
      const st = stack.state();
      if ((st.step === 'provider' || st.step === 'accounts') && id === '__custom') {
        stack.customKeyRef.current = '';
        stack.pushStep('custom-name', {
          custom: createEmptyCustomDraft(),
          providerId: undefined,
          providerLabel: undefined,
          accountId: undefined,
        });
        return;
      }
      if (st.step === 'provider') {
        if (id === '__skip-onboarding' && props.onOnboardingDone) return props.onOnboardingDone();
        const integration = integrationFor(id);
        stack.pushStep('method', {
          providerId: id,
          providerLabel: integration?.provider.name ?? id,
          accountId: undefined,
        });
        return;
      }
      if (st.step === 'method') return handleMethodSelection(st, id, signal);
      if (await activateCustomStep(customCtx, st, id, signal, stack.goBack)) return;
      if (st.step === 'done') return handleDoneSelection(st, id);
      await activateAccountManagementStep(authCtx, st, id, signal);
    });

  const submit = (value: string) =>
    execute(async signal => {
      const st = stack.state();
      if (st.step === 'secret' || st.step === 'env' || st.step === 'oauth') {
        const trimmed = value.trim();
        if (st.step === 'env') {
          stack.setState(s => ({...s, draft: value}));
          if (!ENV_NAME.test(trimmed)) {
            task.setMessage('Enter the environment variable NAME (e.g. OPENAI_API_KEY), not its value.');
            return;
          }
        }
        await authenticateAccount(authCtx, st, trimmed, signal);
        return;
      }
      if (await submitCustomStep(customCtx, st, value, signal)) return;
      if (st.step !== 'rename') return;

      const trimmed = value.trim();
      const problem = validateAccountAlias(trimmed);
      stack.setState(s => ({...s, draft: value}));
      if (problem) {
        task.setMessage(problem);
        return;
      }
      await callClient(client, 'renameAccount', st.accountId!, trimmed);
      stack.replaceStep('accounts', {accountId: undefined});
      props.onChanged?.();
    });

  const validateInput = (value: string): string | undefined => {
    const st = stack.state();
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
      stack.state(),
      integrations(),
      accounts(),
      client.status().activeAccount?.id,
      language() === 'vi',
    );
    if (props.onOnboardingDone && stack.state().step === 'provider') {
      entries.unshift({
        id: '__skip-onboarding',
        label: copy().skip,
        description: copy().skipHint,
      });
    }
    return entries;
  });

  const connectedCount = createMemo(() => accounts().filter(a => a.status !== 'logged-out').length);
  const brokenAccountCount = createMemo(() => accounts().filter(a => isBrokenAccountStatus(a.status)).length);
  const message = () => task.message() || stack.state().statusMessage;

  const hintFor = (step: ConnectStep) => {
    if (props.onboardingStep) return false as const;
    if (step === 'provider' && props.onCancel) return copy().providerHint;
    return (language() === 'vi' ? VI_STEP_HINTS : STEP_HINTS)[step];
  };

  const switchView = (nextStep: 'provider' | 'accounts') =>
    stack.replaceStep(nextStep, {
      history: nextStep === 'accounts' ? ['provider'] : [],
      accountId: undefined,
      providerId: undefined,
      providerLabel: undefined,
    });

  return {
    state: stack.state,
    integrations,
    accounts,
    integrationFor,
    choices,
    message,
    hintFor,
    validateInput,
    busy: task.busy,
    connectedCount,
    brokenAccountCount,
    hasCustomApiKey: () => Boolean(stack.customKeyRef.current),
    copySignInUrl: (url: string) => {
      void stack.copySignInUrl(url);
    },
    switchView,
    goBack: stack.goBack,
    activate,
    submit,
  };
}
