/** @jsxImportSource @opentui/solid */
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

function summarizeTarget(target: HookTestTarget): {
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
      scopeLabel: formatHookScope(h),
      untrusted: isHookUntrusted(h),
    };
  }
  const summary = formatDefinitionSummary(target.definition);
  return {
    event: target.event,
    matcher: target.matcher,
    type: target.definition.type,
    command: summary.body,
    scopeLabel: 'Unsaved draft',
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
): {ok: true; sampleInput?: Partial<HookInput>} | {ok: false; error: string} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {ok: true, sampleInput: fallbackToolName ? {toolName: fallbackToolName} : undefined};
  }
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {ok: false, error: 'Sample input JSON must be an object (e.g. {"toolName":"Bash"}).'};
      }
      return {ok: true, sampleInput: parsed as Partial<HookInput>};
    } catch {
      return {ok: false, error: 'Invalid JSON syntax in sample input.'};
    }
  }
  return {ok: true, sampleInput: {toolName: trimmed}};
}

/** Full-viewport scrollable Hook Test viewer built on OpenDialogErrorDetails (Dry-run + Sandboxed Live Test). */
export function HookTestView(props: HookTestViewProps) {
  const meta = () => summarizeTarget(props.target);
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
    const built = parseSampleInputValue(overrideRaw ?? sampleRaw(), defaultTool());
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
      return {text: 'Running sandboxed live test…', tone: 'accent'};
    }
    if (running() === 'dry-run') {
      return {text: 'Evaluating dry-run matcher & validation (safe, no execution)…', tone: 'accent'};
    }
    const res = result();
    if (!res) {
      return {text: 'No test result yet. Press Ctrl+R for dry-run or Ctrl+L for sandboxed live test.', tone: 'warning'};
    }
    if (res.mode === 'live') {
      const verdict = res.executed
        ? res.blocked
          ? `Decision: BLOCKED${res.reason ? ` (${safeText(res.reason)})` : ''}`
          : 'Decision: ALLOWED'
        : `Not executed${res.reason ? ` (${safeText(res.reason)})` : ''}`;
      const exitPart = res.exitCode !== undefined && res.exitCode !== null ? ` · Exit ${res.exitCode}` : '';
      const sandboxPart = res.sandboxed === true ? 'Sandboxed ✓' : res.sandboxed === false ? 'Unsandboxed' : 'Live';
      const tone =
        !res.valid || res.blocked || (res.exitCode !== undefined && res.exitCode !== null && res.exitCode !== 0)
          ? 'error'
          : res.executed
            ? 'success'
            : 'warning';
      return {text: `Live Test (${sandboxPart}) · ${verdict}${exitPart}`, tone};
    }
    const matchText = res.matched ? 'Matched ✓' : 'Not matched ✕';
    const validText = res.valid ? 'Valid ✓' : `${res.issues.length} issue(s)`;
    const tone = !res.valid ? 'error' : res.matched ? 'success' : 'warning';
    return {text: `Dry-run (safe, no execution) · ${matchText} · ${validText}`, tone};
  });

  const detailLines = createMemo<OpenDialogErrorLine[]>(() => {
    const m = meta();
    const lines: OpenDialogErrorLine[] = [
      {text: `Event:      ${m.event}`, tone: 'accent', bold: true},
      {text: `Scope:      ${m.scopeLabel}`},
      {text: `Type:       ${m.type}`},
      {text: `Matcher:    ${m.matcher ? safeText(m.matcher) : 'All targets (no matcher)'}`},
      {text: `Handler:    ${safeText(m.command)}`},
      {text: `Sample:     ${sampleRaw() ? safeText(sampleRaw()) : '(default)'}`},
    ];

    if (!props.snapshot.enabled) {
      lines.push(
        {text: ''},
        {
          text: `⚠ Live Test disabled in plan mode: ${safeText(props.snapshot.disabledReason ?? 'Hooks are paused in read-only plan mode.')}`,
          tone: 'warning',
          bold: true,
        },
      );
    } else if (m.untrusted) {
      lines.push(
        {text: ''},
        {
          text: '⚠ Live Test disabled for untrusted hook — approve SHA-256 trust in /permissions or /plugin first.',
          tone: 'warning',
          bold: true,
        },
      );
    }

    const res = result();
    if (!res) return lines;

    lines.push({text: ''}, {text: 'Result', tone: 'accent', bold: true});
    lines.push({
      text: `Mode:       ${res.mode === 'live' ? 'Live execution' : 'Dry-run (safe, no execution)'}`,
    });
    lines.push({
      text: `Matcher:    ${res.matched ? 'Matched ✓' : 'Not matched ✕'}${res.matchReason ? ` — ${safeText(res.matchReason)}` : ''}`,
      tone: res.matched ? 'success' : 'warning',
    });
    lines.push({
      text: `Validation: ${res.valid ? 'Valid ✓' : `${res.issues.length} issue(s)`}`,
      tone: res.valid ? 'success' : 'error',
    });

    if (res.executed) {
      lines.push({
        text: `Decision:   ${res.blocked ? `Blocked${res.reason ? ` (${safeText(res.reason)})` : ''}` : 'Allowed (continue)'}`,
        tone: res.blocked ? 'error' : 'success',
      });
    } else if (res.mode === 'live') {
      lines.push({
        text: `Executed:   No${res.reason ? ` (${safeText(res.reason)})` : ''}`,
        tone: 'warning',
      });
    }

    if (res.sandboxed !== undefined) {
      lines.push({
        text: `Sandbox:    ${res.sandboxed ? 'Sandboxed ✓' : 'Unsandboxed'}`,
        tone: res.sandboxed ? 'success' : 'warning',
      });
    }
    if (res.exitCode !== undefined && res.exitCode !== null) {
      lines.push({
        text: `Exit code:  ${res.exitCode}`,
        tone: res.exitCode === 0 ? 'success' : 'error',
      });
    }
    if (res.durationMs !== undefined) {
      lines.push({text: `Duration:   ${res.durationMs}ms`});
    }
    if (res.statusMessage) {
      lines.push({text: `Status:     ${safeText(res.statusMessage)}`});
    }

    if (res.issues.length > 0) {
      lines.push({text: ''}, {text: 'Validation Issues', tone: 'warning', bold: true});
      for (const issue of res.issues) {
        lines.push({
          text: `  [${issue.severity}] ${safeText(issue.message)}`,
          tone: issue.severity === 'error' ? 'error' : 'warning',
        });
      }
    }

    if (res.additionalContext) {
      lines.push({text: ''}, {text: 'Additional Context', tone: 'path', bold: true});
      for (const part of safeText(res.additionalContext).split('\n')) {
        lines.push({text: `  ${part}`});
      }
    }

    if (res.updatedInput !== undefined) {
      lines.push({text: ''}, {text: 'Updated Input', tone: 'path', bold: true});
      for (const part of JSON.stringify(res.updatedInput, null, 2).split('\n')) {
        lines.push({text: `  ${safeText(part)}`});
      }
    }

    if (res.stdout) {
      lines.push({text: ''}, {text: 'Stdout (redacted)', tone: 'success', bold: true});
      for (const part of safeText(res.stdout).split('\n')) {
        lines.push({text: `  ${part}`, tone: 'success'});
      }
    }

    if (res.stderr) {
      lines.push({text: ''}, {text: 'Stderr (redacted)', tone: 'warning', bold: true});
      for (const part of safeText(res.stderr).split('\n')) {
        lines.push({text: `  ${part}`, tone: 'warning'});
      }
    }

    return lines;
  });

  const actions = createMemo<OpenDialogErrorAction[]>(() => [
    {
      id: 'run-live',
      title: running() === 'live' ? 'Running Live Test…' : 'Run Live Test (Sandboxed)',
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
      title: running() === 'dry-run' ? 'Running Dry-run…' : 'Dry-run',
      keybind: 'ctrl+r',
      chord: 'ctrl+r',
      tone: 'path',
      disabled: Boolean(running()) || props.busy,
      onTrigger: () => void executeTest(false),
    },
    {
      id: 'sample-input',
      title: 'Sample Input',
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
          title="Sample Input for Hook Test"
          subtitle={meta().event}
          description="Enter a tool name (e.g. Bash, Edit, Write) or a full HookInput JSON object."
          placeholder='Bash or {"toolName": "Bash", "toolInput": {"command": "ls"}}'
          initialValue={sampleRaw()}
          error={sampleError() || undefined}
          submitLabel="Run Dry-run"
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onChange={() => setSampleError('')}
          onConfirm={val => {
            const parsed = parseSampleInputValue(val, defaultTool());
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
          return `Test · ${m.event}${m.matcher ? ` · ${safeText(m.matcher)}` : ''}`;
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
  const lines = createMemo<OpenDialogErrorLine[]>(() => {
    if (props.issues.length === 0) {
      return [
        {text: props.message ? safeText(props.message) : 'All schema and policy checks passed.', tone: 'success'},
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
          ? 'Validation passed ✓'
          : `${props.issues.length || 1} validation issue${props.issues.length === 1 ? '' : 's'} found`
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
