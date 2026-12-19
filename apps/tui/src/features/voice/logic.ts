import type {VoiceMode, VoiceSelectionSource, VoiceStatus} from '@cosmew/contracts';
import type {TranslateFn, VoiceStudioTab} from './types';

const SILENCE_HALLUCINATION_RE =
  /^(?:\[[^\]]*(?:silence|inaudible|blank|noise|music|applause|no[_\s-]?speech)[^\]]*\]|\([^)]*(?:silence|inaudible|no[_\s-]?speech|music)[^)]*\)|ok_silent|i'?m not sure\.?|hãy subscribe cho kênh.*|đăng ký kênh.*|cảm ơn các bạn đã (?:theo dõi|xem).*|thank you for watching\.?|thanks for watching\.?|[.…,\s\-–—]+)$/i;

/** Loại bỏ chuỗi rác hoặc hallucination phổ biến của STT trên đoạn im lặng/tiếng thở. */
export function sanitizeLiveTranscriptChunk(rawText: string): string {
  const clean = rawText.replace(/\s+/g, ' ').trim();
  if (!clean || SILENCE_HALLUCINATION_RE.test(clean)) return '';
  return clean;
}

function normalizeBoundaryToken(token: string): string {
  return token.toLowerCase().replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, '');
}

/**
 * Gọt phần từ bị trùng ở biên nối giữa đoạn đã chèn trước đó và đoạn streaming mới,
 * đồng thời chặn câu echo lặp toàn phần (>= 3 từ giống hệt câu gần nhất).
 */
