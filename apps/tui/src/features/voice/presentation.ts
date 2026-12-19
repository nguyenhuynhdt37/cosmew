import {DEDICATED_VOICE_PRESETS, type DedicatedVoicePresetId, type VoiceStatus} from '@cosmew/contracts';
import type {OpenDialogSelectOption} from '../../ui/dialog/open-dialog-select/types';
import {voiceSourceLabel} from './logic';
import type {TranslateFn, VoiceControlOptionValue, VoiceModelOptionValue} from './types';

export function voiceModelDetailLines(
  active: OpenDialogSelectOption<VoiceModelOptionValue> | undefined,
  status: VoiceStatus,
  tr: TranslateFn,
): readonly string[] {
  if (!active || active.value.kind === 'auto') {
    const resolved = status.resolved;
    const line1 = resolved
      ? tr(
          `Resolved: ${resolved.candidate.accountAlias} · ${resolved.candidate.providerName}/${resolved.candidate.modelId} (${voiceSourceLabel(resolved.source, tr)})`,
          `Đang phân giải: ${resolved.candidate.accountAlias} · ${resolved.candidate.providerName}/${resolved.candidate.modelId} (${voiceSourceLabel(resolved.source, tr)})`,
        )
      : tr(
          'No STT model ready yet. Press Tab to switch to Voice API and connect Groq, OpenAI, Gemini, or Local Whisper.',
          'Chưa có mô hình STT. Nhấn Tab sang thẻ API riêng để kết nối Groq, OpenAI, Gemini hoặc Whisper local.',
        );
    const line2 = tr(
      `Fallback: ${status.fallbackEnabled ? 'enabled' : 'fail-explicit (default)'} · Press F5 or Alt+M in chat to dictate`,
      `Fallback: ${status.fallbackEnabled ? 'đang bật' : 'dừng báo lỗi rõ ràng (mặc định)'} · Nhấn F5 hoặc Alt+M ở ô chat để nói`,
    );
    return [line1, line2];
  }
  const c = active.value.candidate;
  return [
    tr(
      `Provider: ${c.providerName} (${c.wire}) · Key source: ${c.keySource} · Tier ${c.tier} (score ${c.score})`,
      `Nhà cung cấp: ${c.providerName} (${c.wire}) · Nguồn khóa: ${c.keySource} · Tầng ${c.tier} (điểm ${c.score})`,
    ),
    tr(
      'Press Enter or Space to pin · Ctrl+T to send a 200ms silent WAV connectivity probe',
      'Nhấn Enter hoặc Space để ghim · Ctrl+T gửi gói WAV 200ms kiểm tra kết nối trực tiếp',
    ),
  ];
}

export function voiceProviderDetailLines(
  presetId: DedicatedVoicePresetId | undefined,
  status: VoiceStatus,
  tr: TranslateFn,
): readonly string[] {
  const preset = DEDICATED_VOICE_PRESETS.find(p => p.id === presetId);
  if (!preset) return [];
  const active = status.dedicated?.preset === preset.id ? status.dedicated : undefined;
  const endpoint = active?.baseURL ?? preset.defaultBaseURL;
  const model = active?.modelId ?? preset.defaultModel;
  const keyInfo = active
    ? active.keySource === 'vault'
      ? tr('Encrypted in SecureVault', 'Đã mã hóa trong SecureVault')
      : active.keySource === 'env'
        ? `Environment (${active.envKey ?? preset.defaultEnvVar ?? 'env'})`
        : preset.requiresAuth
          ? tr('Missing API key', 'Chưa nhập khóa API')
          : tr('No API key required', 'Không yêu cầu khóa API')
    : preset.defaultEnvVar
      ? tr(`Uses SecureVault or $${preset.defaultEnvVar}`, `Dùng SecureVault hoặc $${preset.defaultEnvVar}`)
      : tr('Local endpoint (no API key required)', 'Máy chủ nội bộ (không cần khóa API)');
  return [
    `${tr('Endpoint', 'Điểm cuối')}: ${endpoint} · ${tr('Model', 'Mô hình')}: ${model}`,
    `${tr('Auth', 'Xác thực')}: ${keyInfo} · ${tr('Dedicated to Voice only (never alters /model)', 'Tách biệt riêng cho Voice (không đổi /model)')}`,
  ];
}

export function voiceControlsDetailLines(
  active: OpenDialogSelectOption<VoiceControlOptionValue> | undefined,
  status: VoiceStatus,
  tr: TranslateFn,
): readonly string[] {
  if (!active) return [];
  if (active.value.kind === 'select-device') {
    return [
      tr(
        'Captured in-memory at 16kHz mono WAV via @opentui/core native audio (zero disk writes for cloud STT).',
        'Thu trực tiếp trên RAM chuẩn WAV 16kHz mono qua @opentui/core (không ghi tệp âm thanh ra đĩa khi gọi Cloud).',
      ),
    ];
  }
  return [
    tr(
      `Current: Space=${status.preferences.enabled ? status.preferences.mode : 'off'} · Auto-submit=${status.preferences.autoSubmit ? 'on' : 'off'} · Esc cancels cleanly`,
      `Hiện tại: Space=${status.preferences.enabled ? status.preferences.mode : 'tắt'} · Tự gửi=${status.preferences.autoSubmit ? 'bật' : 'tắt'} · Esc hủy an toàn`,
    ),
  ];
}

export function voiceLanguageDetailLines(
  active: OpenDialogSelectOption<string> | undefined,
  tr: TranslateFn,
): readonly string[] {
  const code = active?.value ?? 'auto';
  return [
    code === 'auto' || code === 'vi'
      ? tr(
          'Injects sanitized repo/branch & TypeScript vocabulary hints so mixed Vietnamese + English code terms spell accurately.',
          'Tự kèm gợi ý tên dự án/nhánh Git (đã qua Redactor) giúp nói Tiếng Việt xen tên hàm/file Tiếng Anh chuẩn chính tả.',
        )
      : tr(
          `Passes ISO language hint "${code}" alongside sanitized project vocabulary hints to the STT model.`,
          `Truyền mã ngôn ngữ ISO "${code}" kèm từ vựng kỹ thuật của dự án tới mô hình nhận diện giọng nói.`,
        ),
  ];
}
