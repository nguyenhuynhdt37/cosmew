import {DEDICATED_VOICE_PRESETS, type DedicatedVoicePresetId, type VoiceStatus} from '@cosmew/contracts';
import type {OpenDialogTabItem} from '../../ui/dialog/open-dialog-types';
import type {OpenDialogSelectOption} from '../../ui/dialog/open-dialog-select/types';
import type {
  TranslateFn,
  VoiceCaptureDevice,
  VoiceControlOptionValue,
  VoiceModelOptionValue,
  VoiceProviderActionId,
  VoiceStudioTab,
} from './types';

export const COMMON_VOICE_LANGUAGES: ReadonlyArray<readonly [string, string, string]> = [
  ['auto', 'Auto-detect (99+ languages)', 'Tự động nhận diện (99+ ngôn ngữ)'],
  ['vi', 'Vietnamese (Tiếng Việt + Code)', 'Tiếng Việt (xen thuật ngữ code)'],
  ['en', 'English', 'Tiếng Anh'],
  ['ja', 'Japanese (日本語)', 'Tiếng Nhật (日本語)'],
  ['ko', 'Korean (한국어)', 'Tiếng Hàn (한국어)'],
  ['zh', 'Chinese (中文)', 'Tiếng Trung (中文)'],
  ['fr', 'French (Français)', 'Tiếng Pháp'],
  ['de', 'German (Deutsch)', 'Tiếng Đức'],
  ['es', 'Spanish (Español)', 'Tiếng Tây Ban Nha'],
  ['th', 'Thai (ไทย)', 'Tiếng Thái'],
  ['id', 'Indonesian (Bahasa Indonesia)', 'Tiếng Indonesia'],
  ['pt', 'Portuguese (Português)', 'Tiếng Bồ Đào Nha'],
  ['ru', 'Russian (Русский)', 'Tiếng Nga'],
];

export function buildVoiceStudioTabs(
  status: VoiceStatus,
  deviceCount: number,
  tr: TranslateFn,
): readonly OpenDialogTabItem<VoiceStudioTab>[] {
  return [
    {
      id: 'Models',
      label: tr('Models', 'Mô hình'),
      count: status.candidates.length,
    },
    {
      id: 'Providers',
      label: tr('Voice API', 'API riêng'),
      compactLabel: 'API',
      count: status.dedicated?.enabled ? 1 : undefined,
    },
    {
      id: 'Controls',
      label: tr('Mic & Keys', 'Mic & Phím'),
      compactLabel: 'Mic',
      count: deviceCount > 0 ? deviceCount : undefined,
    },
    {
      id: 'Language',
      label: tr('Language', 'Ngôn ngữ'),
      compactLabel: tr('Lang', 'Ngôn ngữ'),
    },
  ];
}

export function buildVoiceModelsTabOptions(
  status: VoiceStatus,
  tr: TranslateFn,
): OpenDialogSelectOption<VoiceModelOptionValue>[] {
  const opts: OpenDialogSelectOption<VoiceModelOptionValue>[] = [];
  if (status.candidates.length === 0) return opts;
  opts.push({
    id: '__auto',
    value: {kind: 'auto'},
    title: tr('Automatic priority (Recommended)', 'Tự động theo thứ tự ưu tiên (Khuyên dùng)'),
    description: status.resolved
      ? `${status.resolved.candidate.accountAlias} · ${status.resolved.candidate.modelId}`
      : undefined,
    footer: status.pinned === null ? tr('auto', 'tự động') : undefined,
    footerTone: 'accent',
    current: status.pinned === null,
  });

  for (const c of status.candidates) {
    const isResolved = status.resolved?.candidate.id === c.id;
    opts.push({
      id: c.id,
      value: {kind: 'candidate', candidate: c},
      title: `${c.accountAlias} · ${c.modelId}`,
      description: `${c.providerName} · ${c.wire}`,
      footer: c.pinned ? tr('pinned', 'đã ghim') : isResolved ? tr('active', 'đang dùng') : `T${c.tier}`,
      footerTone: c.pinned ? 'accent' : isResolved ? 'success' : 'dim',
      current: c.pinned || (status.pinned === null && isResolved),
      searchText: `${c.accountAlias} ${c.providerName} ${c.providerId} ${c.modelId} ${c.wire}`,
    });
  }
  return opts;
}

