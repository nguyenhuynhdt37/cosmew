import {DEDICATED_VOICE_PRESETS, type DedicatedVoicePresetId, type VoiceStatus} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {callClient} from '../../../platform/client-call';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {describeDialogError} from '../../../ui/dialog/picker-dialog';
import {validateVoiceSecretInput} from '../logic';
import type {
  TranslateFn,
  VoiceControlOptionValue,
  VoiceModelOptionValue,
  VoiceProviderActionId,
  VoiceSubView,
} from '../types';

export interface VoiceDialogActionsDeps {
  client: CosmewClient;
  tr: TranslateFn;
  status: () => VoiceStatus;
  bumpRevision: () => void;
  onChanged?: () => void;
  setSubView: (view: VoiceSubView | null) => void;
  setPromptError: (err: string | undefined) => void;
  setStatusNotice: (notice: OpenDialogStatusNotice | undefined) => void;
  runAction: (label: string, work: (signal: AbortSignal) => Promise<void>) => void;
}

export function createVoiceDialogActions(deps: VoiceDialogActionsDeps) {
  const {client, tr, status, bumpRevision, setSubView, setPromptError, setStatusNotice, runAction} = deps;

  const notifyChanged = () => {
    bumpRevision();
    deps.onChanged?.();
  };

  const handleTestConnection = (targetId?: string) => {
    runAction(tr('Testing STT endpoint (200ms WAV)…', 'Đang kiểm tra kết nối STT (WAV 200ms)…'), async signal => {
      const res = await callClient(client, 'testVoice', targetId, signal);
      bumpRevision();
      setStatusNotice({
        text: res.ok
          ? tr(
              `✓ ${res.candidateLabel} ready (${res.latencyMs}ms)`,
              `✓ ${res.candidateLabel} kết nối tốt (${res.latencyMs}ms)`,
            )
          : `✗ ${res.message}`,
        tone: res.ok ? 'success' : 'error',
      });
    });
  };

  const selectModelOption = (opt: OpenDialogSelectOption<VoiceModelOptionValue>) => {
    if (opt.value.kind === 'auto') {
      runAction(tr('Setting automatic voice routing…', 'Đang đặt tự động chọn mô hình…'), async () => {
        await callClient(client, 'updateVoice', {pinned: null});
        notifyChanged();
        setStatusNotice({
          text: tr('Using automatic STT priority.', 'Đã bật tự động ưu tiên mô hình STT.'),
          tone: 'success',
        });
      });
      return;
    }
    const c = opt.value.candidate;
    const toggleOff = c.pinned;
    const pinned = toggleOff
      ? null
      : c.kind === 'dedicated'
        ? ({kind: 'dedicated'} as const)
        : c.kind === 'local'
          ? ({kind: 'local'} as const)
          : c.accountId
            ? ({kind: 'account', selection: {accountId: c.accountId, modelId: c.modelId}} as const)
            : null;
    runAction(tr(`Updating ${c.modelId}…`, `Đang cập nhật ${c.modelId}…`), async () => {
      await callClient(client, 'updateVoice', {pinned});
      notifyChanged();
      setStatusNotice({
        text: toggleOff
          ? tr('Unpinned model; using automatic priority.', 'Đã bỏ ghim; dùng thứ tự ưu tiên tự động.')
          : tr(`Pinned ${c.accountAlias} · ${c.modelId}`, `Đã ghim ${c.accountAlias} · ${c.modelId}`),
        tone: 'success',
      });
    });
  };

  const toggleProviderQuick = (presetId: DedicatedVoicePresetId) => {
    const preset = DEDICATED_VOICE_PRESETS.find(p => p.id === presetId);
    if (!preset) return;
    const st = status();
    const isActive = st.dedicated?.preset === presetId && st.dedicated.enabled;
    if (isActive) {
      runAction(tr(`Disabling ${preset.label}…`, `Đang tắt ${preset.label}…`), async () => {
        await callClient(client, 'updateVoice', {
          dedicated: {preset: presetId, enabled: false},
          ...(st.pinned?.kind === 'dedicated' ? {pinned: null} : {}),
        });
        notifyChanged();
      });
      return;
    }
    if (preset.wire === 'local-cli' && st.localAvailable === false) {
      setStatusNotice({
        text: tr(
          'Local Whisper binary not found. Install via `brew install whisper-cpp`, or pick a signed-in model in Models tab.',
          'Chưa cài whisper-cli trên máy. Cài bằng `brew install whisper-cpp`, hoặc chọn ngay mô hình có sẵn ở thẻ Mô hình.',
        ),
        tone: 'warning',
      });
      return;
    }
    const hasKey = st.dedicated?.preset === presetId && st.dedicated.keySource !== 'none';
    if (preset.requiresAuth && !hasKey) {
      setPromptError(undefined);
      setSubView({kind: 'prompt-key', preset: presetId});
      return;
    }
    runAction(tr(`Activating ${preset.label}…`, `Đang bật ${preset.label}…`), async () => {
      await callClient(client, 'updateVoice', {
        dedicated: {preset: presetId, enabled: true},
        pinned: {kind: 'dedicated'},
      });
      notifyChanged();
    });
  };

  const runProviderAction = (presetId: DedicatedVoicePresetId, action: VoiceProviderActionId) => {
    const preset = DEDICATED_VOICE_PRESETS.find(p => p.id === presetId);
    if (!preset) return;
    const st = status();
    if (action === 'set-key') {
      setPromptError(undefined);
      setSubView({kind: 'prompt-key', preset: presetId});
      return;
    }
    if (action === 'set-endpoint') {
      setPromptError(undefined);
      setSubView({kind: 'prompt-endpoint', preset: presetId});
      return;
    }
    if (action === 'delete-key') {
      setSubView({kind: 'confirm-delete-key', preset: presetId});
      return;
    }
    if (action === 'test') {
      handleTestConnection();
      return;
    }
    if (action === 'disable') {
      runAction(tr(`Disabling ${preset.label}…`, `Đang tắt ${preset.label}…`), async () => {
        await callClient(client, 'updateVoice', {
          dedicated: {preset: presetId, enabled: false},
          ...(st.pinned?.kind === 'dedicated' ? {pinned: null} : {}),
        });
        setSubView(null);
        notifyChanged();
      });
      return;
    }
    if (preset.wire === 'local-cli' && st.localAvailable === false) {
      setStatusNotice({
        text: tr(
          'Local Whisper binary not found. Install via `brew install whisper-cpp`, or pick a signed-in model in Models tab.',
          'Chưa cài whisper-cli trên máy. Cài bằng `brew install whisper-cpp`, hoặc chọn ngay mô hình có sẵn ở thẻ Mô hình.',
        ),
        tone: 'warning',
      });
      return;
    }
    const hasKey = st.dedicated?.preset === presetId && st.dedicated.keySource !== 'none';
    if (preset.requiresAuth && !hasKey) {
      setPromptError(undefined);
      setSubView({kind: 'prompt-key', preset: presetId});
      return;
    }
    runAction(tr(`Activating ${preset.label}…`, `Đang kích hoạt ${preset.label}…`), async () => {
      await callClient(client, 'updateVoice', {
        dedicated: {preset: presetId, enabled: true},
        pinned: {kind: 'dedicated'},
      });
      setSubView(null);
      notifyChanged();
      setStatusNotice({text: tr(`Activated ${preset.label}.`, `Đã kích hoạt ${preset.label}.`), tone: 'success'});
    });
  };

  const confirmApiKeyPrompt = (presetId: DedicatedVoicePresetId, rawValue: string) => {
    const invalid = validateVoiceSecretInput(rawValue, tr);
    if (invalid) {
      setPromptError(invalid);
      return;
    }
    const preset = DEDICATED_VOICE_PRESETS.find(p => p.id === presetId)!;
    setPromptError(undefined);
    runAction(tr(`Saving ${preset.label} API key…`, `Đang lưu khóa API ${preset.label}…`), async () => {
      try {
        await callClient(client, 'updateVoice', {
          dedicated: {enabled: true, preset: presetId, apiKey: rawValue.trim()},
          pinned: {kind: 'dedicated'},
        });
        setSubView(null);
        notifyChanged();
        setStatusNotice({
          text: tr(`Saved ${preset.label} key in SecureVault.`, `Đã lưu khóa ${preset.label} vào SecureVault.`),
          tone: 'success',
        });
      } catch (err) {
        setPromptError(describeDialogError(err));
      }
    });
  };

  const confirmEndpointPrompt = (presetId: DedicatedVoicePresetId, rawValue: string) => {
    const raw = rawValue.trim();
    if (!raw) {
      setPromptError(tr('Endpoint URL cannot be empty.', 'URL máy chủ không được để trống.'));
      return;
    }
    const [urlPart, modelPart] = raw.split('|').map(s => s.trim());
    setPromptError(undefined);
    runAction(tr('Saving Voice STT endpoint…', 'Đang lưu điểm cuối Voice STT…'), async () => {
      try {
        await callClient(client, 'updateVoice', {
          dedicated: {
            enabled: true,
            preset: presetId,
            baseURL: urlPart,
            ...(modelPart ? {modelId: modelPart} : {}),
          },
          pinned: {kind: 'dedicated'},
        });
        setSubView(null);
        notifyChanged();
        setStatusNotice({
          text: tr(`Updated endpoint (${urlPart}).`, `Đã cập nhật điểm cuối (${urlPart}).`),
          tone: 'success',
        });
      } catch (err) {
        setPromptError(describeDialogError(err));
      }
    });
  };

  const confirmDeleteVaultKey = (presetId: DedicatedVoicePresetId) => {
    runAction(tr('Deleting key from SecureVault…', 'Đang xóa khóa khỏi SecureVault…'), async () => {
      await callClient(client, 'updateVoice', {
        dedicated: {preset: presetId, clearApiKey: true, enabled: false},
        ...(status().pinned?.kind === 'dedicated' ? {pinned: null} : {}),
      });
      setSubView(null);
      notifyChanged();
      setStatusNotice({text: tr('Removed key from SecureVault.', 'Đã xóa khóa khỏi SecureVault.'), tone: 'info'});
    });
  };

  const selectControlOption = (opt: OpenDialogSelectOption<VoiceControlOptionValue>) => {
    const prefs = status().preferences;
    const v = opt.value;
    const patch =
      v.kind === 'toggle-space'
        ? {enabled: !prefs.enabled}
        : v.kind === 'cycle-mode'
          ? {mode: (prefs.mode === 'hold' ? 'tap' : 'hold') as 'hold' | 'tap'}
          : v.kind === 'toggle-autosubmit'
            ? {autoSubmit: !prefs.autoSubmit}
            : {deviceName: v.deviceName};
    runAction(tr('Saving preference…', 'Đang lưu tùy chọn…'), async () => {
      await callClient(client, 'updateVoice', {preferences: patch});
      notifyChanged();
    });
  };

  const selectLanguageOption = (opt: OpenDialogSelectOption<string>) => {
    runAction(tr('Updating language…', 'Đang cập nhật ngôn ngữ…'), async () => {
      await callClient(client, 'updateVoice', {preferences: {language: opt.value}});
      notifyChanged();
      setStatusNotice({
        text: tr(`Recognition language: ${opt.value}`, `Ngôn ngữ nhận diện: ${opt.value}`),
        tone: 'success',
      });
    });
  };

  return {
    handleTestConnection,
    selectModelOption,
    toggleProviderQuick,
    runProviderAction,
    confirmApiKeyPrompt,
    confirmEndpointPrompt,
    confirmDeleteVaultKey,
    selectControlOption,
    selectLanguageOption,
  };
}
