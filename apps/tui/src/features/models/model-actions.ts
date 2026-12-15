import type {Provider, Selection} from '@cosmew/contracts';
import type {CosmewClient, UiLanguage} from '@cosmew/sdk';
import {callClient} from '../../platform/client-call';
import {effortNotice, levelsFor, stepEffort as cycleEffort, type ModelPickerEntry} from './logic';
import {effortKey, MODEL_HIGHLIGHT_STATE_KEY, MODEL_QUERY_STATE_KEY} from './list-model';
import type {EffortTarget, ModelsDialogProps, PendingAccountSwitch, TranslateFn} from './types';

export interface ModelsNavigationHooks {
  openConnectForNew: () => void;
  openConnectForDisconnected: (providerId: string, modelId?: string) => void;
}

interface ModelsTaskHandle {
  busy: () => boolean;
  setMessage: (msg: string) => void;
  run: (fn: (signal: AbortSignal) => Promise<void> | void) => Promise<void>;
}

export function createModelsActions(params: {
  props: ModelsDialogProps;
  client: CosmewClient;
  closeDialog: () => void;
  selections: Map<string, string>;
  task: ModelsTaskHandle;
  t: TranslateFn;
  language: () => UiLanguage;
  activeAccountId: () => string | undefined;
  activeSelection: () => Selection | null | undefined;
  highlightedEntry: () => ModelPickerEntry | undefined;
  highlightedProvider: () => Provider | undefined;
  activeProviderFor: (providerId?: string) => Provider | undefined;
  searchQuery: () => string;
  effortPick: () => Record<string, string>;
  setEffortPick: (updater: (old: Record<string, string>) => Record<string, string>) => void;
  currentEffortFor: (entry?: ModelPickerEntry) => string;
  setNote: (note: string) => void;
  setManual: (open: boolean) => void;
  setPendingSwitch: (next: PendingAccountSwitch | null) => void;
  setEffortTarget: (next: EffortTarget | null) => void;
  navigation: ModelsNavigationHooks;
}) {
  const {props, client, task, t} = params;

  const stepEffort = (step: 1 | -1) => {
    const entry = params.highlightedEntry();
    if (!entry || entry.kind === 'connect') {
      params.setNote(t('Press Enter to connect a custom or built-in provider.', 'Nhấn Enter để kết nối nhà cung cấp.'));
      return;
    }
    if (entry.kind === 'disconnected' || !entry.accountId || !entry.model) {
      params.setNote(
        t(
          'Connect this provider first to configure reasoning effort.',
          'Hãy kết nối nhà cung cấp này trước khi đặt mức suy luận.',
        ),
      );
      return;
    }
    const efforts = levelsFor(entry.model);
    if (!efforts.length) {
      params.setNote(effortNotice(entry.model, params.highlightedProvider(), params.language()));
      return;
    }
    const key = effortKey(entry.accountId, entry.model.id);
    const next = cycleEffort(efforts, params.currentEffortFor(entry), step);
    params.setEffortPick(old => ({...old, [key]: next}));
    params.setNote('');
  };

  const pickEffortLevel = (accountId: string, modelId: string, level: string) => {
    params.setEffortPick(old => ({...old, [effortKey(accountId, modelId)]: level}));
    params.setNote('');
  };

  const refreshModels = (targetAccountId?: string) =>
    void task.run(async signal => {
      if (!targetAccountId) {
        task.setMessage(
          t('Connect a provider first to discover models.', 'Hãy kết nối nhà cung cấp để tải danh sách mô hình.'),
        );
        return;
      }
      await client.discoverModels({accountId: targetAccountId, signal});
    });

  const applySelection = (
    targetAccountId: string,
    targetModelId: string,
    effort?: string,
    options?: {sessionOnly?: boolean; continueHistory?: boolean},
  ) =>
    void task.run(async signal => {
      if (props.isStreaming) {
        task.setMessage(
          t('Cancel the active response before changing model.', 'Hãy dừng lượt đang chạy trước khi đổi mô hình.'),
        );
        return;
      }
      const sessionOnly = Boolean(options?.sessionOnly);
      const activeSession = client.activeSession();
      const currentAccountId = activeSession?.selection.accountId ?? params.activeAccountId();
      const switchingAccount = Boolean(currentAccountId && targetAccountId !== currentAccountId);
      const hasHistory = (activeSession?.messages.length ?? 0) > 0;
      if (switchingAccount && sessionOnly) {
        task.setMessage(t('Press Enter to switch to another account.', 'Nhấn Enter để chuyển sang tài khoản khác.'));
        return;
      }

      // ADR 0009: switching to another account with an active conversation requires explicit confirmation.
      if (switchingAccount && hasHistory && options?.continueHistory === undefined) {
        const targetAcc = client.listAccounts().find(a => a.id === targetAccountId);
        const targetProvider = params.activeProviderFor(targetAcc?.providerId);
        params.setPendingSwitch({
          accountId: targetAccountId,
          modelId: targetModelId,
          providerName: targetProvider?.name ?? targetAcc?.providerId ?? 'provider',
          accountAlias: targetAcc?.alias,
          effort,
        });
        return;
      }

      if (!client.cachedModels(targetAccountId).some(m => m.id === targetModelId)) {
        task.setMessage(
          t(
            'This model was not found in the account catalog. Refresh or add its model ID manually.',
            'Không tìm thấy mô hình trong danh mục tài khoản. Hãy làm mới danh mục hoặc nhập mã mô hình.',
          ),
        );
        return;
      }

      if (switchingAccount && hasHistory && options?.continueHistory) {
        await client.switchAccount(targetAccountId, true, targetModelId, signal);
      } else {
        await callClient(client, 'selectModel', targetModelId, {
          accountId: targetAccountId,
          scope: sessionOnly ? 'session' : undefined,
          freshContext: switchingAccount && hasHistory,
        });
      }

      if (signal.aborted) return;
      if (effort) {
        await callClient(client, 'setReasoningEffort', effort, sessionOnly ? {scope: 'session'} : undefined);
      }
      params.setPendingSwitch(null);
      params.setEffortTarget(null);
      props.onChanged?.();
      params.closeDialog();
    });

  const submitManualModel = (value: string) => {
    const targetAccountId = params.highlightedEntry()?.accountId ?? props.accountId ?? params.activeAccountId();
    void task.run(async () => {
      if (props.isStreaming) {
        task.setMessage(t('Cancel the active response first.', 'Hãy dừng lượt đang chạy trước.'));
        return;
      }
      if (!targetAccountId) {
        task.setMessage(
          t(
            'Connect a provider first before adding a manual model ID.',
            'Hãy kết nối nhà cung cấp trước khi nhập mã mô hình.',
          ),
        );
        return;
      }
      const added = await callClient(client, 'addManualModel', value.trim(), targetAccountId);
      params.setManual(false);
      params.setEffortTarget({accountId: targetAccountId, model: added});
    });
  };

  const handleSelectEntry = (entry: ModelPickerEntry) => {
    if (task.busy()) return;
    if (props.isStreaming) {
      task.setMessage(
        t('Cancel the active response before changing model.', 'Hãy dừng lượt đang chạy trước khi đổi mô hình.'),
      );
      return;
    }
    if (entry.kind === 'connect') {
      params.selections.set(MODEL_QUERY_STATE_KEY, params.searchQuery());
      params.selections.set(MODEL_HIGHLIGHT_STATE_KEY, entry.id);
      params.navigation.openConnectForNew();
      return;
    }
    if (entry.kind === 'disconnected') {
      params.navigation.openConnectForDisconnected(entry.providerId, entry.modelId);
      return;
    }
    if (!entry.accountId) return;
    if (!entry.modelId) {
      refreshModels(entry.accountId);
      return;
    }
    applySelection(entry.accountId, entry.modelId, params.effortPick()[effortKey(entry.accountId, entry.modelId)]);
  };

  const applySessionOnly = (entry: ModelPickerEntry) => {
    if (!entry.accountId || !entry.modelId) return;
    applySelection(entry.accountId, entry.modelId, params.effortPick()[effortKey(entry.accountId, entry.modelId)], {
      sessionOnly: true,
    });
  };

  return {
    stepEffort,
    pickEffortLevel,
    refreshModels,
    applySelection,
    submitManualModel,
    handleSelectEntry,
    applySessionOnly,
  };
}
