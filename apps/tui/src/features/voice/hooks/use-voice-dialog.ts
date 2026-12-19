import {createMemo, createSignal, onCleanup} from 'solid-js';
import {emptyVoiceStatus, type DedicatedVoicePresetId, type VoiceStatus} from '@cosmew/contracts';
import {useClientState} from '../../../contexts/client';
import {useOverlay} from '../../../contexts/overlay';
import {useTranslateText} from '../../../contexts/ui-language';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import type {OpenDialogSelectKeybind} from '../../../ui/dialog/open-dialog-select/types';
import {useDialogSize, useDialogTask} from '../../../ui/dialog/picker-dialog';
import {parseInitialVoiceRoute, voiceSubtitle} from '../logic';
import {
  buildVoiceControlsTabOptions,
  buildVoiceLanguageTabOptions,
  buildVoiceModelsTabOptions,
  buildVoiceProvidersTabOptions,
  buildVoiceStudioTabs,
} from '../options';
import {listVoiceCaptureDevices} from '../recorder';
import type {VoiceDialogProps, VoiceModelOptionValue, VoiceStudioTab, VoiceSubView} from '../types';
import {createVoiceDialogActions} from './voice-dialog-actions';

export function useVoiceDialog(props: VoiceDialogProps) {
  const {client, revision} = useClientState();
  const overlay = useOverlay();
  const tr = useTranslateText();
  const size = useDialogSize(props);
  const task = useDialogTask();

  const initialRoute = parseInitialVoiceRoute(props.initialQuery);
  const [tab, setTab] = createSignal<VoiceStudioTab>(props.initialTab ?? initialRoute.tab);
  const [modelsQuery, setModelsQuery] = createSignal(initialRoute.tab === 'Models' ? initialRoute.filter : '');
  const [providersQuery, setProvidersQuery] = createSignal('');
  const [controlsQuery, setControlsQuery] = createSignal('');
  const [languageQuery, setLanguageQuery] = createSignal('');

  const [localRevision, setLocalRevision] = createSignal(0);
  const [subView, setSubView] = createSignal<VoiceSubView | null>(null);
  const [promptError, setPromptError] = createSignal<string | undefined>(undefined);
  const [statusNotice, setStatusNotice] = createSignal<OpenDialogStatusNotice | undefined>(undefined);
  const [busyLabel, setBusyLabel] = createSignal('');

  const devices = createMemo(() => {
    localRevision();
    return listVoiceCaptureDevices();
  });

  let activeAbort: AbortController | null = null;
  onCleanup(() => {
    activeAbort?.abort();
    activeAbort = null;
  });

  const status = createMemo<VoiceStatus>(() => {
    revision();
    localRevision();
    return typeof client.voiceStatus === 'function' ? client.voiceStatus() : emptyVoiceStatus();
  });

  const tabs = createMemo(() => buildVoiceStudioTabs(status(), devices().length, tr));
  const subtitle = createMemo(() => voiceSubtitle(status(), tr));
  const modelsOptions = createMemo(() => buildVoiceModelsTabOptions(status(), tr));
  const providersOptions = createMemo(() => buildVoiceProvidersTabOptions(status(), tr));
  const controlsOptions = createMemo(() => buildVoiceControlsTabOptions(status(), devices(), tr));
  const languageOptions = createMemo(() => buildVoiceLanguageTabOptions(status(), tr));

  const handleClose = () => {
    activeAbort?.abort();
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const switchTab = (next: VoiceStudioTab) => {
    setStatusNotice(undefined);
    setTab(next);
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
      .finally(() => setBusyLabel(''));
  };

  const actions = createVoiceDialogActions({
    client,
    tr,
    status,
    bumpRevision: () => setLocalRevision(v => v + 1),
    onChanged: props.onChanged,
    setSubView,
    setPromptError,
    setStatusNotice,
    runAction,
  });

  const notice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (task.busy() && subView()?.kind !== 'prompt-key' && subView()?.kind !== 'prompt-endpoint') {
      return {text: busyLabel() || tr('Working…', 'Đang xử lý…'), tone: 'info', busy: true};
    }
    if (statusNotice()) return statusNotice();
    const err = task.message();
    if (err) return {text: err, tone: 'error'};
    return status().notice ? {text: status().notice!, tone: 'warning'} : undefined;
  });

  const modelKeybinds = createMemo<OpenDialogSelectKeybind<VoiceModelOptionValue>[]>(() => [
    {
      id: 'test-stt',
      chord: 'ctrl+t',
      title: tr('test STT', 'kiểm tra STT'),
      placement: 'primary',
      disabled: () => !status().resolved,
      onTrigger: active =>
        actions.handleTestConnection(active?.value.kind === 'candidate' ? active.value.candidate.id : undefined),
    },
    {
      id: 'connect-api',
      chord: 'ctrl+a',
      title: tr('connect Voice API', 'kết nối API riêng'),
      placement: 'secondary',
      onTrigger: () => switchTab('Providers'),
    },
  ]);

  const providerKeybinds = createMemo<OpenDialogSelectKeybind<DedicatedVoicePresetId>[]>(() => [
    {
      id: 'set-key',
      chord: 'ctrl+k',
      title: tr('set API key', 'nhập khóa API'),
      placement: 'primary',
      hidden: active => active?.value === 'local-cli',
      onTrigger: active => {
        const preset = active?.value ?? 'groq';
        setPromptError(undefined);
        setSubView({kind: preset === 'custom-http' ? 'prompt-endpoint' : 'prompt-key', preset});
      },
    },
    {
      id: 'test-provider',
      chord: 'ctrl+t',
      title: tr('test STT', 'kiểm tra STT'),
      placement: 'primary',
      onTrigger: () => actions.handleTestConnection(),
    },
  ]);

  return {
    tr,
    size,
    task,
    status,
    tab,
    tabs,
    switchTab,
    subtitle,
    modelsQuery,
    setModelsQuery,
    providersQuery,
    setProvidersQuery,
    controlsQuery,
    setControlsQuery,
    languageQuery,
    setLanguageQuery,
    modelsOptions,
    providersOptions,
    controlsOptions,
    languageOptions,
    subView,
    setSubView,
    promptError,
    setPromptError,
    busyLabel,
    notice,
    modelKeybinds,
    providerKeybinds,
    ...actions,
    handleClose,
  };
}

export type VoiceDialogController = ReturnType<typeof useVoiceDialog>;
