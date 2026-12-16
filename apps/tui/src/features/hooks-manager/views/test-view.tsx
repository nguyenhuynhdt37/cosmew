/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, onCleanup, onMount, Show} from 'solid-js';
import type {HookInput, HooksManagerSnapshot, HookTestResult, HookValidationIssue} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {
  OpenDialogErrorDetails,
  type OpenDialogErrorAction,
  type OpenDialogErrorLine,
} from '../../../ui/dialog/open-dialog-error';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {safeText} from '../../../ui/primitives/text-line';
import type {HookTestTarget} from '../types';
import {buildTestDetailLines} from './hook-test-formatter';
import {buildTestSummaryInfo, defaultToolNameFor, parseSampleInputValue, summarizeTarget} from './hook-test-helpers';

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

/** Trình xem Hook Test toàn viewport cuộn được dựng trên OpenDialogErrorDetails (Dry-run + Sandboxed Live Test). */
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

  const summaryInfo = createMemo(() => buildTestSummaryInfo(running(), result(), t));
  const detailLines = createMemo(() => buildTestDetailLines(meta(), sampleRaw(), props.snapshot, result(), t));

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

/** Báo cáo kiểm tra hợp lệ toàn viewport cuộn được dựng trên OpenDialogErrorDetails. */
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
