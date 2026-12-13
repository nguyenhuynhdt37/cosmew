/** @jsxImportSource @opentui/solid */
import {englishHookText, type HookText} from './copy';
import {useTranslateText} from '../../contexts/ui-language';
import {createMemo, createSignal, onCleanup, onMount, Show} from 'solid-js';
import type {
  HookEventName,
  HookHandlerDefinition,
  HookInput,
  HooksManagerSnapshot,
  HookTestResult,
  HookValidationIssue,
  ManagedHookView,
} from '@cosmew/contracts';
import {
  OpenDialogErrorDetails,
  OpenDialogPrompt,
  safeText,
  type OpenDialogErrorAction,
  type OpenDialogErrorLine,
} from '../../ui';
import {formatHookScope, isHookUntrusted} from './configured-view';
import {formatDefinitionSummary} from './templates-view';

export type HookTestTarget =
  | {kind: 'saved'; hook: ManagedHookView}
  | {kind: 'draft'; id?: string; event: HookEventName; matcher?: string; definition: HookHandlerDefinition};

export interface HookTestViewProps {
  target: HookTestTarget;
  snapshot: HooksManagerSnapshot;
  initialMode?: 'dry-run' | 'live';
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  onRunTest: (opts: {live: boolean; sampleInput?: Partial<HookInput>}) => Promise<HookTestResult | undefined>;
  onBack: () => void;
}