export function buildVoiceProvidersTabOptions(
  status: VoiceStatus,
  tr: TranslateFn,
): OpenDialogSelectOption<DedicatedVoicePresetId>[] {
  return DEDICATED_VOICE_PRESETS.map(preset => {
    const isLocalCli = preset.wire === 'local-cli';
    const localMissing = isLocalCli && status.localAvailable === false;
    const active = status.dedicated?.preset === preset.id && status.dedicated.enabled && !localMissing;
    const footer = localMissing
      ? tr('install whisper-cpp', 'chưa cài whisper-cpp')
      : active
        ? status.dedicated!.keySource === 'vault'
          ? tr('active · Vault key', 'đang bật · khóa Vault')
          : status.dedicated!.keySource === 'env'
            ? `active · ${status.dedicated!.envKey ?? 'env'}`
            : preset.requiresAuth
              ? tr('needs key', 'cần khóa API')
              : tr('active', 'đang bật')
        : preset.requiresAuth
          ? tr('API key', 'khóa API')
          : tr('local / no key', 'nội bộ / không khóa');
    const footerTone = localMissing
      ? ('warning' as const)
      : active
        ? preset.requiresAuth && status.dedicated!.keySource === 'none'
          ? ('warning' as const)
          : ('success' as const)
        : ('dim' as const);
    return {
      id: preset.id,
      value: preset.id,
      title: preset.label,
      description: `${active ? status.dedicated!.modelId : preset.defaultModel} · ${active ? status.dedicated!.baseURL : preset.defaultBaseURL}`,
      footer,
      footerTone,
      current: active,
      searchText: `${preset.label} ${preset.id} ${preset.defaultModel} ${preset.defaultBaseURL}`,
    };
  });
}

export function buildVoiceProviderActionOptions(
  presetId: DedicatedVoicePresetId,
  status: VoiceStatus,
  tr: TranslateFn,
): OpenDialogSelectOption<VoiceProviderActionId>[] {
  const preset = DEDICATED_VOICE_PRESETS.find(p => p.id === presetId)!;
  const active = status.dedicated?.preset === presetId && status.dedicated.enabled;
  const hasVault = active && status.dedicated!.hasVaultKey;
  const actions: OpenDialogSelectOption<VoiceProviderActionId>[] = [
    {
      id: 'activate',
      value: 'activate',
      title: tr('Activate & pin for Voice dictation', 'Kích hoạt & ghim cho nhập liệu Giọng nói'),
      description: tr(
        'Routes Voice STT to this provider without changing /model',
        'Định tuyến Voice sang đây, giữ nguyên /model chat',
      ),
    },
  ];
  if (preset.wire !== 'local-cli') {
    actions.push({
      id: 'set-key',
      value: 'set-key',
      title: hasVault
        ? tr('Replace API key in SecureVault', 'Thay khóa API trong SecureVault')
        : tr('Set API key in SecureVault', 'Lưu khóa API vào SecureVault'),
      description: preset.defaultEnvVar
        ? tr(
            `Encrypted in OS vault (overrides ${preset.defaultEnvVar})`,
            `Mã hóa trong Vault (ưu tiên hơn ${preset.defaultEnvVar})`,
          )
        : tr('Encrypted in OS vault, never stored in plain text', 'Mã hóa trong Vault, không lưu dạng chữ thường'),
    });
    actions.push({
      id: 'set-endpoint',
      value: 'set-endpoint',
      title: tr('Edit endpoint URL & model ID', 'Chỉnh URL điểm cuối & Model ID'),
      description: `${status.dedicated?.preset === presetId ? status.dedicated.baseURL : preset.defaultBaseURL}`,
    });
  }
  actions.push({
    id: 'test',
    value: 'test',
    title: tr('Test STT connectivity (200ms silent WAV)', 'Kiểm tra kết nối STT (gói WAV 200ms)'),
    description: tr('Sends a real audio transcription probe', 'Gửi gói kiểm tra trực tiếp tới endpoint STT'),
  });
  if (active) {
    actions.push({
      id: 'disable',
      value: 'disable',
      title: tr('Disable dedicated Voice API', 'Tắt API Voice riêng này'),
      description: tr(
        'Fall back to signed-in accounts or [model_routing]',
        'Quay về tài khoản đã đăng nhập hoặc [model_routing]',
      ),
    });
  }
  if (hasVault) {
    actions.push({
      id: 'delete-key',
      value: 'delete-key',
      title: tr('Delete saved API key from SecureVault', 'Xóa khóa API đã lưu khỏi SecureVault'),
      footerTone: 'error',
    });
  }
  return actions;
}

