import type {HookEventName, HookInput, HookTestResult} from '@cosmew/contracts';
import {safeText} from '../../../ui/primitives/text-layout';
import {englishHookText, type HookText} from '../copy';
import type {HookTestTarget} from '../types';
import {formatHookScope, isHookUntrusted} from '../configured-helpers';
import {formatDefinitionSummary} from './templates-helpers';

export interface HookTestMeta {
  event: HookEventName;
  matcher?: string;
  type: string;
  command: string;
  scopeLabel: string;
  untrusted: boolean;
}

export function summarizeTarget(target: HookTestTarget, t: HookText = englishHookText): HookTestMeta {
  if (target.kind === 'saved') {
    const h = target.hook;
    return {
      event: h.event,
      matcher: h.matcher,
      type: h.handlerType,
      command: h.command,
      scopeLabel: formatHookScope(h, t),
      untrusted: isHookUntrusted(h),
    };
  }
  const summary = formatDefinitionSummary(target.definition, t);
  return {
    event: target.event,
    matcher: target.matcher,
    type: target.definition.type,
    command: summary.body,
    scopeLabel: t('Unsaved draft', 'Bản nháp chưa lưu'),
    untrusted: false,
  };
}

export function defaultToolNameFor(event: HookEventName, matcher?: string): string {
  if (matcher) {
    const first = matcher.split('|')[0]?.replace(/[^A-Za-z0-9_:-]/g, '');
    if (first) return first;
  }
  if (
    event === 'PreToolUse' ||
    event === 'PostToolUse' ||
    event === 'PostToolUseFailure' ||
    event === 'PermissionRequest'
  ) {
    return 'Bash';
  }
  return '';
}

export function parseSampleInputValue(
  raw: string,
  fallbackToolName: string,
  t: HookText = englishHookText,
): {ok: true; sampleInput?: Partial<HookInput>} | {ok: false; error: string} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {ok: true, sampleInput: fallbackToolName ? {toolName: fallbackToolName} : undefined};
  }
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          ok: false,
          error: t(
            'Sample input JSON must be an object (e.g. {"toolName":"Bash"}).',
            'Đầu vào mẫu phải là đối tượng JSON, ví dụ {"toolName":"Bash"}.',
          ),
        };
      }
      return {ok: true, sampleInput: parsed as Partial<HookInput>};
    } catch {
      return {ok: false, error: t('Invalid JSON syntax in sample input.', 'Đầu vào mẫu có cú pháp JSON không hợp lệ.')};
    }
  }
  return {ok: true, sampleInput: {toolName: trimmed}};
}

export function buildTestSummaryInfo(
  running: 'dry-run' | 'live' | null,
  res: HookTestResult | undefined,
  t: HookText,
): {text: string; tone: 'success' | 'warning' | 'error' | 'accent'} {
  if (running === 'live') {
    return {text: t('Running sandboxed live test…', 'Đang chạy thử trong sandbox…'), tone: 'accent'};
  }
  if (running === 'dry-run') {
    return {
      text: t(
        'Evaluating dry-run matcher & validation (safe, no execution)…',
        'Đang mô phỏng quy tắc khớp và kiểm tra cấu hình…',
      ),
      tone: 'accent',
    };
  }
  if (!res) {
    return {
      text: t(
        'No test result yet. Press Ctrl+R for dry-run or Ctrl+L for sandboxed live test.',
        'Chưa có kết quả. Nhấn Ctrl+R để mô phỏng hoặc Ctrl+L để chạy thử trong sandbox.',
      ),
      tone: 'warning',
    };
  }
  if (res.mode === 'live') {
    const verdict = res.executed
      ? res.blocked
        ? t(
            `Decision: BLOCKED${res.reason ? ` (${safeText(res.reason)})` : ''}`,
            `Quyết định: ĐÃ CHẶN${res.reason ? ` (${safeText(res.reason)})` : ''}`,
          )
        : t('Decision: ALLOWED', 'Quyết định: CHO PHÉP')
      : t(
          `Not executed${res.reason ? ` (${safeText(res.reason)})` : ''}`,
          `Chưa thực thi${res.reason ? ` (${safeText(res.reason)})` : ''}`,
        );
    const exitPart =
      res.exitCode !== undefined && res.exitCode !== null
        ? t(` · Exit ${res.exitCode}`, ` · Mã thoát ${res.exitCode}`)
        : '';
    const sandboxPart =
      res.sandboxed === true
        ? t('Sandboxed ✓', 'Có sandbox ✓')
        : res.sandboxed === false
          ? t('Unsandboxed', 'Không có sandbox')
          : 'Live';
    const tone =
      !res.valid || res.blocked || (res.exitCode !== undefined && res.exitCode !== null && res.exitCode !== 0)
        ? 'error'
        : res.executed
          ? 'success'
          : 'warning';
    return {
      text: t(
        `Live Test (${sandboxPart}) · ${verdict}${exitPart}`,
        `Chạy thử (${sandboxPart}) · ${verdict}${exitPart}`,
      ),
      tone,
    };
  }
  const matchText = res.matched ? t('Matched ✓', 'Khớp ✓') : t('Not matched ✕', 'Không khớp ✕');
  const validText = res.valid
    ? t('Valid ✓', 'Hợp lệ ✓')
    : t(`${res.issues.length} issue(s)`, `${res.issues.length} vấn đề`);
  const tone = !res.valid ? 'error' : res.matched ? 'success' : 'warning';
  return {
    text: t(
      `Dry-run (safe, no execution) · ${matchText} · ${validText}`,
      `Mô phỏng (không thực thi) · ${matchText} · ${validText}`,
    ),
    tone,
  };
}
