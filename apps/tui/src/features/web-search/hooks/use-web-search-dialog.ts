import {createMemo, createSignal, onCleanup} from 'solid-js';
import type {WebSearchProviderId, WebSearchStatus} from '@cosmew/contracts';
import {useClientState} from '../../../contexts/client';
import {useOverlay} from '../../../contexts/overlay';
import {useTranslateText} from '../../../contexts/ui-language';
import {callClient} from '../../../platform/client-call';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {describeDialogError, useDialogSize, useDialogTask} from '../../../ui/dialog/picker-dialog';
import {buildWebSearchOptions, validateWebSearchKeyInput, webSearchProviderLabel, webSearchSubtitle} from '../logic';
import type {WebSearchChoice, WebSearchDialogProps, WebSearchPromptTarget} from '../types';

export function useWebSearchDialog(props: WebSearchDialogProps) {
  const {client, revision} = useClientState();
  const overlay = useOverlay();
  const tr = useTranslateText();
  const size = useDialogSize(props);
  const task = useDialogTask();

  const [localRevision, setLocalRevision] = createSignal(0);
  const [promptTarget, setPromptTarget] = createSignal<WebSearchPromptTarget | null>(null);
  const [promptError, setPromptError] = createSignal<string | undefined>(undefined);
  const [statusNotice, setStatusNotice] = createSignal<OpenDialogStatusNotice | undefined>(undefined);
  const [busyLabel, setBusyLabel] = createSignal<string>('');
  let activeAbort: AbortController | null = null;

  onCleanup(() => {
    activeAbort?.abort();
    activeAbort = null;
  });

  const status = createMemo<WebSearchStatus>(() => {
    revision();
    localRevision();
    return client.webSearchStatus();
  });

  const subtitle = createMemo(() => webSearchSubtitle(status(), tr));
  const options = createMemo(() => buildWebSearchOptions(status(), tr));
  const currentValue = createMemo<WebSearchChoice | undefined>(() => options().find(opt => opt.current)?.value);

  const resolveProviderForOption = (
    option: OpenDialogSelectOption<WebSearchChoice> | undefined,
  ): WebSearchProviderId => (!option || option.value === 'auto' ? status().activeProvider : option.value);

  const findProviderEntry = (provider: WebSearchProviderId) => status().providers.find(item => item.id === provider);

  const handleClose = () => {
    activeAbort?.abort();
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const openKeyPrompt = (provider: WebSearchProviderId, activateAfterSave: boolean) => {
    const entry = findProviderEntry(provider);
    if (!entry) return;
    setPromptError(undefined);
    setStatusNotice(undefined);
    setPromptTarget({
      provider: entry.id,
      label: entry.label,
      envVar: entry.envVar,
      endpoint: entry.endpoint,
      activateAfterSave,
    });
  };

  const runAction = (label: string, work: (signal: AbortSignal) => Promise<void>) => {
    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;
    setBusyLabel(label);
    setStatusNotice(undefined);
    void task
      .run(async () => {
        try {
          await work(controller.signal);
        } finally {
          if (activeAbort === controller) activeAbort = null;
        }
      })
      .finally(() => {
        setBusyLabel('');
      });
  };

  const handleSelect = (option: OpenDialogSelectOption<WebSearchChoice>) => {
    const choice = option.value;
    if (choice !== 'auto') {
      const entry = findProviderEntry(choice);
      // Nếu chọn provider bắt buộc API key mà chưa có khóa nào, mở ngay ô nhập khóa để hoàn tất trong 1 bước.
      if (entry && !entry.supportsFreeTier && entry.keySource === 'none') {
        openKeyPrompt(entry.id, true);
        return;
      }
    }
    const label = choice === 'auto' ? tr('Auto', 'Tự động') : webSearchProviderLabel(status(), choice);
    runAction(tr(`Saving ${label}…`, `Đang lưu ${label}…`), async () => {
      await callClient(client, 'updateWebSearch', {preference: choice});
      setLocalRevision(v => v + 1);
      props.onChanged?.();
      setStatusNotice({
        text:
          choice === 'auto'
            ? tr('Web Search set to automatic priority.', 'Đã chuyển Tìm kiếm Web sang chế độ tự động.')
            : tr(`Active Web Search provider set to ${label}.`, `Đã đặt nhà cung cấp Tìm kiếm Web thành ${label}.`),
        tone: 'success',
      });
    });
  };

  const handleConfirmKey = (rawValue: string) => {
    const target = promptTarget();
    if (!target) return;
    const invalid = validateWebSearchKeyInput(rawValue, tr);
    if (invalid) {
      setPromptError(invalid);
      return;
    }
    setPromptError(undefined);
    runAction(tr(`Saving ${target.label} API key…`, `Đang lưu khóa API ${target.label}…`), async () => {
      try {
        await callClient(client, 'updateWebSearch', {
          setKey: {provider: target.provider, apiKey: rawValue.trim()},
          ...(target.activateAfterSave ? {preference: target.provider} : {}),
        });
        setLocalRevision(v => v + 1);
        setPromptTarget(null);
        props.onChanged?.();
        setStatusNotice({
          text: tr(
            `Saved ${target.label} API key in SecureVault (applied immediately).`,
            `Đã lưu khóa API ${target.label} vào SecureVault (áp dụng ngay).`,
          ),
          tone: 'success',
        });
      } catch (error) {
        setPromptError(describeDialogError(error));
      }
    });
  };

  const handleClearKey = (provider: WebSearchProviderId) => {
    const label = webSearchProviderLabel(status(), provider);
    runAction(tr(`Removing ${label} vault key…`, `Đang xóa khóa ${label} khỏi SecureVault…`), async () => {
      await callClient(client, 'updateWebSearch', {clearKey: provider});
      setLocalRevision(v => v + 1);
      props.onChanged?.();
      setStatusNotice({
        text: tr(`Removed ${label} API key from SecureVault.`, `Đã xóa khóa API ${label} khỏi SecureVault.`),
        tone: 'warning',
      });
    });
  };

  const handleTest = (provider: WebSearchProviderId) => {
    const label = webSearchProviderLabel(status(), provider);
    runAction(tr(`Testing ${label} connectivity…`, `Đang kiểm tra kết nối ${label}…`), async signal => {
      const result = await callClient(client, 'testWebSearch', provider, signal);
      setLocalRevision(v => v + 1);
      setStatusNotice({
        text: result.message,
        tone: result.ok ? 'success' : 'error',
      });
    });
  };

  const keybinds = createMemo<OpenDialogSelectKeybind<WebSearchChoice>[]>(() => [
    {
      id: 'set-key',
      chord: 'ctrl+k',
      title: tr('set API key', 'nhập khóa API'),
      placement: 'primary',
      onTrigger: active => openKeyPrompt(resolveProviderForOption(active), false),
    },
    {
      id: 'test-connection',
      chord: 'ctrl+t',
      title: tr('test connection', 'kiểm tra kết nối'),
      placement: 'primary',
      onTrigger: active => handleTest(resolveProviderForOption(active)),
    },
    {
      id: 'clear-key',
      chord: 'ctrl+x',
      title: tr('delete vault key', 'xóa khóa Vault'),
      tone: 'error',
      placement: 'secondary',
      hidden: active => {
        const provider = resolveProviderForOption(active);
        return !findProviderEntry(provider)?.hasVaultKey;
      },
      onTrigger: active => {
        const provider = resolveProviderForOption(active);
        if (findProviderEntry(provider)?.hasVaultKey) handleClearKey(provider);
      },
    },
  ]);

  const notice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (task.busy()) {
      return {
        text: busyLabel() || tr('Working…', 'Đang xử lý…'),
        tone: 'info',
        busy: true,
      };
    }
    if (statusNotice()) return statusNotice();
    const taskErr = task.message();
    if (taskErr) return {text: taskErr, tone: 'error'};
    const statusWarn = status().notice;
    return statusWarn ? {text: statusWarn, tone: 'warning'} : undefined;
  });

  const selectLabel = (active: OpenDialogSelectOption<WebSearchChoice> | undefined) => {
    if (!active) return undefined;
    if (active.value === 'auto') return tr('use auto', 'dùng tự động');
    const entry = findProviderEntry(active.value);
    if (entry && !entry.supportsFreeTier && entry.keySource === 'none') {
      return tr('enter key & select', 'nhập khóa & chọn');
    }
    return tr('use provider', 'chọn nhà cung cấp');
  };

  return {
    tr,
    size,
    task,
    status,
    subtitle,
    options,
    currentValue,
    keybinds,
    notice,
    selectLabel,
    promptTarget,
    promptError,
    busyLabel,
    handleClose,
    handleSelect,
    handleConfirmKey,
    cancelPrompt: () => {
      setPromptError(undefined);
      setPromptTarget(null);
    },
  };
}
