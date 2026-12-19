import type {AppearanceConfig} from '@cosmew/contracts';
import type {UserPreferences} from '@cosmew/sdk';
import {createSignal, onCleanup, type Accessor} from 'solid-js';
import {
  isInlineValueAction,
  stepAgentMode,
  stepAppearanceSetting,
  stepBudget,
  type BudgetAction,
  type ConfigurationAction,
  type ConfigurationOverrides,
} from '../logic';
import type {useClient} from '../../../contexts/client';
import type {useTheme} from '../../../contexts/theme';
import {callClient, isRemoteClient} from '../../../platform/client-call';
import {describeDialogError, type useDialogTask} from '../../../ui/dialog/picker-dialog';
import type {CopyFn} from '../helpers';
import type {SectionedConfigRow, SettingsInlineMessage, SettingsScope, SettingsSubdialogs} from '../types';

export interface SettingsMutationsParams {
  client: ReturnType<typeof useClient>;
  engine: ReturnType<typeof useTheme>['engine'];
  task: ReturnType<typeof useDialogTask>;
  refresh: () => void;
  copy: CopyFn;
  width: Accessor<number>;
  isStreaming: Accessor<boolean>;
  scope: Accessor<SettingsScope>;
  rows: Accessor<readonly SectionedConfigRow[]>;
  onNavigate: (action: ConfigurationAction) => void;
  subdialogs: SettingsSubdialogs;
}