export function buildVoiceControlsTabOptions(
  status: VoiceStatus,
  devices: readonly VoiceCaptureDevice[],
  tr: TranslateFn,
): OpenDialogSelectOption<VoiceControlOptionValue>[] {
  const catKeys = tr('Keyboard & Submission', 'Phím bấm & Tự động gửi');
  const catMic = tr('Microphone Input Device', 'Thiết bị thu âm (Microphone)');
  const prefs = status.preferences;
  const opts: OpenDialogSelectOption<VoiceControlOptionValue>[] = [
    {
      id: 'toggle-space',
      value: {kind: 'toggle-space'},
      title: tr('Spacebar push-to-talk on empty prompt', 'Nhấn Space trên ô nhập rỗng để nói'),
      description: tr('F5 and Alt+M always work 1-tap anytime', 'Phím F5 và Alt+M luôn bật/tắt 1 chạm mọi lúc'),
      footer: prefs.enabled ? tr('ON', 'BẬT') : tr('OFF', 'TẮT'),
      footerTone: prefs.enabled ? 'success' : 'dim',
      category: catKeys,
      current: prefs.enabled,
    },
    {
      id: 'cycle-mode',
      value: {kind: 'cycle-mode'},
      title: tr('Spacebar trigger mode', 'Chế độ kích hoạt phím Space'),
      description:
        prefs.mode === 'hold'
          ? tr('Hold Space to talk, release to transcribe', 'Nhấn giữ Space để nói, nhả tay để phiên âm')
          : tr('Tap Space once to record, tap again to finish', 'Chạm Space 1 lần để thu, chạm lần 2 để chốt'),
      footer: prefs.mode === 'hold' ? 'Hold' : 'Tap',
      footerTone: 'accent',
      category: catKeys,
    },
    {
      id: 'toggle-autosubmit',
      value: {kind: 'toggle-autosubmit'},
      title: tr('Auto-submit spoken prompt (>= 3 words)', 'Tự động gửi câu nói (>= 3 từ)'),
      description: tr(
        'Never auto-submits !shell or /slash commands',
        'Không bao giờ tự động gửi lệnh !shell hay /slash',
      ),
      footer: prefs.autoSubmit ? tr('ON', 'BẬT') : tr('OFF', 'TẮT'),
      footerTone: prefs.autoSubmit ? 'success' : 'dim',
      category: catKeys,
      current: prefs.autoSubmit,
    },
    {
      id: 'mic-default',
      value: {kind: 'select-device', deviceName: null},
      title: tr('System Default Microphone', 'Microphone mặc định của hệ thống'),
      description: tr('Follows OS active audio input automatically', 'Tự động theo thiết bị đầu vào của hệ điều hành'),
      footer: prefs.deviceName === null ? tr('selected', 'đang chọn') : undefined,
      footerTone: 'success',
      category: catMic,
      current: prefs.deviceName === null,
    },
  ];
  for (const dev of devices) {
    const selected = prefs.deviceName === dev.name;
    opts.push({
      id: `mic:${dev.index}:${dev.name}`,
      value: {kind: 'select-device', deviceName: dev.name},
      title: dev.name,
      description: dev.isDefault ? tr('OS default hardware device', 'Thiết bị phần cứng mặc định của OS') : undefined,
      footer: selected ? tr('selected', 'đang chọn') : undefined,
      footerTone: 'success',
      category: catMic,
      current: selected,
    });
  }
  return opts;
}

export function buildVoiceLanguageTabOptions(status: VoiceStatus, tr: TranslateFn): OpenDialogSelectOption<string>[] {
  return COMMON_VOICE_LANGUAGES.map(([code, enLabel, viLabel]) => {
    const active = status.preferences.language === code;
    return {
      id: `lang:${code}`,
      value: code,
      title: tr(enLabel, viLabel),
      description:
        code === 'auto'
          ? tr(
              'Detects language automatically with coding vocabulary hints',
              'Tự nhận diện ngôn ngữ kèm từ vựng lập trình',
            )
          : code === 'vi'
            ? tr('Optimized for Vietnamese + English code identifiers', 'Tối ưu Tiếng Việt pha tên hàm/tệp Tiếng Anh')
            : undefined,
      footer: code,
      footerTone: active ? ('success' as const) : ('dim' as const),
      current: active,
      searchText: `${code} ${enLabel} ${viLabel}`,
    };
  });
}
