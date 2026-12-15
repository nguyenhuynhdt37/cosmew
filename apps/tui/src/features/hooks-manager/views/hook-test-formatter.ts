import type {HooksManagerSnapshot, HookTestResult} from '@cosmew/contracts';
import {safeText} from '../../../ui/primitives/text-layout';
import type {OpenDialogErrorLine} from '../../../ui/dialog/open-dialog-error';
import type {HookText} from '../copy';
import type {HookTestMeta} from './hook-test-helpers';

export function buildTestDetailLines(
  m: HookTestMeta,
  sampleRaw: string,
  snapshot: HooksManagerSnapshot,
  res: HookTestResult | undefined,
  t: HookText,
): OpenDialogErrorLine[] {
  const lines: OpenDialogErrorLine[] = [
    {text: t(`Event:      ${m.event}`, `Sự kiện:        ${m.event}`), tone: 'accent', bold: true},
    {text: t(`Scope:      ${m.scopeLabel}`, `Phạm vi:        ${m.scopeLabel}`)},
    {text: t(`Type:       ${m.type}`, `Loại:           ${m.type}`)},
    {
      text: t(
        `Matcher:    ${m.matcher ? safeText(m.matcher) : 'All targets (no matcher)'}`,
        `Quy tắc khớp:   ${m.matcher ? safeText(m.matcher) : 'mọi đối tượng'}`,
      ),
    },
    {text: t(`Handler:    ${safeText(m.command)}`, `Bộ xử lý:       ${safeText(m.command)}`)},
    {
      text: t(
        `Sample:     ${sampleRaw ? safeText(sampleRaw) : '(default)'}`,
        `Mẫu:            ${sampleRaw ? safeText(sampleRaw) : '(mặc định)'}`,
      ),
    },
  ];

  if (!snapshot.enabled) {
    lines.push(
      {text: ''},
      {
        text: t(
          `⚠ Live Test disabled in plan mode: ${safeText(snapshot.disabledReason ?? 'Hooks are paused in read-only plan mode.')}`,
          `⚠ Chế độ lập kế hoạch tắt chạy thử: ${safeText(snapshot.disabledReason ?? 'Hook tạm dừng trong chế độ chỉ đọc.')}`,
        ),
        tone: 'warning',
        bold: true,
      },
    );
  } else if (m.untrusted) {
    lines.push(
      {text: ''},
      {
        text: t(
          '⚠ Live Test disabled for untrusted hook — approve SHA-256 trust in /permissions or /plugin first.',
          '⚠ Chưa thể chạy thử hook chưa được tin cậy. Hãy duyệt mã băm SHA-256 trong /permissions hoặc /plugin.',
        ),
        tone: 'warning',
        bold: true,
      },
    );
  }

  if (!res) return lines;

  lines.push({text: ''}, {text: t('Result', 'Kết quả'), tone: 'accent', bold: true});
  lines.push({
    text: t(
      `Mode:       ${res.mode === 'live' ? 'Live execution' : 'Dry-run (safe, no execution)'}`,
      `Chế độ:         ${res.mode === 'live' ? 'Chạy thực tế' : 'Mô phỏng (không thực thi)'}`,
    ),
  });
  lines.push({
    text: t(
      `Matcher:    ${res.matched ? 'Matched ✓' : 'Not matched ✕'}${res.matchReason ? ` — ${safeText(res.matchReason)}` : ''}`,
      `Quy tắc khớp:   ${res.matched ? 'Khớp ✓' : 'Không khớp ✕'}${res.matchReason ? ` — ${safeText(res.matchReason)}` : ''}`,
    ),
    tone: res.matched ? 'success' : 'warning',
  });
  lines.push({
    text: t(
      `Validation: ${res.valid ? 'Valid ✓' : `${res.issues.length} issue(s)`}`,
      `Kiểm tra:       ${res.valid ? 'Hợp lệ ✓' : `${res.issues.length} vấn đề`}`,
    ),
    tone: res.valid ? 'success' : 'error',
  });

  if (res.executed) {
    lines.push({
      text: t(
        `Decision:   ${res.blocked ? `Blocked${res.reason ? ` (${safeText(res.reason)})` : ''}` : 'Allowed (continue)'}`,
        `Quyết định:     ${res.blocked ? `Đã chặn${res.reason ? ` (${safeText(res.reason)})` : ''}` : 'Cho phép (tiếp tục)'}`,
      ),
      tone: res.blocked ? 'error' : 'success',
    });
  } else if (res.mode === 'live') {
    lines.push({
      text: t(
        `Executed:   No${res.reason ? ` (${safeText(res.reason)})` : ''}`,
        `Đã thực thi:    Chưa${res.reason ? ` (${safeText(res.reason)})` : ''}`,
      ),
      tone: 'warning',
    });
  }

  if (res.sandboxed !== undefined) {
    lines.push({
      text: t(
        `Sandbox:    ${res.sandboxed ? 'Sandboxed ✓' : 'Unsandboxed'}`,
        `Sandbox:        ${res.sandboxed ? 'Có sandbox ✓' : 'Không có sandbox'}`,
      ),
      tone: res.sandboxed ? 'success' : 'warning',
    });
  }
  if (res.exitCode !== undefined && res.exitCode !== null) {
    lines.push({
      text: t(`Exit code:  ${res.exitCode}`, `Mã thoát:       ${res.exitCode}`),
      tone: res.exitCode === 0 ? 'success' : 'error',
    });
  }
  if (res.durationMs !== undefined) {
    lines.push({text: t(`Duration:   ${res.durationMs}ms`, `Thời lượng:     ${res.durationMs} ms`)});
  }
  if (res.statusMessage) {
    lines.push({
      text: t(`Status:     ${safeText(res.statusMessage)}`, `Trạng thái:     ${safeText(res.statusMessage)}`),
    });
  }

  if (res.issues.length > 0) {
    lines.push({text: ''}, {text: t('Validation Issues', 'Lỗi kiểm tra'), tone: 'warning', bold: true});
    for (const issue of res.issues) {
      lines.push({
        text: `  [${issue.severity}] ${safeText(issue.message)}`,
        tone: issue.severity === 'error' ? 'error' : 'warning',
      });
    }
  }

  if (res.additionalContext) {
    lines.push({text: ''}, {text: t('Additional Context', 'Ngữ cảnh bổ sung'), tone: 'path', bold: true});
    for (const part of safeText(res.additionalContext).split('\n')) {
      lines.push({text: `  ${part}`});
    }
  }

  if (res.updatedInput !== undefined) {
    lines.push({text: ''}, {text: t('Updated Input', 'Đầu vào đã cập nhật'), tone: 'path', bold: true});
    for (const part of JSON.stringify(res.updatedInput, null, 2).split('\n')) {
      lines.push({text: `  ${safeText(part)}`});
    }
  }

  if (res.stdout) {
    lines.push(
      {text: ''},
      {text: t('Stdout (redacted)', 'Stdout (đã che dữ liệu nhạy cảm)'), tone: 'success', bold: true},
    );
    for (const part of safeText(res.stdout).split('\n')) {
      lines.push({text: `  ${part}`, tone: 'success'});
    }
  }

  if (res.stderr) {
    lines.push(
      {text: ''},
      {text: t('Stderr (redacted)', 'Stderr (đã che dữ liệu nhạy cảm)'), tone: 'warning', bold: true},
    );
    for (const part of safeText(res.stderr).split('\n')) {
      lines.push({text: `  ${part}`, tone: 'warning'});
    }
  }

  return lines;
}