export function useSettingsMutations(params: SettingsMutationsParams) {
  const [overrides, setOverrides] = createSignal<ConfigurationOverrides>({});
  const [appearanceOverride, setAppearanceOverride] = createSignal<AppearanceConfig | undefined>(undefined);
  const [inlineMessage, setInlineMessage] = createSignal<SettingsInlineMessage | undefined>(undefined);

  let mounted = true;
  const mutationTokens = new Map<string, number>();
  const deferredSaves = new Map<string, {timer: ReturnType<typeof setTimeout>; flush: () => void}>();
  const nextToken = (key: string) => {
    const token = (mutationTokens.get(key) ?? 0) + 1;
    mutationTokens.set(key, token);
    return token;
  };
  const isCurrent = (key: string, token: number) => mutationTokens.get(key) === token;

  const runBackground = (
    key: string,
    token: number,
    persist: () => Promise<unknown>,
    onSuccess: () => void,
    onFailure: (error: unknown) => void,
  ) => {
    const existing = deferredSaves.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      deferredSaves.delete(key);
    }
    const execute = () => {
      deferredSaves.delete(key);
      let work: Promise<unknown>;
      try {
        work = Promise.resolve(persist());
      } catch (error) {
        work = Promise.reject(error);
      }
      void work.then(
        () => {
          if (!mounted || !isCurrent(key, token)) return;
          onSuccess();
          params.refresh();
        },
        error => {
          if (!mounted || !isCurrent(key, token)) return;
          onFailure(error);
          params.refresh();
        },
      );
    };
    if (isRemoteClient(params.client)) {
      queueMicrotask(() => {
        if (isCurrent(key, token)) execute();
      });
      return;
    }
    // Ghi in-process chạm trực tiếp settings.json đồng bộ; vẽ dòng lạc quan trước rồi mới lưu xuống đĩa.
    const timer = setTimeout(() => {
      if (isCurrent(key, token)) execute();
    }, 0);
    deferredSaves.set(key, {timer, flush: execute});
  };

  const quotaRequest: {current: AbortController | null} = {current: null};
  const refreshQuota = () => {
    if (quotaRequest.current) return;
    const abort = new AbortController();
    quotaRequest.current = abort;
    void params.client
      .refreshLimits(abort.signal)
      .catch(() => {})
      .finally(() => {
        if (quotaRequest.current === abort) quotaRequest.current = null;
        if (!abort.signal.aborted) params.refresh();
      });
  };

  onCleanup(() => {
    mounted = false;
    quotaRequest.current?.abort();
    quotaRequest.current = null;
    // Xả hàng đợi lưu in-process để nhấn Enter/←/→ rồi Esc ngay lập tức không bị mất thao tác bật/tắt.
    for (const entry of [...deferredSaves.values()]) {
      clearTimeout(entry.timer);
      entry.flush();
    }
    deferredSaves.clear();
  });

  const activeAppearance = () => appearanceOverride() ?? params.engine.getActiveAppearance();

  const clearPreferenceOverride = (action: keyof UserPreferences) => {
    setOverrides(prev => {
      if (!prev.userPreferences || !(action in prev.userPreferences)) return prev;
      const nextPrefs = {...prev.userPreferences};
      delete nextPrefs[action];
      return {...prev, userPreferences: Object.keys(nextPrefs).length ? nextPrefs : undefined};
    });
  };

  const persistPreference = (action: keyof UserPreferences, patch: Partial<UserPreferences>) => {
    const key = `pref:${action}`;
    const token = nextToken(key);
    params.task.setMessage('');
    setInlineMessage(undefined);
    setOverrides(prev => ({...prev, userPreferences: {...prev.userPreferences, ...patch}}));
    runBackground(
      key,
      token,
      () => callClient(params.client, 'updateUserPreferences', patch),
      () => {
        clearPreferenceOverride(action);
        const notices = params.client.appearanceNotices().join(' ');
        if (notices) setInlineMessage({text: notices, tone: 'warning'});
      },
      error => {
        clearPreferenceOverride(action);
        setInlineMessage({text: describeDialogError(error), tone: 'error'});
      },
    );
  };

  const applyInline = (row: SectionedConfigRow, delta: 1 | -1): boolean => {
    const action = row.action;
    if (!action) return false;
    if (action === 'displayMode') {
      const current =
        overrides().userPreferences?.displayMode ?? params.client.userPreferences().displayMode ?? 'fullscreen';
      persistPreference('displayMode', {displayMode: current === 'inline' ? 'fullscreen' : 'inline'});
      return true;
    }
    if (
      action === 'autoCompact' ||
      action === 'autoFormat' ||
      action === 'verbose' ||
      action === 'showTurnDuration' ||
      action === 'learnFromMistakes' ||
      action === 'desktopNotifications'
    ) {
      const current = overrides().userPreferences?.[action] ?? params.client.userPreferences()[action] ?? true;
      persistPreference(action, {[action]: !current});
      return true;
    }
    if (params.isStreaming() && action !== 'sandbox' && !action.startsWith('appearance-')) {
      setInlineMessage({
        text: params.copy('Wait for the active turn before changing agent settings.'),
        tone: 'warning',
      });
      return true;
    }
    if (action === 'editor-mode') {
      const current = overrides().editorMode ?? params.client.editorMode();
      const next = current === 'vim' ? 'normal' : 'vim';
      const token = nextToken('editor-mode');
      params.task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, editorMode: next}));
      runBackground(
        'editor-mode',
        token,
        () => callClient(params.client, 'setEditorMode', next),
        () => setOverrides(prev => ({...prev, editorMode: undefined})),
        error => {
          setOverrides(prev => ({...prev, editorMode: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action === 'mode') {
      const current = overrides().mode ?? params.client.mode();
      const next = stepAgentMode(current, delta);
      const token = nextToken('mode');
      params.task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, mode: next}));
      runBackground(
        'mode',
        token,
        () => callClient(params.client, 'setMode', next),
        () => setOverrides(prev => ({...prev, mode: undefined})),
        error => {
          setOverrides(prev => ({...prev, mode: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action.startsWith('budget-')) {
      const current = overrides().turnBudget ? overrides().turnBudget!.value : params.client.turnBudget();
      const next = stepBudget(action as BudgetAction, current, delta);
      const token = nextToken('turnBudget');
      params.task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, turnBudget: {value: next}}));
      runBackground(
        'turnBudget',
        token,
        () => callClient(params.client, 'setDefaultTurnBudget', next),
        () => setOverrides(prev => ({...prev, turnBudget: undefined})),
        error => {
          setOverrides(prev => ({...prev, turnBudget: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action.startsWith('appearance-')) {
      const index = Number(action.slice(11));
      const stepped = stepAppearanceSetting(index, activeAppearance(), delta);
      if (!stepped) return false;
      const token = nextToken('appearance');
      const targetScope = params.scope();
      params.task.setMessage('');
      setInlineMessage(undefined);
      setAppearanceOverride(stepped.next);
      runBackground(
        'appearance',
        token,
        () =>
          stepped.kind === 'mode'
            ? params.engine.setMode(stepped.mode, targetScope)
            : stepped.kind === 'animation'
              ? params.engine.updateAnimation(stepped.patch, targetScope)
              : params.engine.updateAppearance(stepped.patch, targetScope),
        () => setAppearanceOverride(undefined),
        error => {
          setAppearanceOverride(undefined);
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    return false;
  };

  const step = (index: number, delta: 1 | -1) => {
    const row = params.rows()[index];
    if (!row || row.disabled) return;
    if (!isInlineValueAction(row.action, activeAppearance())) return;
    applyInline(row, delta);
  };

  const activate = (index: number) => {
    const row = params.rows()[index];
    if (!row) return;
    if (row.disabled) {
      setInlineMessage({text: params.copy(row.disabled), tone: 'warning'});
      return;
    }
    const action = row.action;
    if (!action) return;
    if (action === 'ui-language') {
      params.subdialogs.openLanguage(params.width());
      return;
    }
    if (action === 'web-search') {
      params.subdialogs.openWebSearch(params.width());
      return;
    }
    if (action === 'voice') {
      params.subdialogs.openVoice(params.width());
      return;
    }
    if (isInlineValueAction(action, activeAppearance())) {
      applyInline(row, 1);
      return;
    }
    void params.task.run(async () => {
      setInlineMessage(undefined);
      if (
        params.isStreaming() &&
        action !== 'sandbox' &&
        action !== 'keybindings' &&
        !action.startsWith('appearance-')
      ) {
        setInlineMessage({
          text: params.copy('Wait for the active turn before changing agent settings.'),
          tone: 'warning',
        });
        return;
      }
      if (action === 'sandbox') {
        params.subdialogs.openSandbox(params.width());
        return;
      }
      if (action === 'appearance-0' || action === 'appearance-1') {
        params.subdialogs.openThemes(params.scope());
        return;
      }
      params.onNavigate(action);
      params.refresh();
    });
  };

  return {overrides, inlineMessage, activeAppearance, refreshQuota, step, activate};
}