export function dedupeBoundaryOverlap(committedTail: string, nextChunk: string): string {
  const cleanNext = sanitizeLiveTranscriptChunk(nextChunk);
  if (!cleanNext) return '';
  const prevTokens = committedTail.trim().split(/\s+/).filter(Boolean);
  const nextTokens = cleanNext.split(/\s+/).filter(Boolean);
  if (prevTokens.length === 0 || nextTokens.length === 0) return cleanNext;

  const prevNorm = prevTokens.map(normalizeBoundaryToken).filter(Boolean);
  const nextNorm = nextTokens.map(normalizeBoundaryToken).filter(Boolean);

  // Chặn echo lặp lại nguyên cả câu (>= 3 từ) đã xuất hiện trong đoạn gần nhất.
  if (nextNorm.length >= 3 && prevNorm.length >= nextNorm.length) {
    const joinedPrev = ` ${prevNorm.join(' ')} `;
    const joinedNext = ` ${nextNorm.join(' ')} `;
    if (joinedPrev.includes(joinedNext)) return '';
  }

  const maxCheck = Math.min(6, prevNorm.length, nextNorm.length);
  for (let len = maxCheck; len >= 1; len--) {
    let matched = true;
    for (let i = 0; i < len; i++) {
      const a = prevNorm[prevNorm.length - len + i];
      const b = nextNorm[i];
      if (!a || !b || a !== b) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    // Với trùng khớp chỉ 1 từ đơn, chỉ gọt nếu là từ dài (>= 7 ký tự) hoặc identifier/path code để tránh gọt nhầm từ thường.
    const rawFirst = nextTokens[0] ?? '';
    const isCodeToken = /[._/]|[a-z][A-Z]/.test(rawFirst);
    if (len === 1 && !isCodeToken && (nextNorm[0]?.length ?? 0) < 7) continue;
    return nextTokens.slice(len).join(' ').trim();
  }
  return cleanNext;
}

/** Chèn văn bản vừa phiên âm vào đúng vị trí con trỏ, tự chèn dấu cách thông minh quanh từ lân cận. */
export function insertTranscribedText(
  currentValue: string,
  cursor: number,
  spokenText: string,
): {value: string; cursor: number} {
  const clean = spokenText.replace(/\s+/g, ' ').trim();
  if (!clean) return {value: currentValue, cursor};
  const safeCursor = Math.max(0, Math.min(currentValue.length, cursor));
  const before = currentValue.slice(0, safeCursor);
  const after = currentValue.slice(safeCursor);
  const needsLeadingSpace = before.length > 0 && !/[\s([{"'`]$/.test(before);
  const needsTrailingSpace = after.length > 0 && !/^[\s)\]}.,;:!?"'`]/.test(after);
  const piece = `${needsLeadingSpace ? ' ' : ''}${clean}${needsTrailingSpace ? ' ' : ''}`;
  return {
    value: before + piece + after,
    cursor: before.length + piece.length,
  };
}

/** Chỉ cho phép tự động gửi khi bật `autoSubmit`, câu nói có từ 3 từ trở lên và không ở chế độ `!` shell hay `/` lệnh. */
export function shouldAutoSubmitDictation(params: {
  spokenText: string;
  draftBefore: string;
  finalText: string;
  mode: VoiceMode;
  autoSubmit: boolean;
}): boolean {
  if (!params.autoSubmit) return false;
  const trimmedFinal = params.finalText.trim();
  if (!trimmedFinal || trimmedFinal.startsWith('!') || trimmedFinal.startsWith('/')) return false;
  if (params.draftBefore.trim().startsWith('!')) return false;
  const words = params.spokenText.trim().split(/\s+/).filter(Boolean);
  return words.length >= 3;
}

export function formatVoiceDuration(elapsedMs: number): string {
  const totalSec = Math.max(0, Math.floor(elapsedMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function voiceSourceLabel(source: VoiceSelectionSource, tr: TranslateFn): string {
  if (source === 'dedicated') return tr('dedicated API', 'API riêng');
  if (source === 'pinned') return tr('pinned', 'đã ghim');
  if (source === 'config') return 'config.toml';
  if (source === 'active-account') return tr('active account', 'tài khoản đang dùng');
  if (source === 'local-offline') return tr('local offline', 'offline trên máy');
  return tr('auto priority', 'tự động');
}

export function voiceSubtitle(status: VoiceStatus, tr: TranslateFn): string {
  const resolved = status.resolved;
  const modelPart = resolved
    ? `${resolved.candidate.accountAlias} · ${resolved.candidate.modelId} (${voiceSourceLabel(resolved.source, tr)})`
    : tr('No STT model configured', 'Chưa cấu hình mô hình STT');
  const langPart = status.preferences.language === 'auto' ? tr('auto', 'đa ngôn ngữ') : status.preferences.language;
  return `${modelPart} · ${langPart} · F5`;
}

export function formatVoiceConfigValue(status: VoiceStatus, tr: TranslateFn): string {
  const resolved = status.resolved;
  if (!resolved) return tr('Not configured (press Enter or /voice)', 'Chưa cấu hình (nhấn Enter hoặc /voice)');
  const lang = status.preferences.language === 'auto' ? tr('auto', 'đa ngôn ngữ') : status.preferences.language;
  return `${resolved.candidate.accountAlias} (${resolved.candidate.modelId}) · ${lang}`;
}

export function formatVoiceStatusNotice(status: VoiceStatus, tr: TranslateFn): string {
  const resolved = status.resolved;
  const active = resolved
    ? `${resolved.candidate.accountAlias} (${resolved.candidate.providerId}/${resolved.candidate.modelId})`
    : tr('none (run /voice to configure)', 'chưa có (chạy /voice để cấu hình)');
  const spaceState = status.preferences.enabled
    ? `Space: ${status.preferences.mode}`
    : tr('F5 / Alt+M ready (Space off)', 'F5 / Alt+M sẵn sàng (Space tắt)');
  return tr(
    `Voice: ${active} · ${spaceState} · lang=${status.preferences.language}`,
    `Giọng nói: ${active} · ${spaceState} · ngôn ngữ=${status.preferences.language}`,
  );
}

export function validateVoiceSecretInput(raw: string, tr: TranslateFn): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return tr('API key cannot be empty.', 'Khóa API không được để trống.');
  if (trimmed.length > 4096 || /[\r\n\0]/.test(trimmed)) {
    return tr('API key must be a single-line string.', 'Khóa API phải là chuỗi trên một dòng.');
  }
  return undefined;
}

export function parseInitialVoiceRoute(rawQuery?: string): {tab: VoiceStudioTab; filter: string} {
  const trimmed = (rawQuery ?? '').trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'providers' || lower === 'provider' || lower === 'setup' || lower === 'api') {
    return {tab: 'Providers', filter: ''};
  }
  if (lower === 'controls' || lower === 'mic' || lower === 'device' || lower === 'devices') {
    return {tab: 'Controls', filter: ''};
  }
  if (lower === 'language' || lower === 'languages' || lower === 'lang') {
    return {tab: 'Language', filter: ''};
  }
  if (lower === 'models' || lower === 'model') {
    return {tab: 'Models', filter: ''};
  }
  return {tab: 'Models', filter: trimmed};
}
