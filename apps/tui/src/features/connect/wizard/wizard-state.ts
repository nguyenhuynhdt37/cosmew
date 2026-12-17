import {CosmewError, providerSchema, type Provider} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {callClient} from '../../../platform/client-call';
import {describeProviderError} from '../auth-flow';
import {
  parseManualModelIds,
  validateCustomDisplayName,
  validateCustomProviderId,
  validateCustomProviderURL,
  validateEnvVarName,
} from '../providers';
import type {ConnectProviderState, CustomAuthChoice, CustomProtocol} from '../types';
import type {CustomWizardContext} from '../view-types';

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
          // Danh sách model đã lấy qua GET /models không tốn phí hoặc nhập tay; không bao giờ chạy probe tính phí ở đây.
          validate: false,
        },
        signal,
      );
    }

    if (modelsSource === 'fetch' && connectedAccount) {
      // Nạp ngay metadata đầy đủ (contextLimit, outputLimit, capabilities) từ GET /models vào cache SQLite
      // để lần gửi đầu tiên dùng đúng cửa sổ ngữ cảnh thật thay vì rơi về ngưỡng mặc định 128k.
      await ctx.client.discoverModels({accountId: connectedAccount.id, signal}).catch(() => undefined);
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