function summarizeTarget(
  target: HookTestTarget,
  t: HookText = englishHookText,
): {
  event: HookEventName;
  matcher?: string;
  type: string;
  command: string;
  scopeLabel: string;
  untrusted: boolean;
} {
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

function defaultToolNameFor(event: HookEventName, matcher?: string): string {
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

function parseSampleInputValue(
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

/** Full-viewport scrollable Hook Test viewer built on OpenDialogErrorDetails (Dry-run + Sandboxed Live Test). */
export function HookTestView(props: HookTestViewProps) {
  const t = useTranslateText();
  const meta = () => summarizeTarget(props.target, t);
  const defaultTool = () => defaultToolNameFor(meta().event, meta().matcher);

  const [sampleRaw, setSampleRaw] = createSignal(defaultTool());
  const [editingSample, setEditingSample] = createSignal(false);
  const [sampleError, setSampleError] = createSignal('');
  const [running, setRunning] = createSignal<'dry-run' | 'live' | null>(null);
  const [result, setResult] = createSignal<HookTestResult | undefined>(undefined);

  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const canRunLive = () => Boolean(props.snapshot.enabled && !meta().untrusted);

  const executeTest = async (live: boolean, overrideRaw?: string) => {
    if (running() || props.busy) return;
    if (live && !canRunLive()) return;
    const built = parseSampleInputValue(overrideRaw ?? sampleRaw(), defaultTool(), t);
    if (!built.ok) {
      setSampleError(built.error);
      return;
    }
    setSampleError('');
    setRunning(live ? 'live' : 'dry-run');
    try {
      const res = await props.onRunTest({live, sampleInput: built.sampleInput});
      if (mounted && res) setResult(res);
    } finally {
      if (mounted) setRunning(null);
    }
  };

  onMount(() => {
    const startLive = props.initialMode === 'live' && canRunLive();
    void executeTest(startLive);
  });

  const summaryInfo = createMemo<{text: string; tone: 'success' | 'warning' | 'error' | 'accent'}>(() => {
    if (running() === 'live') {
      return {text: t('Running sandboxed live test…', 'Đang chạy thử trong sandbox…'), tone: 'accent'};
    }
    if (running() === 'dry-run') {
      return {
        text: t(
          'Evaluating dry-run matcher & validation (safe, no execution)…',
          'Đang mô phỏng quy tắc khớp và kiểm tra cấu hình…',
        ),
        tone: 'accent',
      };
    }
    const res = result();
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
  });

  const detailLines = createMemo<OpenDialogErrorLine[]>(() => {
    const m = meta();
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
          `Sample:     ${sampleRaw() ? safeText(sampleRaw()) : '(default)'}`,
          `Mẫu:            ${sampleRaw() ? safeText(sampleRaw()) : '(mặc định)'}`,
        ),
      },
    ];

    if (!props.snapshot.enabled) {
      lines.push(
        {text: ''},
        {
          text: t(
            `⚠ Live Test disabled in plan mode: ${safeText(props.snapshot.disabledReason ?? 'Hooks are paused in read-only plan mode.')}`,
            `⚠ Chế độ lập kế hoạch tắt chạy thử: ${safeText(props.snapshot.disabledReason ?? 'Hook tạm dừng trong chế độ chỉ đọc.')}`,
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

    const res = result();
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
  });

  const actions = createMemo<OpenDialogErrorAction[]>(() => [
    {
      id: 'run-live',
      title:
        running() === 'live'
          ? t('Running Live Test…', 'Đang chạy thử…')
          : t('Run Live Test (Sandboxed)', 'Chạy thử trong sandbox'),
      keybind: 'ctrl+l',
      chord: 'ctrl+l',
      tone: 'warning',
      disabled: Boolean(running()) || props.busy || !canRunLive(),
      onTrigger: () => {
        if (canRunLive()) void executeTest(true);
      },
    },
    {
      id: 'run-dry',
      title: running() === 'dry-run' ? t('Running Dry-run…', 'Đang mô phỏng…') : t('Dry-run', 'Mô phỏng'),
      keybind: 'ctrl+r',
      chord: 'ctrl+r',
      tone: 'path',
      disabled: Boolean(running()) || props.busy,
      onTrigger: () => void executeTest(false),
    },
    {
      id: 'sample-input',
      title: t('Sample Input', 'Đầu vào mẫu'),
      keybind: 'ctrl+i',
      chord: 'ctrl+i',
      disabled: Boolean(running()) || props.busy,
      onTrigger: () => {
        setSampleError('');
        setEditingSample(true);
      },
    },
  ]);

  return (
    <Show
      when={!editingSample()}
      fallback={
        <OpenDialogPrompt
          title={t('Sample Input for Hook Test', 'Đầu vào mẫu để chạy thử hook')}
          subtitle={meta().event}
          description={t(
            'Enter a tool name (e.g. Bash, Edit, Write) or a full HookInput JSON object.',
            'Nhập tên công cụ như Bash, Edit, Write hoặc đối tượng JSON HookInput đầy đủ.',
          )}
          placeholder={t(
            'Bash or {"toolName": "Bash", "toolInput": {"command": "ls"}}',
            'Bash hoặc {"toolName": "Bash", "toolInput": {"command": "ls"}}',
          )}
          initialValue={sampleRaw()}
          error={sampleError() || undefined}
          submitLabel={t('Run Dry-run', 'Chạy mô phỏng')}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onChange={() => setSampleError('')}
          onConfirm={val => {
            const parsed = parseSampleInputValue(val, defaultTool(), t);
            if (!parsed.ok) {
              setSampleError(parsed.error);
              return;
            }
            setSampleRaw(val.trim());
            setEditingSample(false);
            void executeTest(false, val.trim());
          }}
          onCancel={() => setEditingSample(false)}
        />
      }
    >
      <OpenDialogErrorDetails
        title={(() => {
          const m = meta();
          return t(
            `Test · ${m.event}${m.matcher ? ` · ${safeText(m.matcher)}` : ''}`,
            `Chạy thử · ${m.event}${m.matcher ? ` · ${safeText(m.matcher)}` : ''}`,
          );
        })()}
        subtitle={meta().scopeLabel}
        summary={summaryInfo().text}
        summaryTone={summaryInfo().tone}
        lines={detailLines()}
        actions={actions()}
        width={props.width}
        embedded={props.embedded}
        isActive={props.isActive}
        onClose={props.onBack}
      />
    </Show>
  );
}

export interface HookValidateViewProps {
  title: string;
  subtitle?: string;
  ok: boolean;
  message?: string;
  issues: readonly HookValidationIssue[];
  width: number;
  embedded?: boolean;
  isActive: boolean;
  onClose: () => void;
}

/** Full-viewport scrollable validation report built on OpenDialogErrorDetails. */
export function HookValidateView(props: HookValidateViewProps) {
  const t = useTranslateText();
  const lines = createMemo<OpenDialogErrorLine[]>(() => {
    if (props.issues.length === 0) {
      return [
        {
          text: props.message
            ? safeText(props.message)
            : t('All schema and policy checks passed.', 'Đã qua mọi kiểm tra cấu trúc và quy tắc.'),
          tone: 'success',
        },
      ];
    }
    return props.issues.map(issue => ({
      text: `[${issue.severity.toUpperCase()}] ${safeText(issue.message)}`,
      tone: issue.severity === 'error' ? 'error' : 'warning',
    }));
  });

  return (
    <OpenDialogErrorDetails
      title={props.title}
      subtitle={props.subtitle}
      summary={
        props.ok && props.issues.length === 0
          ? t('Validation passed ✓', 'Kiểm tra thành công ✓')
          : t(
              `${props.issues.length || 1} validation issue${props.issues.length === 1 ? '' : 's'} found`,
              `Phát hiện ${props.issues.length || 1} vấn đề khi kiểm tra`,
            )
      }
      summaryTone={props.ok && props.issues.length === 0 ? 'success' : 'warning'}
      lines={lines()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onClose}
    />
  );
}
