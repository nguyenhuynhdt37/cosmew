/** @jsxImportSource @opentui/solid */
import type {Integration, ProviderAuthChallenge} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {Show, type JSX} from 'solid-js';
import {callClient} from '../../hooks/client-call';
import {useTheme} from '../../contexts/theme';
import {useTerminalSize} from '../../contexts/terminal-size';
import {KeyHint, TextLine, type PickerItem} from '../../ui';
import {Dialog, PickerDialog, TextEntry, type DialogProps} from '../picker';
import {defaultEnvKeyForProvider, describeProviderError} from '../../../core/features/connect/logic';
import type {ConnectProviderState, ConnectStep} from '../../../core/features/connect/types';
import {customEntryLabel, customInitialValue, CustomModelsPickView, customStepTitle} from './custom-provider-wizard';

export const STEP_HINTS: Partial<Record<ConnectStep, string>> = {
  provider: 'Type to search · ↑/↓ move · Enter select · Ctrl+A accounts · Esc close',
  method: '↑/↓ move · Enter select · Esc back',
  secret: 'Paste key (Cmd+V / Ctrl+V) · Enter save to keyring · Esc back',
  env: 'Enter variable name (e.g. OPENAI_API_KEY) · Enter save · Esc back',
  oauth: 'Complete sign-in in browser · Ctrl+Y copy URL · Enter submit · Esc cancel',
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

export function connectStepTitle(st: ConnectProviderState, onOnboardingDone?: () => void): string {
  const custom = customStepTitle(st);
  if (custom) return custom;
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
}

export function connectEntryLabel(st: ConnectProviderState): string {
  const custom = customEntryLabel(st);
  if (custom) return custom;
  switch (st.step) {
    case 'secret':
      return 'API key (OS keyring)';
    case 'env':
      return 'Environment variable';
    case 'oauth':
      return 'Authorization code';
    case 'rename':
      return 'Account alias';
    default:
      return st.step;
  }
}

export interface AuthFlowContext {
  client: CosmewClient;
  challengeRef: {current: ProviderAuthChallenge | null};
  live: {current: boolean};
  getState: () => ConnectProviderState;
  setState: (next: ConnectProviderState) => void;
  getHistory: () => ConnectStep[];
  replaceStepOnly: (step: ConnectStep) => void;
  pushStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  replaceStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  setTaskMessage: (message: string) => void;
  integrationFor: (id?: string) => Integration | undefined;
  aliasFor: (providerId: string) => string;
  onChanged?: () => void;
  onOnboardingDone?: () => void;
  onConnected?: (accountId: string, modelId?: string) => void;
  pendingModelId?: string;
  hasOnOpenModels: boolean;
  openModels: (id?: string) => void;
  closeDialog: () => void;
  goBack: () => void;
}

export async function authenticateAccount(
  ctx: AuthFlowContext,
  s: ConnectProviderState,
  secret: string,
  signal: AbortSignal,
  challenge = s.authChallenge,
): Promise<void> {
  const provider =
    ctx.client.listProviders().find(p => p.id === s.providerId) ??
    ctx.client.listProviderPresets().find(p => p.id === s.providerId) ??
    ctx.integrationFor(s.providerId)?.provider;
  // Reuse existing non-billable checks only (never trigger a billable generation probe during /login).
  const shouldValidate = provider?.catalog !== 'manual';
  const trimmed = secret.trim();
  ctx.pushStep('busy', {
    draft: s.method === 'env' ? trimmed : '',
    statusMessage: shouldValidate ? 'Verifying connection (non-billable)… Esc cancels.' : 'Saving credential…',
    authChallenge: challenge,
  });
  try {
    const account = await ctx.client.connectAccount(
      {
        providerId: s.providerId!,
        alias: s.aliasDraft || ctx.aliasFor(s.providerId!),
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
        activate: !ctx.onConnected,
        validate: shouldValidate ? 'non-billable' : false,
      },
      signal,
    );
    ctx.challengeRef.current = null;
    if (signal.aborted || !ctx.live.current) return;
    ctx.onChanged?.();
    if (ctx.onOnboardingDone) {
      ctx.onOnboardingDone();
      return;
    }
    if (ctx.onConnected) {
      ctx.onConnected(account.id, ctx.pendingModelId);
      return;
    }
    const modelsCount = ctx.client.cachedModels(account.id).length;
    const summary = shouldValidate
      ? `✓ Checked ${s.providerLabel ?? s.providerId} (${modelsCount} model${modelsCount === 1 ? '' : 's'})`
      : `✓ Saved ${s.providerLabel ?? s.providerId}`;
    ctx.replaceStep('done', {
      history: ['provider'],
      connectedAccountId: account.id,
      verificationSummary: summary,
      statusMessage: undefined,
    });
  } catch (error) {
    if (challenge) await ctx.client.cancelProviderAuth(challenge.id).catch(() => {});
    ctx.challengeRef.current = null;
    if (signal.aborted || !ctx.live.current) return;
    const returnStep: ConnectStep = s.method === 'api-key' ? 'secret' : s.method === 'env' ? 'env' : 'method';
    ctx.replaceStep(returnStep, {
      history: ctx.getState().history.filter(step => step !== returnStep && step !== 'busy'),
      draft: returnStep === 'env' ? trimmed : '',
      authChallenge: undefined,
      statusMessage: describeProviderError(ctx.client, error, s.providerId),
    });
  }
}

export async function activateAuthMethod(
  ctx: AuthFlowContext,
  st: ConnectProviderState,
  id: string,
  signal: AbortSignal,
): Promise<void> {
  const integration = ctx.integrationFor(st.providerId);
  const method = integration?.methods.find(m => m.id === id);
  if (!method) return;
  if (method.available === false) {
    ctx.setTaskMessage(method.diagnostic ?? 'Authentication unavailable.');
    return;
  }
  const providerId = method.providerId ?? st.providerId!;
  const nextState: ConnectProviderState = {
    ...st,
    providerId,
    method: method.id,
    aliasDraft: st.accountId
      ? ctx.client.listAccounts().find(a => a.id === st.accountId)!.alias
      : ctx.aliasFor(providerId),
  };
  ctx.setState(nextState);
  if (method.id === 'oauth-browser' || method.id === 'openrouter-oauth') {
    ctx.pushStep('busy', {statusMessage: 'Opening browser sign-in… Esc cancels.'});
    const challenge = await ctx.client.beginProviderAuth(providerId, method.id, signal);
    if (signal.aborted || !ctx.live.current) {
      await ctx.client.cancelProviderAuth(challenge.id);
      return;
    }
    ctx.challengeRef.current = challenge;
    ctx.replaceStepOnly('oauth');
    ctx.setState({
      ...nextState,
      history: ctx.getHistory(),
      step: 'oauth',
      authChallenge: challenge,
      statusMessage: undefined,
    });
    if (challenge.autoComplete) await authenticateAccount(ctx, nextState, '', signal, challenge);
  } else if (method.id === 'none') {
    await authenticateAccount(ctx, nextState, '', signal);
  } else if (method.id === 'env') {
    const provider =
      ctx.client.listProviders().find(p => p.id === providerId) ??
      ctx.client.listProviderPresets().find(p => p.id === providerId);
    ctx.pushStep('env', {
      providerId,
      method: method.id,
      aliasDraft: nextState.aliasDraft,
      draft: integration?.modelsDev?.env[0] ?? defaultEnvKeyForProvider(providerId, provider),
    });
  } else {
    ctx.pushStep('secret', {
      providerId,
      method: method.id,
      aliasDraft: nextState.aliasDraft,
    });
  }
}

export async function activateAccountManagementStep(
  ctx: AuthFlowContext,
  st: ConnectProviderState,
  id: string,
  signal: AbortSignal,
): Promise<boolean> {
  if (st.step === 'accounts') {
    const account = ctx.client.listAccounts().find(a => a.id === id);
    if (!account) return true;
    ctx.pushStep(st.logoutOnly ? 'confirm' : 'actions', {
      accountId: id,
      providerId: account.providerId,
      providerLabel: account.alias,
      pendingAction: st.logoutOnly ? 'logout' : undefined,
    });
    return true;
  }
  if (st.step === 'actions') {
    if (id === 'use') {
      if (ctx.hasOnOpenModels) {
        ctx.openModels(st.accountId);
      } else {
        if (ctx.client.status().activeAccount?.id !== st.accountId) {
          await callClient(ctx.client, 'useAccount', st.accountId!);
        }
        ctx.onChanged?.();
        ctx.closeDialog();
      }
    } else if (id === 'logout' || id === 'remove') {
      ctx.pushStep('confirm', {pendingAction: id});
    } else if (id === 'rename') {
      const account = ctx.client.listAccounts().find(a => a.id === st.accountId);
      ctx.pushStep('rename', {draft: account?.alias ?? ''});
    } else {
      ctx.pushStep('method', {accountId: id === 'add' ? undefined : st.accountId});
    }
    return true;
  }
  if (st.step === 'confirm') {
    if (id === 'cancel') {
      ctx.goBack();
      return true;
    }
    const wasActive = ctx.client.status().activeAccount?.id === st.accountId;
    await ctx.client.logoutAccount(st.accountId!, st.pendingAction === 'remove');
    if (signal.aborted || !ctx.live.current) return true;
    ctx.onChanged?.();
    const fallback = wasActive
      ? ctx.client
          .listAccounts()
          .find(a => a.id !== st.accountId && a.status !== 'logged-out' && a.status !== 'invalid')
      : undefined;
    if (fallback) {
      ctx.pushStep('busy', {statusMessage: 'Selecting another connected account…'});
      try {
        await ctx.client.switchAccount(fallback.id, true, undefined, signal);
        if (!signal.aborted && ctx.live.current) {
          ctx.onChanged?.();
          ctx.closeDialog();
        }
      } catch (error) {
        if (signal.aborted || !ctx.live.current) return true;
        if (ctx.client.cachedModels(fallback.id).length) ctx.openModels(fallback.id);
        else
          ctx.replaceStep('accounts', {
            accountId: undefined,
            providerId: undefined,
            statusMessage: describeProviderError(ctx.client, error, fallback.providerId),
          });
      }
      return true;
    }
    ctx.replaceStep('accounts', {
      accountId: undefined,
      providerId: undefined,
      statusMessage:
        'Local credential removed. Revoke remote API keys in the provider console; shell environment values remain in your shell.',
    });
    return true;
  }
  return false;
}

export function ConnectStepInfo(props: {
  state: ConnectProviderState;
  integration: Integration | undefined;
}): JSX.Element {
  const theme = useTheme();
  const st = () => props.state;
  const catalog = () => props.integration?.modelsDev;
  const challenge = () => st().authChallenge;

  return (
    <>
      {catalog() && props.integration ? (
        <>
          <TextLine>{`Your key is sent only to ${props.integration.provider.baseURL}`}</TextLine>
          {catalog()!.env.length ? (
            <TextLine>{`or use ${catalog()!
              .env.map(name => `$${name}`)
              .join(' or ')}`}</TextLine>
          ) : null}
        </>
      ) : null}
      {st().verificationSummary && st().step === 'done' ? (
        <TextLine color={theme.color('success')}>{st().verificationSummary!}</TextLine>
      ) : null}
      {challenge() ? (
        <>
          <TextLine>{challenge()!.authorizationURL}</TextLine>
          {challenge()!.userCode ? <TextLine>{`Code: ${challenge()!.userCode}`}</TextLine> : null}
        </>
      ) : null}
      {st().step === 'confirm-remove-provider' ? (
        <TextLine>{`Deletes [model_providers.${st().providerId}] from ~/.cosmew/config.toml and removes its local credentials.`}</TextLine>
      ) : null}
      {st().step === 'confirm' ? (
        <TextLine>Local credentials will be deleted; you will need to sign in again.</TextLine>
      ) : null}
    </>
  );
}

export function ConnectDialogView(props: {
  state: ConnectProviderState;
  dialogProps: DialogProps & {onCancel?: () => void};
  onboardingStep?: string;
  onOnboardingDone?: () => void;
  integrations: readonly Integration[];
  integrationFor: (id?: string) => Integration | undefined;
  choices: readonly PickerItem[];
  message: string | undefined;
  hintFor: (step: ConnectStep) => string | false | undefined;
  readClipboard?: () => Promise<string | undefined>;
  validateInput?: (value: string) => string | undefined;
  busy: boolean;
  onCancel: () => void;
  onActivate: (id: string) => void;
  onSubmit: (value: string) => void;
}) {
  const terminal = useTerminalSize();
  const st = props.state;
  const onboardingBack =
    Boolean(props.dialogProps.onCancel) || Boolean(props.onboardingStep?.includes('Step ')) || st.step !== 'provider';
  const onboardingPicker = {
    get step() {
      return props.onboardingStep;
    },
    get visibleRows() {
      return props.dialogProps.visibleRows ?? (props.onboardingStep && terminal().rows < 24 ? 5 : undefined);
    },
    get footer() {
      return props.onboardingStep ? (
        <KeyHint keys="Enter" label={onboardingBack ? 'to select · Esc back' : 'to select · Esc to close'} essential />
      ) : undefined;
    },
  };
  const info = () => {
    const integration = ['method', 'secret', 'env'].includes(st.step) ? props.integrationFor(st.providerId) : undefined;
    return <ConnectStepInfo state={st} integration={integration} />;
  };

  if (st.step === 'custom-models-pick') {
    return (
      <CustomModelsPickView
        title={connectStepTitle(st, props.onOnboardingDone)}
        dialogProps={props.dialogProps}
        onboardingStep={onboardingPicker.step}
        visibleRows={onboardingPicker.visibleRows}
        footer={onboardingPicker.footer}
        hint={props.hintFor('custom-models-pick')}
        message={props.message}
        models={st.custom.fetchedModels}
        onCancel={props.onCancel}
        onSelectId={id => {
          if (!props.busy) props.onActivate(id);
        }}
      />
    );
  }

  if (st.step === 'busy') {
    return (
      <Dialog title="Connecting" {...props.dialogProps} step={props.onboardingStep} message={props.message}>
        {info()}
        <Show when={st.authChallenge?.authorizationURL} fallback={<KeyHint keys="Esc" label="cancel" />}>
          <KeyHint keys="c / Ctrl+Y" label="copy URL · Esc cancel" />
        </Show>
      </Dialog>
    );
  }

  if (props.choices.length || st.step === 'accounts') {
    const searchable = st.step === 'provider' || st.step === 'accounts';
    const showCatalogCounts = st.step === 'provider' && props.integrations.some(i => i.modelsDev);
    return (
      <PickerDialog
        title={connectStepTitle(st, props.onOnboardingDone)}
        {...props.dialogProps}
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
        hint={props.hintFor(st.step)}
        message={props.message}
        items={props.choices}
        rememberSelection={st.step === 'confirm' || st.step === 'confirm-remove-provider' ? false : undefined}
        initialItem={
          st.step === 'confirm' || st.step === 'confirm-remove-provider'
            ? 'cancel'
            : st.step === 'custom-protocol'
              ? st.custom.protocol
              : st.step === 'custom-auth'
                ? st.custom.authChoice
                : undefined
        }
        onCancel={props.onCancel}
        onSelect={item => {
          if (!props.busy) props.onActivate(item.id);
        }}
      >
        {info()}
      </PickerDialog>
    );
  }

  const isSecretStep = st.step === 'secret' || st.step === 'custom-api-key' || st.step === 'oauth';
  const initialValue = st.step === 'env' || st.step === 'rename' ? st.draft : (customInitialValue(st) ?? '');

  return (
    <Dialog
      title={connectStepTitle(st, props.onOnboardingDone)}
      {...props.dialogProps}
      step={props.onboardingStep}
      message={props.message}
    >
      {info()}
      <TextEntry
        label={connectEntryLabel(st)}
        initialValue={initialValue}
        clearOnSubmit={false}
        validate={props.validateInput}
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
        onCancel={props.onCancel}
        onSubmit={props.onSubmit}
      />
    </Dialog>
  );
}
