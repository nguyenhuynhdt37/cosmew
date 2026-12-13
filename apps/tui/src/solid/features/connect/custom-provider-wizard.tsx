/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {CosmewError, isCodingModel, providerSchema, type ModelInfo, type Provider} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {createMemo, createSignal, For, Show, type JSX} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiText} from '../../contexts/ui-language';
import {
  Box,
  BreadcrumbBar,
  ListPicker,
  MasterDetailPane,
  Text,
  TextLine,
  canSplitMasterDetail,
  safeText,
  useDialogRows,
  useUiTheme,
  wrapText,
  type PickerItem,
} from '../../ui';
import {Dialog, PickerDialog, useDialogSize, type DialogProps} from '../picker';
import {modelLimitsLabel} from '../../../core/features/models/logic';
import {
  describeProviderError,
  parseManualModelIds,
  slugifyProviderId,
  validateCustomDisplayName,
  validateCustomProviderId,
  validateCustomProviderURL,
  validateEnvVarName,
} from '../../../core/features/connect/logic';
import type {
  ConnectProviderState,
  ConnectStep,
  CustomAuthChoice,
  CustomProtocol,
} from '../../../core/features/connect/types';

export interface CustomWizardContext {
  client: CosmewClient;
  customKeyRef: {current: string};
  live: {current: boolean};
  getState: () => ConnectProviderState;
  pushStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  replaceStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  popBusyStep: (fallbackStep: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  setTaskMessage: (message: string) => void;
  aliasFor: (providerId: string) => string;
  onChanged?: () => void;
  onOnboardingDone?: () => void;
  onConnected?: (accountId: string, modelId?: string) => void;
  pendingModelId?: string;
}

const CUSTOM_STEP_LABELS: Partial<Record<ConnectStep, {en: string; vi: string; edit?: string}>> = {
  'custom-name': {en: 'Display name', vi: 'Tên hiển thị', edit: 'Name'},
  'custom-id': {en: 'Provider ID', vi: 'ID', edit: 'ID'},
  'custom-url': {en: 'Base URL', vi: 'URL gốc', edit: 'Base URL'},
  'custom-protocol': {en: 'Wire protocol', vi: 'Giao thức', edit: 'Protocol'},
  'custom-auth': {en: 'Authentication', vi: 'Xác thực', edit: 'Auth'},
  'custom-api-key': {en: 'API key', vi: 'Khóa API', edit: 'API key'},
  'custom-env': {en: 'Environment variable', vi: 'Biến môi trường', edit: 'Env var'},
  'custom-models-mode': {en: 'Models', vi: 'Mô hình'},
  'custom-models-pick': {en: 'Select models', vi: 'Chọn mô hình'},
  'custom-models-manual': {en: 'Manual model IDs', vi: 'Nhập ID mô hình'},
};

export function customStepTitle(st: ConnectProviderState, vi = false): string | undefined {
  if (st.step === 'confirm-remove-provider') return vi ? 'Xóa nhà cung cấp tùy chỉnh' : 'Remove custom provider';
  const label = CUSTOM_STEP_LABELS[st.step];
  if (!label) return undefined;
  if (st.custom.editingId && label.edit) {
    return vi ? `Sửa nhà cung cấp tùy chỉnh · ${label.vi}` : `Edit custom provider · ${label.edit}`;
  }
  return vi ? `Nhà cung cấp tùy chỉnh · ${label.vi}` : `Custom provider · ${label.en}`;
}

export function customEntryLabel(st: ConnectProviderState, vi = false): string | undefined {
  switch (st.step) {
    case 'custom-name':
      return vi ? 'Tên hiển thị' : 'Display name';
    case 'custom-id':
      return vi ? 'ID nhà cung cấp' : 'Provider ID (slug)';
    case 'custom-url':
      return vi ? 'URL gốc' : 'Base URL';
    case 'custom-api-key':
      return st.custom.editingId
        ? vi
          ? 'Khóa API (để trống để giữ khóa hiện tại)'
          : 'API key (leave blank to keep existing)'
        : vi
          ? 'Khóa API (kho khóa hệ điều hành)'
          : 'API key (OS keyring)';
    case 'custom-env':
      return vi ? 'Biến môi trường' : 'Environment variable';
    case 'custom-models-manual':
      return vi ? 'ID mô hình (cách nhau bằng dấu phẩy)' : 'Model IDs (comma-separated)';
    default:
      return undefined;
  }
}

export function customInitialValue(st: ConnectProviderState): string | undefined {
  switch (st.step) {
    case 'custom-name':
      return st.draft || st.custom.name;
    case 'custom-id':
      return st.draft || st.custom.id;
    case 'custom-url':
      return st.draft || st.custom.baseURL;
    case 'custom-env':
      return st.draft || st.custom.envKey;
    case 'custom-models-manual':
      return st.draft || st.custom.models.join(', ');
    default:
      return undefined;
  }
}

export function validateCustomStepInput(
  client: CosmewClient,
  st: ConnectProviderState,
  value: string,
): string | undefined {
  switch (st.step) {
    case 'custom-name':
      return validateCustomDisplayName(value);
    case 'custom-id': {
      const takenIds = [...client.listProviders().map(p => p.id), ...client.listProviderPresets().map(p => p.id)];
      return validateCustomProviderId(value, st.custom.editingId, takenIds);
    }
    case 'custom-url': {
      const checked = validateCustomProviderURL(value);
      if (!checked.ok) return checked.message;
      const existing = client.listProviders().find(p => p.id === st.custom.editingId);
      if (
        existing &&
        checked.url !== existing.baseURL.replace(/\/$/, '') &&
        client
          .listAccounts()
          .some(a => a.providerId === existing.id && a.status !== 'logged-out' && a.credential.kind !== 'none')
      ) {
        return 'Sign out of this provider before changing its base URL.';
      }
      return undefined;
    }
    case 'custom-api-key': {
      const trimmed = value.trim();
      const hasExistingKeyring = client
        .listAccounts()
        .some(
          a => a.providerId === st.custom.editingId && a.status !== 'logged-out' && a.credential.kind === 'keyring',
        );
      if (!trimmed && !hasExistingKeyring) {
        return 'Paste or enter an API key, or press Esc to choose No authentication / Environment variable.';
      }
      return undefined;
    }
    case 'custom-env':
      return validateEnvVarName(value, true);
    case 'custom-models-manual': {
      const parsed = parseManualModelIds(value);
      return parsed.ok ? undefined : parsed.message;
    }
    default:
      return undefined;
  }
}

export function startEditCustomProvider(ctx: CustomWizardContext, provider: Provider): void {
  ctx.customKeyRef.current = '';
  const existingAccount = ctx.client
    .listAccounts()
    .find(a => a.providerId === provider.id && a.status !== 'logged-out');
  const authChoice: CustomAuthChoice =
    provider.auth === 'none'
      ? 'none'
      : provider.envKey || existingAccount?.credential.kind === 'env'
        ? 'env'
        : 'api-key';
  const protocol: CustomProtocol =
    provider.protocol === 'responses' || provider.protocol === 'anthropic' ? provider.protocol : 'chat';
  ctx.pushStep('custom-name', {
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
}

export async function saveCustomProvider(
  ctx: CustomWizardContext,
  draft: ConnectProviderState['custom'],
  chosenModels: string[],
  modelsSource: 'fetch' | 'manual',
  signal: AbortSignal,
  sourceStep: 'custom-models-pick' | 'custom-models-manual' = modelsSource === 'manual'
    ? 'custom-models-manual'
    : 'custom-models-pick',
  rawManualDraft?: string,
): Promise<void> {
  const validatedUrl = validateCustomProviderURL(draft.baseURL);
  if (!validatedUrl.ok) {
    ctx.setTaskMessage(validatedUrl.message);
    return;
  }
  const editing = Boolean(draft.editingId);
  const previous = ctx.client.listProviders().find(p => p.id === draft.editingId);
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
  const key = ctx.customKeyRef.current;
  if (key && JSON.stringify(provider).includes(JSON.stringify(key).slice(1, -1))) {
    ctx.setTaskMessage('Remove the API key from the provider fields and enter it only in the API key field.');
    return;
  }

  const problem = await callClient(ctx.client, 'validateCustomProvider', provider);
  if (problem) {
    ctx.setTaskMessage(`Provider configuration rejected: ${problem}`);
    return;
  }

  const savedDraft: ConnectProviderState['custom'] = {...draft, models: chosenModels};
  const preservedManualDraft = rawManualDraft ?? chosenModels.join(', ');
  ctx.pushStep('busy', {
    custom: savedDraft,
    draft: modelsSource === 'manual' ? preservedManualDraft : '',
    statusMessage: 'Saving custom provider to ~/.cosmew/config.toml…',
  });
  let wroteProvider = false;
  try {
    if (editing) {
      await callClient(ctx.client, 'updateProvider', draft.editingId!, provider);
    } else {
      await callClient(ctx.client, 'addProvider', provider);
    }
    wroteProvider = true;

    if (signal.aborted) throw new CosmewError('CANCELLED');

    const secret = ctx.customKeyRef.current.trim();
    const existingAccount = ctx.client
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
        throw new CosmewError('AUTH');
      }
      connectedAccount = await ctx.client.connectAccount(
        {
          providerId: provider.id,
          alias: existingAccount?.alias ?? ctx.aliasFor(provider.id),
          credential:
            draft.authChoice === 'none'
              ? {kind: 'none'}
              : draft.authChoice === 'env'
                ? {kind: 'env', name: draft.envKey}
                : {kind: 'keyring', key: crypto.randomUUID()},
          secret: draft.authChoice === 'api-key' ? secret : undefined,
          reauthenticateAccountId: existingAccount?.id,
          activate: !ctx.onConnected,
          // Models were either fetched via non-billable GET /models or entered manually; never run a billable probe here.
          validate: false,
        },
        signal,
      );
    }

    ctx.customKeyRef.current = '';
    if (signal.aborted || !ctx.live.current) return;
    ctx.onChanged?.();
    if (ctx.onOnboardingDone) {
      ctx.onOnboardingDone();
      return;
    }
    if (ctx.onConnected && connectedAccount) {
      ctx.onConnected(connectedAccount.id, chosenModels[0] ?? ctx.pendingModelId);
      return;
    }
    const count = chosenModels.length;
    const summary =
      modelsSource === 'fetch'
        ? `✓ Saved ${provider.name} · GET /models succeeded · ${count} saved`
        : `✓ Saved ${provider.name} · ${count} manual model${count === 1 ? '' : 's'}`;
    ctx.replaceStep('done', {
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
        if (previous) await callClient(ctx.client, 'updateProvider', provider.id, previous);
        else await ctx.client.removeCustomProvider(provider.id);
      } catch {
        cleanupFailed = true;
      }
    }
    if (signal.aborted || !ctx.live.current) return;
    ctx.popBusyStep(sourceStep, {
      custom: savedDraft,
      draft: modelsSource === 'manual' ? preservedManualDraft : '',
      statusMessage: cleanupFailed
        ? 'Could not roll back the provider configuration. Check ~/.cosmew/config.toml before retrying.'
        : describeProviderError(ctx.client, error, provider.id),
    });
  }
}

export async function activateCustomStep(
  ctx: CustomWizardContext,
  st: ConnectProviderState,
  id: string,
  signal: AbortSignal,
  goBack: () => void,
): Promise<boolean> {
  if (st.step === 'custom-protocol') {
    ctx.pushStep('custom-auth', {
      custom: {...st.custom, protocol: id as CustomProtocol},
    });
    return true;
  }
  if (st.step === 'custom-auth') {
    const authChoice = id as CustomAuthChoice;
    const custom = {...st.custom, authChoice};
    if (authChoice === 'api-key') ctx.pushStep('custom-api-key', {custom});
    else if (authChoice === 'env') ctx.pushStep('custom-env', {custom, draft: custom.envKey});
    else {
      ctx.customKeyRef.current = '';
      ctx.pushStep('custom-models-mode', {custom});
    }
    return true;
  }
  if (st.step === 'custom-models-mode') {
    if (id === 'manual') {
      ctx.pushStep('custom-models-manual', {
        draft: st.custom.models.join(', '),
      });
      return true;
    }
    ctx.pushStep('busy', {statusMessage: `Fetching GET ${st.custom.baseURL}/models (non-billable)… Esc cancels.`});
    try {
      const existingAccount = st.custom.editingId
        ? ctx.client.listAccounts().find(a => a.providerId === st.custom.editingId && a.status !== 'logged-out')
        : undefined;
      const fetched = await ctx.client.fetchCustomModels(
        {
          baseURL: st.custom.baseURL,
          protocol: st.custom.protocol,
          apiKey: st.custom.authChoice === 'api-key' ? ctx.customKeyRef.current || undefined : undefined,
          envKey: st.custom.authChoice === 'env' ? st.custom.envKey || undefined : undefined,
          accountId: st.custom.authChoice === 'api-key' && !ctx.customKeyRef.current ? existingAccount?.id : undefined,
        },
        signal,
      );
      if (signal.aborted || !ctx.live.current) return true;
      const coding = fetched.filter(m => isCodingModel(m));
      const list: ModelInfo[] = coding.length ? coding : fetched;
      if (!list.length) {
        ctx.replaceStep('custom-models-manual', {
          custom: {...st.custom, fetchedModels: []},
          draft: st.custom.models.join(', '),
          statusMessage: 'Endpoint returned no models. Enter model IDs manually.',
        });
        return true;
      }
      ctx.replaceStep('custom-models-pick', {
        custom: {...st.custom, fetchedModels: list},
        statusMessage: `✓ Found ${list.length} model${list.length === 1 ? '' : 's'} from GET ${st.custom.baseURL}/models`,
      });
    } catch (error) {
      if (signal.aborted || !ctx.live.current) return true;
      ctx.popBusyStep('custom-models-mode', {
        statusMessage: `${describeProviderError(ctx.client, error, st.custom.id)} You can enter model IDs manually.`,
      });
    }
    return true;
  }
  if (st.step === 'custom-models-pick') {
    if (id === '__manual') {
      ctx.pushStep('custom-models-manual', {
        draft: st.custom.models.join(', '),
      });
      return true;
    }
    const chosen = id === '__all' ? st.custom.fetchedModels.map(m => m.id).slice(0, 500) : [id];
    await saveCustomProvider(ctx, st.custom, chosen, 'fetch', signal, 'custom-models-pick');
    return true;
  }
  if (st.step === 'confirm-remove-provider') {
    if (id === 'cancel') {
      goBack();
      return true;
    }
    const targetId = st.providerId!;
    const targetLabel = st.providerLabel ?? targetId;
    ctx.pushStep('busy', {statusMessage: `Removing ${targetLabel}…`});
    await ctx.client.removeCustomProvider(targetId);
    if (signal.aborted || !ctx.live.current) return true;
    ctx.onChanged?.();
    ctx.replaceStep('provider', {
      history: [],
      providerId: undefined,
      providerLabel: undefined,
      accountId: undefined,
      statusMessage: `Removed custom provider ${targetLabel} and its local credentials.`,
    });
    return true;
  }
  return false;
}

export async function submitCustomStep(
  ctx: CustomWizardContext,
  st: ConnectProviderState,
  value: string,
  signal: AbortSignal,
): Promise<boolean> {
  const errorMessage = validateCustomStepInput(ctx.client, st, value);
  if (errorMessage) {
    ctx.setTaskMessage(errorMessage);
    return true;
  }
  if (st.step === 'custom-name') {
    const name = value.trim();
    const suggestedId = st.custom.editingId ? st.custom.id : st.custom.id || slugifyProviderId(name);
    ctx.pushStep('custom-id', {
      custom: {...st.custom, name, id: suggestedId},
      draft: suggestedId,
    });
    return true;
  }
  if (st.step === 'custom-id') {
    const id = value.trim();
    ctx.pushStep('custom-url', {
      custom: {...st.custom, id},
      draft: st.custom.baseURL,
    });
    return true;
  }
  if (st.step === 'custom-url') {
    const checked = validateCustomProviderURL(value);
    if (!checked.ok) {
      ctx.setTaskMessage(checked.message);
      return true;
    }
    ctx.pushStep('custom-protocol', {
      custom: {...st.custom, baseURL: checked.url},
    });
    return true;
  }
  if (st.step === 'custom-api-key') {
    ctx.customKeyRef.current = value.trim();
    ctx.pushStep('custom-models-mode');
    return true;
  }
  if (st.step === 'custom-env') {
    const envName = value.trim();
    ctx.pushStep('custom-models-mode', {
      custom: {...st.custom, envKey: envName},
    });
    return true;
  }
  if (st.step === 'custom-models-manual') {
    const parsed = parseManualModelIds(value);
    if (!parsed.ok) {
      ctx.setTaskMessage(parsed.message);
      return true;
    }
    await saveCustomProvider(
      ctx,
      {...st.custom, models: parsed.models},
      parsed.models,
      'manual',
      signal,
      'custom-models-manual',
      value,
    );
    return true;
  }
  return false;
}

function customProtocolLabel(protocol: CustomProtocol): string {
  switch (protocol) {
    case 'responses':
      return 'OpenAI responses';
    case 'anthropic':
      return 'Anthropic messages';
    default:
      return 'OpenAI chat completions';
  }
}

function customAuthLabel(auth: CustomAuthChoice): string {
  switch (auth) {
    case 'env':
      return 'Environment variable';
    case 'none':
      return 'No authentication';
    default:
      return 'API key (OS keyring)';
  }
}

function customStepProgress(st: ConnectProviderState): string | undefined {
  const total = st.custom.authChoice === 'none' ? 7 : 8;
  switch (st.step) {
    case 'custom-name':
      return `Step 1 of ${total} · Display name`;
    case 'custom-id':
      return `Step 2 of ${total} · Provider slug`;
    case 'custom-url':
      return `Step 3 of ${total} · Base URL`;
    case 'custom-protocol':
      return `Step 4 of ${total} · Wire protocol`;
    case 'custom-auth':
      return `Step 5 of ${total} · Authentication`;
    case 'custom-api-key':
      return `Step 6 of ${total} · API key`;
    case 'custom-env':
      return `Step 6 of ${total} · Environment variable`;
    case 'custom-models-mode':
      return `Step ${st.custom.authChoice === 'none' ? 6 : 7} of ${total} · Model source`;
    case 'custom-models-pick':
    case 'custom-models-manual':
      return `Step ${total} of ${total} · Model selection`;
    default:
      return undefined;
  }
}

/** Live read-only summary card for Custom Provider Wizard. Never renders raw secret values. */
export function CustomProviderSummaryCard(props: {
  state: ConnectProviderState;
  width: number;
  hasCustomApiKey?: boolean;
  highlightedModel?: ModelInfo;
  highlightedOption?: PickerItem;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const custom = () => props.state.custom;
  const progress = () => customStepProgress(props.state);

  const credentialStatus = () => {
    const draft = custom();
    if (draft.authChoice === 'none') return 'None (no credential stored)';
    if (draft.authChoice === 'env') return draft.envKey ? `$${safeText(draft.envKey)}` : '(pending env var name)';
    if (props.hasCustomApiKey) return 'Entered (staged for OS keyring)';
    return draft.editingId ? 'Keep existing OS keyring key' : 'Pending (OS keyring only)';
  };

  const modelsSummary = () => {
    const draft = custom();
    if (draft.models.length > 0) {
      const preview = draft.models.slice(0, 3).map(safeText).join(', ');
      return `${draft.models.length} saved (${preview}${draft.models.length > 3 ? ', …' : ''})`;
    }
    if (draft.fetchedModels.length > 0) {
      return `${draft.fetchedModels.length} fetched via GET /models`;
    }
    return '(pending)';
  };

  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      <Text bold color={ui.color('rule')} wrap="truncate-end">
        {custom().editingId ? 'Edit custom provider' : 'Custom provider summary'}
      </Text>
      <Show when={progress()}>{label => <TextLine color={muted()}>{label()}</TextLine>}</Show>
      <Box marginTop={1} flexDirection="column" minWidth={0}>
        <TextLine>{`Name: ${custom().name ? safeText(custom().name) : '(pending)'}`}</TextLine>
        <TextLine>{`Slug: ${custom().id ? safeText(custom().id) : '(pending)'}`}</TextLine>
        <TextLine>{`URL: ${custom().baseURL ? safeText(custom().baseURL) : '(pending)'}`}</TextLine>
        <TextLine>{`Protocol: ${customProtocolLabel(custom().protocol)}`}</TextLine>
        <TextLine>{`Auth: ${customAuthLabel(custom().authChoice)}`}</TextLine>
        <TextLine color={props.hasCustomApiKey || custom().envKey ? theme.color('success') : muted()}>
          {`${custom().authChoice === 'env' ? 'Env var' : 'Keyring'}: ${credentialStatus()}`}
        </TextLine>
        <TextLine>{`Models: ${modelsSummary()}`}</TextLine>
      </Box>
      <Show when={props.highlightedModel}>
        {model => (
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <Text bold color={ui.color('accent')} wrap="truncate-end">
              {safeText(model().id)}
            </Text>
            <Show when={modelLimitsLabel(model()) || model().name}>
              {meta => <TextLine color={muted()}>{safeText(meta())}</TextLine>}
            </Show>
          </Box>
        )}
      </Show>
      <Show when={!props.highlightedModel && props.highlightedOption?.description}>
        {desc => (
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <For each={wrapText(safeText(desc()), Math.max(16, props.width - 2))}>
              {line => <TextLine color={muted()}>{line}</TextLine>}
            </For>
          </Box>
        )}
      </Show>
      <Box marginTop={1} flexDirection="column" minWidth={0}>
        <For
          each={wrapText(
            'Writes provider entry to ~/.cosmew/config.toml. API keys stay in OS keyring and are never written in plaintext.',
            Math.max(16, props.width - 2),
          )}
        >
          {line => <TextLine color={muted()}>{line}</TextLine>}
        </For>
      </Box>
    </Box>
  );
}

export function CustomModelsPickView(props: {
  title: string;
  dialogProps: DialogProps;
  state?: ConnectProviderState;
  hasCustomApiKey?: boolean;
  busy?: boolean;
  onboardingStep?: string;
  visibleRows?: number;
  footer?: JSX.Element;
  hint: string | false | undefined;
  message: string | undefined;
  models: readonly ModelInfo[];
  onCancel: () => void;
  onSelectId: (id: string) => void;
}) {
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const size = useDialogSize(props.dialogProps);
  const copy = useUiText(
    {
      useAll: (count: number) => `Use all ${count} fetched models`,
      save: 'Save full list and select the first model',
      quick: 'Quick save',
      fetched: 'Fetched models',
      manual: 'Enter model IDs manually',
      other: 'Other',
      search: 'Search fetched models',
      back: 'Back',
    },
    {
      useAll: (count: number) => `Dùng cả ${count} mô hình đã tải`,
      save: 'Lưu danh sách và chọn mô hình đầu tiên',
      quick: 'Lưu nhanh',
      fetched: 'Mô hình đã tải',
      manual: 'Nhập ID mô hình thủ công',
      other: 'Khác',
      search: 'Tìm trong các mô hình đã tải',
      back: 'Quay lại',
    },
  );
  const [highlightedId, setHighlightedId] = createSignal<string>();

  const items = createMemo<PickerItem[]>(() => [
    {
      id: '__all',
      label: copy().useAll(props.models.length),
      description: copy().save,
      group: copy().quick,
    },
    ...props.models.map(model => ({
      id: model.id,
      label: model.id,
      description: modelLimitsLabel(model) || model.name,
      keywords: `${model.id} ${model.name}`,
      group: copy().fetched,
    })),
    {
      id: '__manual',
      label: copy().manual,
      group: copy().other,
    },
  ]);

  const highlightedModel = createMemo(() => {
    const id = highlightedId();
    return id ? props.models.find(m => m.id === id) : undefined;
  });

  const canSplit = () =>
    !props.onboardingStep &&
    Boolean(props.state) &&
    canSplitMasterDetail(Math.max(20, size.width - 4), dialogRows() ?? terminal().rows, 88, 18);

  return (
    <Show
      when={canSplit()}
      fallback={
        <PickerDialog
          title={props.title}
          {...props.dialogProps}
          step={props.onboardingStep}
          visibleRows={props.visibleRows}
          footer={props.footer}
          filterable
          showSearch
          placeholder={copy().search}
          hint={props.hint}
          message={props.message}
          onCancel={props.onCancel}
          items={items()}
          onSelect={item => props.onSelectId(item.id)}
        >
          <Show when={!props.onboardingStep}>
            <BreadcrumbBar
              backLabel={copy().back}
              current={props.title}
              onBack={props.onCancel}
              isActive={!props.busy}
              compact={size.width < 52}
            />
          </Show>
        </PickerDialog>
      }
    >
      <Dialog
        title={props.title}
        {...props.dialogProps}
        visibleRows={props.visibleRows ?? size.visibleRows}
        footer={props.footer}
        message={props.message}
      >
        <BreadcrumbBar
          backLabel={copy().back}
          current={props.title}
          onBack={props.onCancel}
          isActive={!props.busy}
          compact={size.width < 52}
        />
        <MasterDetailPane
          width={Math.max(20, size.width - 4)}
          rows={dialogRows() ?? terminal().rows}
          minSplitWidth={88}
          minSplitRows={18}
          masterRatio={0.5}
          masterMin={42}
          arrowFocus={false}
          master={() => (
            <ListPicker
              items={items()}
              isActive={!props.busy}
              filterable
              showSearch
              placeholder="Search fetched models"
              visibleRows={props.visibleRows ?? size.visibleRows}
              hint={props.hint ?? undefined}
              onHighlight={item => setHighlightedId(item.id)}
              onCancel={props.onCancel}
              onSelect={item => props.onSelectId(item.id)}
            />
          )}
          detail={detailWidth => (
            <CustomProviderSummaryCard
              state={props.state!}
              width={detailWidth}
              hasCustomApiKey={props.hasCustomApiKey}
              highlightedModel={highlightedModel()}
            />
          )}
        />
      </Dialog>
    </Show>
  );
}
