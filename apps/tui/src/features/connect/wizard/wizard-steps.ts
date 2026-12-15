import {isCodingModel, type ModelInfo} from '@cosmew/contracts';
import {describeProviderError} from '../auth-flow';
import {parseManualModelIds, slugifyProviderId, validateCustomProviderURL} from '../providers';
import type {ConnectProviderState, CustomAuthChoice, CustomProtocol} from '../types';
import type {CustomWizardContext} from '../view-types';
import {saveCustomProvider, validateCustomStepInput} from './wizard-state';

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
