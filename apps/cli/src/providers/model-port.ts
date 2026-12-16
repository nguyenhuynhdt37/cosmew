import type {
  Account,
  AccountVerificationKey,
  ForkedPromptPrefix,
  ModelInfo,
  ModelPort,
  Provider,
  Selection,
  ToolPort,
} from '@cosmew/contracts';
import {ProviderAdapter} from '@cosmew/models';
import type {SqliteAccountVerifications} from '@cosmew/persistence';
import {accountVerificationFailure, type AccountVerificationFailure} from '@cosmew/sdk';
import {terminalText, type Redactor} from '@cosmew/security';
import type {ExecTimings} from '../shared/exec-timings';
import {offersApplyPatch} from './onboarding-helpers';
import type {ProviderAuthSuccessEvent, ProviderTransportFactory} from './types';

export function verificationKey(account: Account, modelId: string): AccountVerificationKey {
  return {
    accountId: account.id,
    authGeneration: account.authGeneration ?? 1,
    providerId: account.providerId,
    modelId,
  };
}

export function createAuthSuccessNotifier(
  redactor: Redactor,
  onAuthSuccess?: (event: ProviderAuthSuccessEvent) => void,
) {
  return (account: Account, provider: Provider, validation: string) => {
    try {
      onAuthSuccess?.({
        accountId: account.id,
        authGeneration: account.authGeneration ?? 1,
        providerId: provider.id,
        providerName: terminalText(redactor.text(provider.name)),
        alias: terminalText(redactor.text(account.alias)),
        validation,
      });
    } catch {
      /* các observer của hook auth-success không được làm gián đoạn quá trình xác thực */
    }
  };
}

export function createVerificationInvalidator(accountVerifications: SqliteAccountVerifications) {
  return (account: Account, modelId: string, failure: AccountVerificationFailure) => {
    try {
      accountVerifications.invalidate(
        verificationKey(account, modelId),
        failure.reason === 'model' ? 'model' : 'account',
      );
    } catch {
      // Giữ nguyên lỗi của provider nếu bộ lưu trữ không còn khả dụng.
    }
  };
}

export function createModelToolsAdapter(deps: {
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  execTimings?: ExecTimings;
}) {
  return (account: Account, modelId: string, tools: ToolPort | undefined): ToolPort | undefined => {
    const timings = deps.execTimings;
    if (!tools) return undefined;
    const withPatch = offersApplyPatch(modelId);
    return {
      descriptors: () => {
        if (deps.cachedModel(account, modelId)?.capabilities.tools === 'unsupported') return [];
        return tools.descriptors().filter(tool => withPatch || tool.name !== 'apply_patch');
      },
      hiddenToolNames: () =>
        deps.cachedModel(account, modelId)?.capabilities.tools === 'unsupported'
          ? []
          : (tools.hiddenToolNames?.() ?? []).filter(name => withPatch || name !== 'apply_patch'),
      invoke: (call, signal, onOutput, onEvent) =>
        timings?.inTurn
          ? timings.tool(() => tools.invoke(call, signal, onOutput, onEvent))
          : tools.invoke(call, signal, onOutput, onEvent),
      outputArchiveAvailable: outputId => tools.outputArchiveAvailable?.(outputId) === true,
    };
  };
}

export function createModelPortFactory(deps: {
  transport: ProviderTransportFactory;
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  execTimings?: ExecTimings;
  invalidateVerification: (account: Account, modelId: string, failure: AccountVerificationFailure) => void;
}) {
  return (
    account: Account,
    selection: Selection,
    info: ModelInfo,
    forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>,
    observeModelStream?: () => ((failure: AccountVerificationFailure) => void) | undefined,
  ): ModelPort => {
    const timings = deps.execTimings;
    const adapter = (observeRequest?: () => () => void) =>
      new ProviderAdapter(
        deps.transport(account, observeRequest),
        selection.modelId,
        deps.cachedModel(account, selection.modelId) ?? info,
        forkedPrompt,
      );
    return {
      async *stream(request, signal) {
        const reportFailure = observeModelStream?.();
        try {
          yield* timings?.inTurn
            ? timings.stream(observeRequest => adapter(observeRequest).stream(request, signal))
            : adapter().stream(request, signal);
        } catch (error) {
          const failure = accountVerificationFailure(error);
          if (failure) {
            deps.invalidateVerification(account, selection.modelId, failure);
            reportFailure?.(failure);
          }
          throw error;
        }
      },
      async generate(request, signal) {
        try {
          return await adapter().generate(request, signal);
        } catch (error) {
          const failure = accountVerificationFailure(error);
          if (failure) deps.invalidateVerification(account, selection.modelId, failure);
          throw error;
        }
      },
    };
  };
}
