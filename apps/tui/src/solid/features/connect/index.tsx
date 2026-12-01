/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, onCleanup, Show} from 'solid-js';
import {
  FutrynError,
  isCodingModel,
  providerSchema,
  type ModelInfo,
  type Provider,
  type ProviderAuthChallenge,
} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {KeyHint, TextLine} from '../../ui';
import {useTerminalSize} from '../../contexts/terminal-size';
import {Dialog, PickerDialog, TextEntry, useDialogRefresh, useDialogTask, type DialogProps} from '../picker';
import {modelLimitsLabel} from '../../../core/features/models/logic';
import {
  connectionChoices,
  defaultEnvKeyForProvider,
  describeProviderError,
  ENV_NAME,
  parseManualModelIds,
  PROVIDER_ID,
  slugifyProviderId,
  validateCustomProviderURL,
} from '../../../core/features/connect/logic';
import {
  createEmptyCustomDraft,
  createInitialConnectProviderState,
  type ConnectProviderState,
  type ConnectStep,
  type CustomAuthChoice,
  type CustomProtocol,
} from '../../../core/features/connect/types';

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
}

const STEP_HINTS: Partial<Record<ConnectStep, string>> = {
  provider: 'Type to search · ↑/↓ move · Enter select · Ctrl+A accounts · Esc close',
  method: '↑/↓ move · Enter select · Esc back',
  secret: 'Paste key (Cmd+V / Ctrl+V) · Enter save to keyring · Esc back',
  env: 'Enter variable name (e.g. OPENAI_API_KEY) · Enter save · Esc back',
  oauth: 'Complete sign-in in browser · Enter submit · Esc cancel',
  done: '↑/↓ move · Enter select · Esc close',
  'custom-name': 'Display name (e.g. My Gateway) · Enter next · Esc back',
  'custom-id': 'Slug for [model_providers.<id>] · Enter next · Esc back',
  'custom-url': 'HTTPS URL (http allowed for localhost only) · Enter next · Esc back',
  'custom-protocol': '↑/↓ move · Enter next · Esc back',
  'custom-auth': '↑/↓ move · Enter next · Esc back',
  'custom-api-key': 'Paste key (Cmd+V / Ctrl+V) · Enter next · Esc back',
  'custom-env': 'Environment variable name (never writes token) · Enter next · Esc back',
  'custom-models-mode': '↑/↓ move · Enter select · Esc back',
  'custom-models-pick': 'Type to search · ↑/↓ move · Enter save · Esc back',
  'custom-models-manual': 'Comma-separated model IDs · Enter save · Esc back',
  'confirm-remove-provider': '↑/↓ move · Enter confirm · Esc back',
  accounts: 'Type to search · ↑/↓ move · Enter manage · Ctrl+A providers · Esc back',
  actions: '↑/↓ move · Enter select · Esc back',
  rename: 'Enter new alias · Enter save · Esc back',
  confirm: '↑/↓ move · Enter confirm · Esc back',
};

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
  const theme = useTheme();
  const terminal = useTerminalSize();
  const router = useOverlay();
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

  const onboardingPicker = {
    get step() {
      return props.onboardingStep;
    },
    get visibleRows() {
      return props.visibleRows ?? (props.onboardingStep && terminal().rows < 24 ? 5 : undefined);
    },
    get footer() {
      return props.onboardingStep ? <KeyHint keys="Enter" label="to select · Esc to close" essential /> : undefined;
    },
  };

  const pushStep = (step: ConnectStep, patch: Partial<ConnectProviderState> = {}) => {
    task.setMessage('');
    setState(s => ({
      ...s,
      history: s.step === 'busy' || s.step === step ? s.history : [...s.history, s.step],
      step,
      draft: '',
      query: '',
      ...patch,
    }));
  };

  const replaceStep = (step: ConnectStep, patch: Partial<ConnectProviderState> = {}) => {
    task.setMessage('');
    setState(s => ({
      ...s,
      step,
      draft: '',
      query: '',
      ...patch,
    }));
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
      const prev = st.history.at(-1) ?? 'provider';
      setState(s => ({
        ...s,
        step: prev,
        history: s.history.slice(0, -1),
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
    if (st.history.length > 0) {
      const prev = st.history.at(-1)!;
      const nextHistory = st.history.slice(0, -1);
      task.setMessage('');
      setState(s => ({
        ...s,
        step: prev,
        history: nextHistory,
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
        if (key.ctrl && ch === 'a' && !task.busy() && (state().step === 'provider' || state().step === 'accounts')) {
          replaceStep(state().step === 'provider' ? 'accounts' : 'provider', {
            history: state().step === 'provider' ? ['provider'] : [],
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

  const authenticate = async (
    s: ConnectProviderState,
    secret: string,
    signal: AbortSignal,
    challenge = s.authChallenge,
  ) => {
    const provider =
      client.listProviders().find(p => p.id === s.providerId) ??
      client.listProviderPresets().find(p => p.id === s.providerId) ??
      integrationFor(s.providerId)?.provider;
    // Reuse existing non-billable checks only (never trigger a billable generation probe during /login).
    const shouldValidate = provider?.catalog !== 'manual';
    const trimmed = secret.trim();
    pushStep('busy', {
      statusMessage: shouldValidate ? 'Verifying connection (non-billable)… Esc cancels.' : 'Saving credential…',
      authChallenge: challenge,
    });
    try {
      const account = await client.connectAccount(
        {
          providerId: s.providerId!,
          alias: s.aliasDraft || aliasFor(s.providerId!),
          credential:
            s.method === 'none'
              ? {kind: 'none'}
              : s.method === 'env'
                ? {kind: 'env', name: trimmed}
                : {kind: 'keyring', key: crypto.randomUUID()},
          secret: s.method === 'api-key' ? trimmed : undefined,
          reauthenticateAccountId: s.accountId,
          authChallengeId: challenge?.id,
          authorizationCode: s.method === 'openrouter-oauth' ? trimmed : undefined,
          activate: !onConnected,
          validate: shouldValidate ? 'non-billable' : false,
        },
        signal,
      );
      challengeRef.current = null;
      if (signal.aborted || !live.current) return;
      onChanged?.();
      if (onOnboardingDone) {
        onOnboardingDone();
        return;
      }
      if (onConnected) {
        onConnected(account.id, pendingModelId);
        return;
      }
      const modelsCount = client.cachedModels(account.id).length;
      const summary = shouldValidate
        ? `✓ Checked ${s.providerLabel ?? s.providerId} (${modelsCount} model${modelsCount === 1 ? '' : 's'})`
        : `✓ Saved ${s.providerLabel ?? s.providerId}`;
      replaceStep('done', {
        history: ['provider'],
        connectedAccountId: account.id,
        verificationSummary: summary,
        statusMessage: undefined,
      });
    } catch (error) {
      if (challenge) await client.cancelProviderAuth(challenge.id).catch(() => {});
      challengeRef.current = null;
      if (signal.aborted || !live.current) return;
      const returnStep: ConnectStep = s.method === 'api-key' ? 'secret' : s.method === 'env' ? 'env' : 'method';
      replaceStep(returnStep, {
        history: state().history.filter(step => step !== returnStep && step !== 'busy'),
        authChallenge: undefined,
        statusMessage: describeProviderError(client, error, s.providerId),
      });
    }
  };

  createEffect(() => {
    if (!state().authChallenge?.autoComplete || state().step !== 'busy') return;
    const id = state().authChallenge!.id;
    const timer = setInterval(async () => {
      try {
        const progress = await callClient(client, 'providerAuthProgress', id);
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
      }
    }, 250);
    onCleanup(() => clearInterval(timer));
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
          setState(s =>
            s.step === 'busy'
              ? {
                  ...s,
                  step: s.history.at(-1) ?? 'method',
                  history: s.history.slice(0, -1),
                }
              : s,
          );
        }
      }
    });

  const saveCustomProvider = async (
    draft: ConnectProviderState['custom'],
    chosenModels: string[],
    modelsSource: 'fetch' | 'manual',
    signal: AbortSignal,
  ) => {
    const validatedUrl = validateCustomProviderURL(draft.baseURL);
    if (!validatedUrl.ok) {
      task.setMessage(validatedUrl.message);
      return;
    }
    const editing = Boolean(draft.editingId);
    const previous = client.listProviders().find(p => p.id === draft.editingId);
    const provider: Provider = providerSchema.parse({
      ...previous,
      id: draft.id,
      name: draft.name.trim() || draft.id,
      protocol: draft.protocol,
      baseURL: validatedUrl.url,
      auth: draft.authChoice === 'none' ? 'none' : 'api-key',
      catalog: modelsSource === 'fetch' ? (draft.protocol === 'anthropic' ? 'anthropic' : 'openai') : 'manual',
      metadataVersion: 1,
      timeoutMs: 60000,
      source: 'config',
      envKey: draft.authChoice === 'env' ? draft.envKey : undefined,
      ...(chosenModels.length ? {models: chosenModels} : {}),
    });
    const key = customKeyRef.current;
    if (key && JSON.stringify(provider).includes(JSON.stringify(key).slice(1, -1))) {
      task.setMessage('Remove the API key from the provider fields and enter it only in the API key field.');
      return;
    }

    const problem = await callClient(client, 'validateCustomProvider', provider);
    if (problem) {
      task.setMessage(`Provider configuration rejected: ${problem}`);
      return;
    }

    pushStep('busy', {statusMessage: 'Saving custom provider to ~/.cosmew/config.toml…'});
    let wroteProvider = false;
    try {
      if (editing) {
        await callClient(client, 'updateProvider', draft.editingId!, provider);
      } else {
        await callClient(client, 'addProvider', provider);
      }
      wroteProvider = true;

      if (signal.aborted) throw new FutrynError('CANCELLED');

      const secret = customKeyRef.current.trim();
      const existingAccount = client
        .listAccounts()
        .find(a => a.providerId === provider.id && a.status !== 'logged-out');
      const needsNewAccount = !existingAccount;
      const shouldUpdateCredential =
        draft.authChoice === 'none'
          ? needsNewAccount || existingAccount?.credential.kind !== 'none'
          : draft.authChoice === 'env'
            ? needsNewAccount ||
              existingAccount?.credential.kind !== 'env' ||
              existingAccount.credential.name !== draft.envKey
            : needsNewAccount || existingAccount?.credential.kind !== 'keyring' || Boolean(secret);

      let connectedAccount = existingAccount;
      if (shouldUpdateCredential) {
        if (draft.authChoice === 'api-key' && !secret) {
          throw new FutrynError('AUTH');
        }
        connectedAccount = await client.connectAccount(
          {
            providerId: provider.id,
            alias: existingAccount?.alias ?? aliasFor(provider.id),
            credential:
              draft.authChoice === 'none'
                ? {kind: 'none'}
                : draft.authChoice === 'env'
                  ? {kind: 'env', name: draft.envKey}
                  : {kind: 'keyring', key: crypto.randomUUID()},
            secret: draft.authChoice === 'api-key' ? secret : undefined,
            reauthenticateAccountId: existingAccount?.id,
            activate: !onConnected,
            // Models were either fetched via non-billable GET /models or entered manually; never run a billable probe here.
            validate: false,
          },
          signal,
        );
      }

      customKeyRef.current = '';
      if (signal.aborted || !live.current) return;
      onChanged?.();
      if (onOnboardingDone) {
        onOnboardingDone();
        return;
      }
      if (onConnected && connectedAccount) {
        onConnected(connectedAccount.id, chosenModels[0] ?? pendingModelId);
        return;
      }
      const count = chosenModels.length;
      const summary =
        modelsSource === 'fetch'
          ? `✓ Saved ${provider.name} · GET /models succeeded · ${count} saved`
          : `✓ Saved ${provider.name} · ${count} manual model${count === 1 ? '' : 's'}`;
      replaceStep('done', {
        history: ['provider'],
        providerId: provider.id,
        providerLabel: provider.name,
        connectedAccountId: connectedAccount?.id,
        verificationSummary: summary,
        statusMessage: undefined,
      });
    } catch (error) {
      let cleanupFailed = false;
      if (wroteProvider) {
        try {
          if (previous) await callClient(client, 'updateProvider', provider.id, previous);
          else await client.removeCustomProvider(provider.id);
        } catch {
          cleanupFailed = true;
        }
      }
      if (signal.aborted || !live.current) return;
      replaceStep('custom-models-mode', {
        history: ['provider', 'custom-name', 'custom-id', 'custom-url', 'custom-protocol', 'custom-auth'],
        statusMessage: cleanupFailed
          ? 'Could not roll back the provider configuration. Check ~/.cosmew/config.toml before retrying.'
          : describeProviderError(client, error, provider.id),
      });
    }
  };

  const startEditCustom = (provider: Provider) => {
    customKeyRef.current = '';
    const existingAccount = client.listAccounts().find(a => a.providerId === provider.id && a.status !== 'logged-out');
    const authChoice: CustomAuthChoice =
      provider.auth === 'none'
        ? 'none'
        : provider.envKey || existingAccount?.credential.kind === 'env'
          ? 'env'
          : 'api-key';
    const protocol: CustomProtocol =
      provider.protocol === 'responses' || provider.protocol === 'anthropic' ? provider.protocol : 'chat';
    pushStep('custom-name', {
      custom: {
        editingId: provider.id,
        name: provider.name,
        id: provider.id,
        baseURL: provider.baseURL,
        protocol,
        authChoice,
        envKey: provider.envKey ?? (existingAccount?.credential.kind === 'env' ? existingAccount.credential.name : ''),
        models: [...(provider.models ?? [])],
        fetchedModels: [],
      },
    });
  };

  const activate = (id: string) =>
    execute(async signal => {
      const st = state();
      if (st.step === 'provider') {
        if (id === '__skip-onboarding' && onOnboardingDone) {
          onOnboardingDone();
          return;
        }
        if (id === '__custom') {
          customKeyRef.current = '';
          pushStep('custom-name', {
            custom: createEmptyCustomDraft(),
            providerId: undefined,
            providerLabel: undefined,
            accountId: undefined,
          });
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
          if (existing) startEditCustom(existing);
          return;
        }
        if (id === '__remove-custom') {
          pushStep('confirm-remove-provider');
          return;
        }
        const integration = integrationFor(st.providerId);
        const method = integration?.methods.find(m => m.id === id);
        if (!method) return;
        if (method.available === false) {
          task.setMessage(method.diagnostic ?? 'Authentication unavailable.');
          return;
        }
        const providerId = method.providerId ?? st.providerId!;
        const nextState: ConnectProviderState = {
          ...st,
          providerId,
          method: method.id,
          aliasDraft: st.accountId
            ? client.listAccounts().find(a => a.id === st.accountId)!.alias
            : aliasFor(providerId),
        };
        setState(nextState);
        if (method.id === 'oauth-browser' || method.id === 'openrouter-oauth') {
          pushStep('busy', {statusMessage: 'Opening browser sign-in… Esc cancels.'});
          const challenge = await client.beginProviderAuth(providerId, method.id, signal);
          if (signal.aborted || !live.current) {
            await client.cancelProviderAuth(challenge.id);
            return;
          }
          challengeRef.current = challenge;
          setState(s => ({
            ...nextState,
            history: s.history,
            step: 'oauth',
            authChallenge: challenge,
            statusMessage: undefined,
          }));
          if (challenge.autoComplete) await authenticate(nextState, '', signal, challenge);
        } else if (method.id === 'none') {
          await authenticate(nextState, '', signal);
        } else if (method.id === 'env') {
          const provider =
            client.listProviders().find(p => p.id === providerId) ??
            client.listProviderPresets().find(p => p.id === providerId);
          pushStep('env', {
            providerId,
            method: method.id,
            aliasDraft: nextState.aliasDraft,
            draft: integration?.modelsDev?.env[0] ?? defaultEnvKeyForProvider(providerId, provider),
          });
        } else {
          pushStep('secret', {
            providerId,
            method: method.id,
            aliasDraft: nextState.aliasDraft,
          });
        }
      } else if (st.step === 'custom-protocol') {
        pushStep('custom-auth', {
          custom: {...st.custom, protocol: id as CustomProtocol},
        });
      } else if (st.step === 'custom-auth') {
        const authChoice = id as CustomAuthChoice;
        const custom = {...st.custom, authChoice};
        if (authChoice === 'api-key') pushStep('custom-api-key', {custom});
        else if (authChoice === 'env') pushStep('custom-env', {custom, draft: custom.envKey});
        else {
          customKeyRef.current = '';
          pushStep('custom-models-mode', {custom});
        }
      } else if (st.step === 'custom-models-mode') {
        if (id === 'manual') {
          pushStep('custom-models-manual', {
            draft: st.custom.models.join(', '),
          });
          return;
        }
        pushStep('busy', {statusMessage: `Fetching GET ${st.custom.baseURL}/models (non-billable)… Esc cancels.`});
        try {
          const existingAccount = st.custom.editingId
            ? client.listAccounts().find(a => a.providerId === st.custom.editingId && a.status !== 'logged-out')
            : undefined;
          const fetched = await client.fetchCustomModels(
            {
              baseURL: st.custom.baseURL,
              protocol: st.custom.protocol,
              apiKey: st.custom.authChoice === 'api-key' ? customKeyRef.current || undefined : undefined,
              envKey: st.custom.authChoice === 'env' ? st.custom.envKey || undefined : undefined,
              accountId: st.custom.authChoice === 'api-key' && !customKeyRef.current ? existingAccount?.id : undefined,
            },
            signal,
          );
          if (signal.aborted || !live.current) return;
          const coding = fetched.filter(m => isCodingModel(m));
          const list: ModelInfo[] = coding.length ? coding : fetched;
          if (!list.length) {
            replaceStep('custom-models-manual', {
              custom: {...st.custom, fetchedModels: []},
              statusMessage: 'Endpoint returned no models. Enter model IDs manually.',
            });
            return;
          }
          replaceStep('custom-models-pick', {
            custom: {...st.custom, fetchedModels: list},
            statusMessage: `✓ Found ${list.length} model${list.length === 1 ? '' : 's'} from GET ${st.custom.baseURL}/models`,
          });
        } catch (error) {
          if (signal.aborted || !live.current) return;
          replaceStep('custom-models-mode', {
            history: st.history,
            statusMessage: `${describeProviderError(client, error, st.custom.id)} You can enter model IDs manually.`,
          });
        }
      } else if (st.step === 'custom-models-pick') {
        if (id === '__manual') {
          pushStep('custom-models-manual', {
            draft: st.custom.models.join(', '),
          });
          return;
        }
        const chosen = id === '__all' ? st.custom.fetchedModels.map(m => m.id).slice(0, 500) : [id];
        await saveCustomProvider(st.custom, chosen, 'fetch', signal);
      } else if (st.step === 'confirm-remove-provider') {
        if (id === 'cancel') {
          goBack();
          return;
        }
        const targetId = st.providerId!;
        const targetLabel = st.providerLabel ?? targetId;
        pushStep('busy', {statusMessage: `Removing ${targetLabel}…`});
        await client.removeCustomProvider(targetId);
        if (signal.aborted || !live.current) return;
        onChanged?.();
        replaceStep('provider', {
          history: [],
          providerId: undefined,
          providerLabel: undefined,
          accountId: undefined,
          statusMessage: `Removed custom provider ${targetLabel} and its local credentials.`,
        });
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
      } else if (st.step === 'accounts') {
        const account = client.listAccounts().find(a => a.id === id);
        if (!account) return;
        pushStep(st.logoutOnly ? 'confirm' : 'actions', {
          accountId: id,
          providerId: account.providerId,
          providerLabel: account.alias,
          pendingAction: st.logoutOnly ? 'logout' : undefined,
        });
      } else if (st.step === 'actions') {
        if (id === 'logout' || id === 'remove') pushStep('confirm', {pendingAction: id});
        else if (id === 'rename') pushStep('rename');
        else pushStep('method', {accountId: id === 'add' ? undefined : st.accountId});
      } else if (st.step === 'confirm') {
        if (id === 'cancel') {
          goBack();
          return;
        }
        const wasActive = client.status().activeAccount?.id === st.accountId;
        await client.logoutAccount(st.accountId!, st.pendingAction === 'remove');
        if (signal.aborted || !live.current) return;
        onChanged?.();
        const fallback = wasActive
          ? client
              .listAccounts()
              .find(a => a.id !== st.accountId && a.status !== 'logged-out' && a.status !== 'invalid')
          : undefined;
        if (fallback) {
          pushStep('busy', {statusMessage: 'Selecting another connected account…'});
          try {
            await client.switchAccount(fallback.id, true, undefined, signal);
            if (!signal.aborted && live.current) {
              onChanged?.();
              router.close();
            }
          } catch (error) {
            if (signal.aborted || !live.current) return;
            if (client.cachedModels(fallback.id).length) openModels(fallback.id);
            else
              replaceStep('accounts', {
                accountId: undefined,
                providerId: undefined,
                statusMessage: describeProviderError(client, error, fallback.providerId),
              });
          }
          return;
        }
        replaceStep('accounts', {
          accountId: undefined,
          providerId: undefined,
          statusMessage:
            'Local credential removed. Revoke remote API keys in the provider console; shell environment values remain in your shell.',
        });
      }
    });

  const submit = (value: string) =>
    execute(async signal => {
      const st = state();
      if (st.step === 'secret' || st.step === 'env' || st.step === 'oauth') {
        const trimmed = value.trim();
        if (st.step === 'env' && !ENV_NAME.test(trimmed)) {
          task.setMessage('Enter the environment variable NAME (e.g. OPENAI_API_KEY), not its value.');
          return;
        }
        await authenticate(st, trimmed, signal);
      } else if (st.step === 'custom-name') {
        const name = value.trim();
        if (!name || name.length > 100 || /[\x00-\x1f\x7f]/.test(name)) {
          task.setMessage('Enter a valid display name (1–100 characters).');
          return;
        }
        const suggestedId = st.custom.editingId ? st.custom.id : st.custom.id || slugifyProviderId(name);
        pushStep('custom-id', {
          custom: {...st.custom, name, id: suggestedId},
          draft: suggestedId,
        });
      } else if (st.step === 'custom-id') {
        const id = value.trim();
        if (!PROVIDER_ID.test(id)) {
          task.setMessage('Provider ID must start with a letter/digit and use only letters, digits, ., _, or -.');
          return;
        }
        const isTaken =
          id !== st.custom.editingId &&
          (client.listProviders().some(p => p.id === id) || client.listProviderPresets().some(p => p.id === id));
        if (isTaken) {
          task.setMessage(`Provider ID "${id}" already exists. Choose another slug.`);
          return;
        }
        pushStep('custom-url', {
          custom: {...st.custom, id},
          draft: st.custom.baseURL,
        });
      } else if (st.step === 'custom-url') {
        const checked = validateCustomProviderURL(value);
        if (!checked.ok) {
          task.setMessage(checked.message);
          return;
        }
        const existing = client.listProviders().find(p => p.id === st.custom.editingId);
        if (
          existing &&
          checked.url !== existing.baseURL.replace(/\/$/, '') &&
          client
            .listAccounts()
            .some(a => a.providerId === existing.id && a.status !== 'logged-out' && a.credential.kind !== 'none')
        ) {
          task.setMessage('Sign out of this provider before changing its base URL.');
          return;
        }
        pushStep('custom-protocol', {
          custom: {...st.custom, baseURL: checked.url},
        });
      } else if (st.step === 'custom-api-key') {
        const trimmed = value.trim();
        if (
          !trimmed &&
          !client
            .listAccounts()
            .some(
              a => a.providerId === st.custom.editingId && a.status !== 'logged-out' && a.credential.kind === 'keyring',
            )
        ) {
          task.setMessage(
            'Paste or enter an API key, or press Esc to choose No authentication / Environment variable.',
          );
          return;
        }
        customKeyRef.current = trimmed;
        pushStep('custom-models-mode');
      } else if (st.step === 'custom-env') {
        const envName = value.trim();
        if (!ENV_NAME.test(envName)) {
          task.setMessage('Enter an environment variable NAME (e.g. MY_GATEWAY_API_KEY), not the key value.');
          return;
        }
        pushStep('custom-models-mode', {
          custom: {...st.custom, envKey: envName},
        });
      } else if (st.step === 'custom-models-manual') {
        const parsed = parseManualModelIds(value);
        if (!parsed.ok) {
          task.setMessage(parsed.message);
          return;
        }
        await saveCustomProvider(st.custom, parsed.models, 'manual', signal);
      } else if (st.step === 'rename') {
        await callClient(client, 'renameAccount', st.accountId!, value.trim());
        replaceStep('accounts', {accountId: undefined});
        onChanged?.();
      }
    });

  const choices = createMemo(() => {
    revision();
    const entries = connectionChoices(
      state(),
      integrations(),
      client.listAccounts(),
      client.status().activeAccount?.id,
    );
    if (onOnboardingDone && state().step === 'provider') {
      entries.unshift({
        id: '__skip-onboarding',
        label: 'Skip for now',
        description: 'Connect a provider later with /login',
      });
    }
    return entries;
  });

  const stepTitle = (st: ConnectProviderState): string => {
    switch (st.step) {
      case 'provider':
        return onOnboardingDone ? 'Connect an account' : 'Connect a provider';
      case 'method':
        return st.providerLabel ? `Connect · ${st.providerLabel}` : 'Choose authentication method';
      case 'secret':
        return st.providerLabel ? `${st.providerLabel} · API key` : 'API key';
      case 'env':
        return st.providerLabel ? `${st.providerLabel} · Environment variable` : 'Environment variable';
      case 'oauth':
        return st.providerLabel ? `${st.providerLabel} · OAuth sign-in` : 'OAuth sign-in';
      case 'done':
        return st.providerLabel ? `Connected · ${st.providerLabel}` : 'Connected';
      case 'custom-name':
        return st.custom.editingId ? 'Edit custom provider · Name' : 'Custom provider · Display name';
      case 'custom-id':
        return st.custom.editingId ? 'Edit custom provider · ID' : 'Custom provider · Provider ID';
      case 'custom-url':
        return st.custom.editingId ? 'Edit custom provider · Base URL' : 'Custom provider · Base URL';
      case 'custom-protocol':
        return st.custom.editingId ? 'Edit custom provider · Protocol' : 'Custom provider · Wire protocol';
      case 'custom-auth':
        return st.custom.editingId ? 'Edit custom provider · Auth' : 'Custom provider · Authentication';
      case 'custom-api-key':
        return st.custom.editingId ? 'Edit custom provider · API key' : 'Custom provider · API key';
      case 'custom-env':
        return st.custom.editingId ? 'Edit custom provider · Env var' : 'Custom provider · Environment variable';
      case 'custom-models-mode':
        return 'Custom provider · Models';
      case 'custom-models-pick':
        return 'Custom provider · Select models';
      case 'custom-models-manual':
        return 'Custom provider · Manual model IDs';
      case 'confirm-remove-provider':
        return 'Remove custom provider';
      case 'accounts':
        return 'Connected accounts';
      case 'actions':
        return st.providerLabel ? `Account · ${st.providerLabel}` : 'Manage account';
      case 'rename':
        return 'Rename account';
      case 'confirm':
        return st.pendingAction === 'remove' ? 'Remove account' : 'Sign out';
      default:
        return `Connect · ${st.step}`;
    }
  };

  const entryLabel = (st: ConnectProviderState): string => {
    switch (st.step) {
      case 'secret':
        return 'API key (OS keyring)';
      case 'env':
        return 'Environment variable';
      case 'oauth':
        return 'Authorization code';
      case 'custom-name':
        return 'Display name';
      case 'custom-id':
        return 'Provider ID (slug)';
      case 'custom-url':
        return 'Base URL';
      case 'custom-api-key':
        return st.custom.editingId ? 'API key (leave blank to keep existing)' : 'API key (OS keyring)';
      case 'custom-env':
        return 'Environment variable';
      case 'custom-models-manual':
        return 'Model IDs (comma-separated)';
      case 'rename':
        return 'Account alias';
      default:
        return st.step;
    }
  };

  const message = () => task.message() || state().statusMessage;
  const challenge = () => state().authChallenge;
  const hintFor = (step: ConnectStep) => {
    if (props.onboardingStep) return false as const;
    if (step === 'provider' && onCancel) return 'Type to search · ↑/↓ move · Enter select · Esc back';
    return STEP_HINTS[step];
  };

  const info = () => {
    const st = state();
    const integration = ['method', 'secret', 'env'].includes(st.step) ? integrationFor(st.providerId) : undefined;
    const catalog = integration?.modelsDev;
    return (
      <>
        {catalog && integration ? (
          <>
            <TextLine>{`Your key is sent only to ${integration.provider.baseURL}`}</TextLine>
            {catalog.env.length ? (
              <TextLine>{`or use ${catalog.env.map(name => `$${name}`).join(' or ')}`}</TextLine>
            ) : null}
          </>
        ) : null}
        {st.verificationSummary && st.step === 'done' ? (
          <TextLine color={theme.color('success')}>{st.verificationSummary}</TextLine>
        ) : null}
        {challenge() ? (
          <>
            <TextLine>{challenge()!.authorizationURL}</TextLine>
            {challenge()!.userCode ? <TextLine>{`Code: ${challenge()!.userCode}`}</TextLine> : null}
          </>
        ) : null}
        {st.step === 'confirm-remove-provider' ? (
          <TextLine>{`Deletes [model_providers.${st.providerId}] from ~/.cosmew/config.toml and removes its local credentials.`}</TextLine>
        ) : null}
        {st.step === 'confirm' ? (
          <TextLine>Local credentials will be deleted; you will need to sign in again.</TextLine>
        ) : null}
      </>
    );
  };

  const renderView = () => {
    const st = state();
    if (st.step === 'custom-models-pick') {
      const models = st.custom.fetchedModels;
      return (
        <PickerDialog
          title={stepTitle(st)}
          {...props}
          {...onboardingPicker}
          filterable
          showSearch
          placeholder="Search fetched models"
          hint={hintFor('custom-models-pick')}
          message={message()}
          onCancel={goBack}
          items={[
            {
              id: '__all',
              label: `Use all ${models.length} fetched models`,
              description: 'Save full list and select the first model',
              group: 'Quick save',
            },
            ...models.map(model => ({
              id: model.id,
              label: model.id,
              description: modelLimitsLabel(model) || model.name,
              keywords: `${model.id} ${model.name}`,
              group: 'Fetched models',
            })),
            {
              id: '__manual',
              label: 'Enter model IDs manually',
              group: 'Other',
            },
          ]}
          onSelect={item => {
            if (!task.busy()) activate(item.id);
          }}
        />
      );
    }

    if (st.step === 'busy') {
      return (
        <Dialog title="Connecting" {...props} step={props.onboardingStep} message={message()}>
          {info()}
          <KeyHint keys="Esc" label="cancel" />
        </Dialog>
      );
    }

    if (choices().length || st.step === 'accounts') {
      const searchable = st.step === 'provider' || st.step === 'accounts';
      const showCatalogCounts = st.step === 'provider' && integrations().some(i => i.modelsDev);
      return (
        <PickerDialog
          title={stepTitle(st)}
          {...props}
          {...onboardingPicker}
          visibleRows={
            showCatalogCounts && terminal().rows < 18
              ? Math.min(onboardingPicker.visibleRows ?? 8, Math.max(1, terminal().rows - 12))
              : onboardingPicker.visibleRows
          }
          filterable={searchable}
          showSearch={st.step === 'provider'}
          keepDescriptions={showCatalogCounts}
          placeholder={st.step === 'provider' ? 'Search providers' : 'Search accounts'}
          hint={hintFor(st.step)}
          message={message()}
          items={choices()}
          initialItem={
            st.step === 'custom-protocol'
              ? st.custom.protocol
              : st.step === 'custom-auth'
                ? st.custom.authChoice
                : undefined
          }
          onCancel={goBack}
          onSelect={item => {
            if (!task.busy()) activate(item.id);
          }}
        >
          {info()}
        </PickerDialog>
      );
    }

    const isSecretStep = st.step === 'secret' || st.step === 'custom-api-key' || st.step === 'oauth';
    const initialValue =
      st.step === 'env'
        ? st.draft
        : st.step === 'custom-name'
          ? st.custom.name
          : st.step === 'custom-id'
            ? st.draft || st.custom.id
            : st.step === 'custom-url'
              ? st.draft || st.custom.baseURL
              : st.step === 'custom-env'
                ? st.draft || st.custom.envKey
                : st.step === 'custom-models-manual'
                  ? st.draft || st.custom.models.join(', ')
                  : '';

    return (
      <Dialog title={stepTitle(st)} {...props} step={props.onboardingStep} message={message()}>
        {info()}
        <TextEntry
          label={entryLabel(st)}
          initialValue={initialValue}
          hidden={isSecretStep}
          revealLast={st.step === 'secret' || st.step === 'custom-api-key' ? 4 : 0}
          stripWhitespace={
            isSecretStep ||
            st.step === 'env' ||
            st.step === 'custom-env' ||
            st.step === 'custom-url' ||
            st.step === 'custom-id'
          }
          maxLength={isSecretStep ? 8192 : 2048}
          allowEmpty={st.step === 'custom-api-key' && Boolean(st.custom.editingId)}
          hint={STEP_HINTS[st.step]}
          readClipboard={props.readClipboard}
          onCancel={goBack}
          onSubmit={submit}
        />
      </Dialog>
    );
  };

  return (
    <Show when={`${state().step}:${state().providerId ?? ''}:${state().custom.editingId ?? ''}`} keyed>
      {_ => renderView()}
    </Show>
  );
}
