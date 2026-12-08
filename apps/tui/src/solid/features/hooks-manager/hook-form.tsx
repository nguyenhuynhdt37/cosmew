/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Match, onCleanup, onMount, Show, Switch} from 'solid-js';
import {
  HOOK_EVENTS,
  HOOK_EVENT_DESCRIPTIONS,
  HOOK_EVENTS_WITH_MATCHERS,
  HOOK_NO_MCP_EVENTS,
  HOOK_NO_MODEL_EVAL_EVENTS,
  HOOK_SHORT_TIMEOUT_EVENTS,
  HOOK_UNBLOCKABLE_EVENTS,
  validateHookHttpUrl,
  type HookEventName,
  type HookFailurePolicy,
  type HookHandlerDefinition,
  type HookHandlerType,
  type HookImportCandidate,
  type HookSettingsScope,
  type ManagedHookView,
} from '@cosmew/contracts';
import {
  OpenDialogPrompt,
  OpenDialogSelect,
  safeText,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
} from '../../ui';
import type {UiThemeToken} from '../../ui/ui-theme';

const MATCHER_EVENT_SET: ReadonlySet<HookEventName> = new Set(HOOK_EVENTS_WITH_MATCHERS);
const HANDLER_TYPES: readonly HookHandlerType[] = ['command', 'http', 'prompt', 'agent', 'mcp_tool'];
const SCOPES: readonly HookSettingsScope[] = ['user', 'local', 'project'];

const MCP_SERVER_RE = /^[A-Za-z0-9_-]{1,32}$/;
const MCP_TOOL_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_VAR_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export interface HookFormDraftPreset {
  scope?: HookSettingsScope;
  event?: HookEventName;
  matcher?: string;
  definition?: HookHandlerDefinition;
  sourceLabel?: string;
}

export interface HookFormSavePayload {
  mode: 'add' | 'edit';
  id?: string;
  scope: HookSettingsScope;
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
}

export type AddHookChoice = 'builder' | 'paste-json';

export interface AddHookChoiceViewProps {
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  onChoose: (choice: AddHookChoice) => void;
  onBack: () => void;
}

/** 2-option OpenCode Action Sheet opened by Ctrl+A: Quick Hook Builder or Paste JSON Snippet. */
export function AddHookChoiceView(props: AddHookChoiceViewProps) {
  const options: readonly OpenDialogSelectOption<AddHookChoice>[] = [
    {
      id: 'builder',
      value: 'builder',
      title: 'Quick Hook Builder',
      description: 'Configure event, matcher, command / HTTP / prompt / agent / MCP & scope step-by-step',
      footer: 'Builder →',
      footerTone: 'accent',
    },
    {
      id: 'paste-json',
      value: 'paste-json',
      title: 'Paste JSON Snippet',
      description: 'Paste Claude Code or Cosmew hooks JSON and import immediately',
      footer: 'JSON →',
      footerTone: 'path',
    },
  ];

  return (
    <OpenDialogSelect<AddHookChoice>
      title="Add Hook"
      subtitle="Choose how to create a lifecycle hook"
      filterable={false}
      options={options}
      detailLines={active =>
        active?.value === 'paste-json'
          ? [
              'Supports full {"hooks": {"PreToolUse": [...]}} or event-map {"PreToolUse": [...]} JSON.',
              'Parses and validates all hooks before writing to User or Local settings.',
            ]
          : [
              'Guided 1-column builder for command, HTTP webhook, prompt, agent, and MCP tool hooks.',
              'User scope activates immediately; Local/Project scope requires SHA-256 trust in /permissions.',
            ]
      }
      selectLabel="open"
      closeLabel="esc back"
      onSelect={opt => {
        if (!props.busy) props.onChoose(opt.value);
      }}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}

export interface PasteJsonHookViewProps {
  initialText?: string;
  autoParse?: boolean;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  onParseSnippet: (text: string) => Promise<{candidates: HookImportCandidate[]; problems: string[]}>;
  onImportParsed: (
    scope: HookSettingsScope,
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => void;
  onBack: () => void;
}

type PasteSaveChoice = 'user' | 'local' | 'edit';

/** Multiline JSON snippet paste & parse flow built on OpenDialogPrompt + OpenDialogSelect. */
export function PasteJsonHookView(props: PasteJsonHookViewProps) {
  const [snippet, setSnippet] = createSignal(props.initialText ?? '');
  const [parsing, setParsing] = createSignal(false);
  const [errorText, setErrorText] = createSignal('');
  const [candidates, setCandidates] = createSignal<HookImportCandidate[]>([]);
  const [problems, setProblems] = createSignal<string[]>([]);
  const [reviewing, setReviewing] = createSignal(false);

  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const runParse = async (rawText: string) => {
    const trimmed = rawText.trim();
    setSnippet(rawText);
    if (!trimmed) {
      setErrorText('Paste a JSON hooks snippet first (e.g. {"hooks": {"PreToolUse": [...]}}).');
      return;
    }
    setParsing(true);
    setErrorText('');
    setProblems([]);
    try {
      const res = await props.onParseSnippet(trimmed);
      if (!mounted) return;
      setCandidates(res.candidates);
      setProblems(res.problems);
      if (res.candidates.length > 0) {
        setReviewing(true);
      } else {
        setErrorText(res.problems[0] ?? 'No valid hook entries were found in that JSON snippet.');
      }
    } finally {
      if (mounted) setParsing(false);
    }
  };

  onMount(() => {
    if (props.autoParse && props.initialText?.trim()) {
      void runParse(props.initialText);
    }
  });

  const reviewOptions = createMemo<OpenDialogSelectOption<PasteSaveChoice>[]>(() => {
    const count = candidates().length;
    const noun = count === 1 ? 'hook' : 'hooks';
    return [
      {
        id: 'save-user',
        value: 'user',
        title: `Save ${count} ${noun} to User (~/.cosmew/settings.json)`,
        category: 'Destination Scope',
        description: 'Personal settings — active immediately',
        footer: 'Active now',
        footerTone: 'success',
        disabled: props.busy,
      },
      {
        id: 'save-local',
        value: 'local',
        title: `Save ${count} ${noun} to Local (.cosmew/settings.local.json)`,
        category: 'Destination Scope',
        description: 'Repository local — requires SHA-256 trust in /permissions',
        footer: 'SHA-256 trust',
        footerTone: 'warning',
        disabled: props.busy,
      },
      {
        id: 'edit-json',
        value: 'edit',
        title: 'Edit JSON Snippet',
        category: 'Options',
        description: 'Return to multiline JSON prompt and modify snippet',
        footer: 'Back',
        footerTone: 'dim',
        disabled: props.busy,
      },
    ];
  });

  const reviewDetailLines = createMemo<readonly string[]>(() => {
    const list = candidates();
    const lines: string[] = [];
    for (const item of list.slice(0, 2)) {
      lines.push(
        `• ${item.event}${item.matcher ? ` (${safeText(item.matcher)})` : ''} · ${item.definition.type} · ${safeText(item.summary)}`,
      );
    }
    if (list.length > 2) {
      lines.push(`… +${list.length - 2} more parsed ${list.length - 2 === 1 ? 'hook' : 'hooks'}`);
    } else if (problems().length > 0) {
      lines.push(`⚠ ${safeText(problems()[0]!)}`);
    }
    return lines.slice(0, 3);
  });

  const handleReviewSelect = (opt: OpenDialogSelectOption<PasteSaveChoice>) => {
    if (props.busy) return;
    if (opt.value === 'edit') {
      setReviewing(false);
      return;
    }
    const items = candidates().map(c => ({
      event: c.event,
      ...(c.matcher ? {matcher: c.matcher} : {}),
      definition: c.definition,
    }));
    if (items.length > 0) {
      props.onImportParsed(opt.value, items);
    }
  };

  return (
    <Show
      when={reviewing()}
      fallback={
        <OpenDialogPrompt
          title="Paste Hook JSON Snippet"
          subtitle="Claude Code or Cosmew JSON"
          description='Paste {"hooks": {"PreToolUse": [...]}} or {"PreToolUse": [...]}. Press Enter to parse, Shift+Enter for newline.'
          placeholder='{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "echo done"}]}]}}'
          initialValue={snippet()}
          multiline
          maxLength={65536}
          submitLabel="Parse JSON"
          error={errorText() || undefined}
          busy={parsing() || props.busy}
          busyText={parsing() ? 'Parsing JSON snippet…' : 'Saving…'}
          actions={[
            {
              id: 'clear',
              title: 'clear',
              keybind: 'ctrl+u',
              chord: 'ctrl+u',
              onTrigger: ({setValue}) => {
                setValue('');
                setSnippet('');
                setErrorText('');
              },
            },
          ]}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onChange={val => {
            setSnippet(val);
            if (errorText()) setErrorText('');
          }}
          onConfirm={val => void runParse(val)}
          onCancel={props.onBack}
        />
      }
    >
      <OpenDialogSelect<PasteSaveChoice>
        title={`Parsed ${candidates().length} ${candidates().length === 1 ? 'hook' : 'hooks'} from JSON`}
        subtitle="Choose scope to save"
        filterable={false}
        options={reviewOptions()}
        detailLines={() => reviewDetailLines()}
        notice={
          problems().length > 0
            ? {text: `${problems().length} warning(s): ${safeText(problems()[0]!)}`, tone: 'warning'}
            : undefined
        }
        selectLabel="save"
        closeLabel="esc edit"
        onSelect={handleReviewSelect}
        width={props.width}
        embedded={props.embedded}
        isActive={props.isActive}
        onClose={() => setReviewing(false)}
      />
    </Show>
  );
}

type FieldId =
  | 'scope'
  | 'event'
  | 'matcher'
  | 'handlerType'
  | 'command'
  | 'httpUrl'
  | 'httpHeaders'
  | 'httpEnvVars'
  | 'prompt'
  | 'model'
  | 'mcpServer'
  | 'mcpTool'
  | 'mcpInput'
  | 'statusMessage'
  | 'timeout'
  | 'async'
  | 'onFailure'
  | 'enabled'
  | 'action-save'
  | 'action-test';

type BuilderSubView =
  | {kind: 'main'}
  | {kind: 'event-picker'}
  | {kind: 'scope-picker'}
  | {kind: 'type-picker'}
  | {
      kind: 'text-prompt';
      fieldId: FieldId;
      label: string;
      placeholder: string;
      description: string;
      multiline?: boolean;
    };

function matcherSuggestion(event: HookEventName): string {
  switch (event) {
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PermissionRequest':
      return 'e.g. Bash or Edit|Write|apply_patch (empty = all)';
    case 'Notification':
      return 'e.g. permission_prompt|turn_completed (empty = all)';
    case 'SessionStart':
      return 'e.g. startup|resume (empty = all)';
    case 'SessionEnd':
      return 'e.g. exit|close (empty = all)';
    case 'PreCompact':
    case 'PostCompact':
      return 'e.g. manual|auto (empty = all)';
    case 'ConfigChange':
      return 'e.g. user_settings|project_settings (empty = all)';
    default:
      return 'Regex/pattern (empty = all)';
  }
}

function defaultTimeoutFor(event: HookEventName, type: HookHandlerType): number {
  if (HOOK_SHORT_TIMEOUT_EVENTS.has(event)) return 3;
  if (type === 'agent') return 60;
  if (type === 'prompt') return 30;
  return 10;
}

function maxTimeoutFor(event: HookEventName, type: HookHandlerType): number {
  if (HOOK_SHORT_TIMEOUT_EVENTS.has(event)) return 5;
  if (type === 'agent') return 120;
  return 60;
}

function formatHeadersForEdit(headers?: Record<string, string>): string {
  if (!headers) return '';
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

function parseHeadersText(raw: string): {ok: true; headers?: Record<string, string>} | {ok: false; error: string} {
  const trimmed = raw.trim();
  if (!trimmed) return {ok: true, headers: undefined};
  const parts = trimmed
    .split(/[;\n]/)
    .map(p => p.trim())
    .filter(Boolean);
  if (parts.length > 24) return {ok: false, error: 'Too many HTTP headers (maximum 24).'};
  const out: Record<string, string> = {};
  for (const part of parts) {
    const sep = part.indexOf(':');
    if (sep <= 0) return {ok: false, error: `Invalid header "${part}". Use "Header-Name: value" separated by ";".`};
    const key = part.slice(0, sep).trim();
    const val = part.slice(sep + 1).trim();
    if (!HEADER_NAME_RE.test(key) || FORBIDDEN_KEYS.has(key) || FORBIDDEN_HEADERS.has(key.toLowerCase())) {
      return {ok: false, error: `Invalid or forbidden HTTP header name "${key}".`};
    }
    out[key] = val;
  }
  return {ok: true, headers: Object.keys(out).length ? out : undefined};
}

function parseEnvVarsText(raw: string): {ok: true; vars?: string[]} | {ok: false; error: string} {
  const trimmed = raw.trim();
  if (!trimmed) return {ok: true, vars: undefined};
  const items = trimmed
    .split(/[,\s]+/)
    .map(item => item.trim())
    .filter(Boolean);
  const unique = [...new Set(items)];
  if (unique.length > 32) return {ok: false, error: 'Too many allowedEnvVars (maximum 32).'};
  for (const name of unique) {
    if (!ENV_VAR_RE.test(name)) {
      return {ok: false, error: `Invalid env var name "${name}" (must match [A-Za-z_][A-Za-z0-9_]*).`};
    }
  }
  return {ok: true, vars: unique.length ? unique : undefined};
}

function deriveInitialValues(mode: 'add' | 'edit', hook?: ManagedHookView, preset?: HookFormDraftPreset) {
  const def = mode === 'edit' ? hook?.definition : preset?.definition;
  const rawScope = mode === 'edit' ? hook?.scope : preset?.scope;
  const scope: HookSettingsScope =
    rawScope === 'local' || rawScope === 'project' || rawScope === 'user' ? rawScope : 'user';
  const event: HookEventName = (mode === 'edit' ? hook?.event : preset?.event) ?? 'PreToolUse';
  const matcher = (mode === 'edit' ? hook?.matcher : preset?.matcher) ?? '';
  const handlerType: HookHandlerType = def?.type ?? (mode === 'edit' ? hook?.handlerType : undefined) ?? 'command';

  let command = '';
  let httpUrl = '';
  let httpHeaders = '';
  let httpEnvVars = '';
  let prompt = '';
  let model = '';
  let mcpServer = '';
  let mcpTool = '';
  let mcpInput = '';

  if (def) {
    if (def.type === 'command') command = def.command;
    else if (def.type === 'http') {
      httpUrl = def.url;
      httpHeaders = formatHeadersForEdit(def.headers);
      httpEnvVars = def.allowedEnvVars?.join(', ') ?? '';
    } else if (def.type === 'prompt' || def.type === 'agent') {
      prompt = def.prompt;
      model = def.model ?? '';
    } else if (def.type === 'mcp_tool') {
      mcpServer = def.server;
      mcpTool = def.tool;
      mcpInput = def.input ? JSON.stringify(def.input) : '';
    }
  } else if (mode === 'edit' && hook) {
    if (hook.handlerType === 'command') command = hook.command;
    else if (hook.handlerType === 'http') httpUrl = hook.command;
    else if (hook.handlerType === 'prompt' || hook.handlerType === 'agent') prompt = hook.command;
    else if (hook.handlerType === 'mcp_tool') {
      const [srv = '', tool = ''] = hook.command.split(/[/.:]/);
      mcpServer = srv;
      mcpTool = tool;
    }
  }

  const statusMessage = def?.statusMessage ?? (mode === 'edit' ? hook?.statusMessage : undefined) ?? '';
  const timeoutSec =
    def?.timeout !== undefined
      ? String(def.timeout)
      : mode === 'edit' && hook
        ? String(Math.max(1, Math.round(hook.timeoutMs / 1000)))
        : '';
  const isAsync = def && 'async' in def ? Boolean(def.async) : mode === 'edit' ? Boolean(hook?.async) : false;
  const onFailure: HookFailurePolicy = def?.onFailure ?? (mode === 'edit' ? hook?.onFailure : undefined) ?? 'continue';
  const enabled = mode === 'edit' ? (hook?.enabled ?? true) : def?.enabled !== false;

  return {
    scope,
    event,
    matcher,
    handlerType,
    command,
    httpUrl,
    httpHeaders,
    httpEnvVars,
    prompt,
    model,
    mcpServer,
    mcpTool,
    mcpInput,
    statusMessage,
    timeoutSec,
    isAsync,
    onFailure,
    enabled,
  };
}

export interface HookFormViewProps {
  mode: 'add' | 'edit';
  editingHook?: ManagedHookView;
  preset?: HookFormDraftPreset;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onSave: (payload: HookFormSavePayload) => void;
  onTestDraft: (draft: {
    id?: string;
    event: HookEventName;
    matcher?: string;
    definition: HookHandlerDefinition;
  }) => void;
  onOpenPasteJson?: () => void;
  onCancel: () => void;
}

/** 1-column OpenCode Quick Hook Builder built entirely on OpenDialogSelect + OpenDialogPrompt. */
export function HookFormView(props: HookFormViewProps) {
  const initial = deriveInitialValues(props.mode, props.editingHook, props.preset);

  const [scope, setScope] = createSignal<HookSettingsScope>(initial.scope);
  const [event, setEvent] = createSignal<HookEventName>(initial.event);
  const [matcher, setMatcher] = createSignal(initial.matcher);
  const [handlerType, setHandlerType] = createSignal<HookHandlerType>(initial.handlerType);
  const [command, setCommand] = createSignal(initial.command);
  const [httpUrl, setHttpUrl] = createSignal(initial.httpUrl);
  const [httpHeaders, setHttpHeaders] = createSignal(initial.httpHeaders);
  const [httpEnvVars, setHttpEnvVars] = createSignal(initial.httpEnvVars);
  const [prompt, setPrompt] = createSignal(initial.prompt);
  const [model, setModel] = createSignal(initial.model);
  const [mcpServer, setMcpServer] = createSignal(initial.mcpServer);
  const [mcpTool, setMcpTool] = createSignal(initial.mcpTool);
  const [mcpInput, setMcpInput] = createSignal(initial.mcpInput);
  const [statusMessage, setStatusMessage] = createSignal(initial.statusMessage);
  const [timeoutSec, setTimeoutSec] = createSignal(initial.timeoutSec);
  const [isAsync, setIsAsync] = createSignal(initial.isAsync);
  const [onFailure, setOnFailure] = createSignal<HookFailurePolicy>(initial.onFailure);
  const [enabled, setEnabled] = createSignal(initial.enabled);
  const [submitError, setSubmitError] = createSignal('');
  const [subView, setSubView] = createSignal<BuilderSubView>({kind: 'main'});

  createEffect(() => {
    const preset = props.preset;
    if (props.mode !== 'add' || !preset) return;
    const next = deriveInitialValues('add', undefined, preset);
    setScope(next.scope);
    setEvent(next.event);
    setMatcher(next.matcher);
    setHandlerType(next.handlerType);
    setCommand(next.command);
    setHttpUrl(next.httpUrl);
    setHttpHeaders(next.httpHeaders);
    setHttpEnvVars(next.httpEnvVars);
    setPrompt(next.prompt);
    setModel(next.model);
    setMcpServer(next.mcpServer);
    setMcpTool(next.mcpTool);
    setMcpInput(next.mcpInput);
    setStatusMessage(next.statusMessage);
    setTimeoutSec(next.timeoutSec);
    setIsAsync(next.isAsync);
    setOnFailure(next.onFailure);
    setEnabled(next.enabled);
    setSubmitError('');
    setSubView({kind: 'main'});
  });

  const supportsMatcher = () => MATCHER_EVENT_SET.has(event());
  const canBlockEvent = () => !HOOK_UNBLOCKABLE_EVENTS.has(event());
  const supportsAsync = () => handlerType() === 'command' || handlerType() === 'http';

  const buildValidatedDraft = ():
    {ok: true; definition: HookHandlerDefinition; matcher?: string} | {ok: false; errors: string[]} => {
    const errors: string[] = [];
    const ev = event();
    const type = handlerType();
    const trimmedMatcher = supportsMatcher() ? matcher().trim() || undefined : undefined;

    if (type === 'mcp_tool' && HOOK_NO_MCP_EVENTS.has(ev)) {
      errors.push(`mcp_tool hooks are not supported on ${ev}.`);
    }
    if ((type === 'prompt' || type === 'agent') && HOOK_NO_MODEL_EVAL_EVENTS.has(ev)) {
      errors.push(`${type} hooks are not supported on ${ev}.`);
    }

    let parsedTimeout: number | undefined;
    const rawTimeout = timeoutSec().trim();
    if (rawTimeout) {
      const n = Number(rawTimeout);
      const max = maxTimeoutFor(ev, type);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > max) {
        errors.push(`Timeout must be an integer between 1 and ${max} seconds for ${ev}/${type}.`);
      } else {
        parsedTimeout = n;
      }
    }

    const effectiveAsync = supportsAsync() && isAsync();
    const effectiveOnFailure: HookFailurePolicy =
      onFailure() === 'block' && canBlockEvent() && !effectiveAsync ? 'block' : 'continue';
    if (onFailure() === 'block' && !canBlockEvent()) {
      errors.push(`${ev} is observe-only and cannot use onFailure: "block".`);
    }
    if (onFailure() === 'block' && effectiveAsync) {
      errors.push('async: true cannot be combined with onFailure: "block".');
    }

    const trimmedStatus = statusMessage().trim();
    if (trimmedStatus.length > 160) {
      errors.push('Status message must be 160 characters or fewer.');
    }

    const shared = {
      ...(enabled() === false ? {enabled: false} : {}),
      ...(parsedTimeout !== undefined ? {timeout: parsedTimeout} : {}),
      ...(trimmedStatus ? {statusMessage: trimmedStatus} : {}),
      ...(effectiveOnFailure === 'block' ? {onFailure: 'block' as const} : {}),
    };

    let definition: HookHandlerDefinition | undefined;

    if (type === 'command') {
      const cmd = command().trim();
      if (!cmd) errors.push('Command is required.');
      else {
        definition = {
          type: 'command',
          command: cmd,
          ...(effectiveAsync ? {async: true} : {}),
          ...shared,
        };
      }
    } else if (type === 'http') {
      const rawUrl = httpUrl().trim();
      if (!rawUrl) {
        errors.push('HTTP URL is required (https://... or http://localhost...).');
      } else {
        const checked = validateHookHttpUrl(rawUrl);
        if (!checked.ok) {
          errors.push(`Invalid HTTP URL: ${checked.reason}.`);
        } else {
          const headersRes = parseHeadersText(httpHeaders());
          if (!headersRes.ok) errors.push(headersRes.error);
          const envRes = parseEnvVarsText(httpEnvVars());
          if (!envRes.ok) errors.push(envRes.error);
          if (headersRes.ok && envRes.ok) {
            definition = {
              type: 'http',
              url: checked.url.href,
              ...(headersRes.headers ? {headers: headersRes.headers} : {}),
              ...(envRes.vars ? {allowedEnvVars: envRes.vars} : {}),
              ...(effectiveAsync ? {async: true} : {}),
              ...shared,
            };
          }
        }
      }
    } else if (type === 'prompt' || type === 'agent') {
      const pr = prompt().trim();
      if (!pr) errors.push(`${type === 'agent' ? 'Agent prompt' : 'Prompt'} template is required.`);
      else {
        const m = model().trim();
        definition = {
          type,
          prompt: pr,
          ...(m ? {model: m} : {}),
          ...shared,
        };
      }
    } else if (type === 'mcp_tool') {
      const srv = mcpServer().trim();
      const tool = mcpTool().trim();
      if (!srv || !MCP_SERVER_RE.test(srv) || FORBIDDEN_KEYS.has(srv)) {
        errors.push('MCP Server must match [A-Za-z0-9_-]{1,32}.');
      }
      if (!tool || !MCP_TOOL_RE.test(tool) || FORBIDDEN_KEYS.has(tool)) {
        errors.push('MCP Tool must match [A-Za-z0-9_-]{1,64}.');
      }
      let parsedInput: Record<string, unknown> | undefined;
      const rawJson = mcpInput().trim();
      if (rawJson) {
        try {
          const val: unknown = JSON.parse(rawJson);
          if (!val || typeof val !== 'object' || Array.isArray(val)) {
            errors.push('MCP JSON input must be a JSON object (e.g. {"path": "."}).');
          } else {
            parsedInput = val as Record<string, unknown>;
          }
        } catch {
          errors.push('MCP JSON input is not valid JSON.');
        }
      }
      if (errors.length === 0) {
        definition = {
          type: 'mcp_tool',
          server: srv,
          tool,
          ...(parsedInput ? {input: parsedInput} : {}),
          ...shared,
        };
      }
    }

    if (errors.length > 0 || !definition) {
      return {ok: false, errors};
    }
    return {ok: true, definition, matcher: trimmedMatcher};
  };

  const handleSave = () => {
    if (props.busy) return;
    const built = buildValidatedDraft();
    if (!built.ok) {
      setSubmitError(built.errors[0] ?? 'Please complete all required fields.');
      return;
    }
    setSubmitError('');
    props.onSave({
      mode: props.mode,
      id: props.editingHook?.id,
      scope: scope(),
      event: event(),
      matcher: built.matcher,
      definition: built.definition,
    });
  };

  const handleTest = () => {
    if (props.busy) return;
    const built = buildValidatedDraft();
    if (!built.ok) {
      setSubmitError(built.errors[0] ?? 'Fix validation errors before running a test.');
      return;
    }
    setSubmitError('');
    props.onTestDraft({
      id: props.editingHook?.id,
      event: event(),
      matcher: built.matcher,
      definition: built.definition,
    });
  };

  const fieldValue = (id: FieldId): string => {
    switch (id) {
      case 'matcher':
        return matcher();
      case 'command':
        return command();
      case 'httpUrl':
        return httpUrl();
      case 'httpHeaders':
        return httpHeaders();
      case 'httpEnvVars':
        return httpEnvVars();
      case 'prompt':
        return prompt();
      case 'model':
        return model();
      case 'mcpServer':
        return mcpServer();
      case 'mcpTool':
        return mcpTool();
      case 'mcpInput':
        return mcpInput();
      case 'statusMessage':
        return statusMessage();
      case 'timeout':
        return timeoutSec();
      default:
        return '';
    }
  };

  const applyFieldValue = (id: FieldId, val: string) => {
    setSubmitError('');
    switch (id) {
      case 'matcher':
        setMatcher(val);
        break;
      case 'command':
        setCommand(val);
        break;
      case 'httpUrl':
        setHttpUrl(val);
        break;
      case 'httpHeaders':
        setHttpHeaders(val);
        break;
      case 'httpEnvVars':
        setHttpEnvVars(val);
        break;
      case 'prompt':
        setPrompt(val);
        break;
      case 'model':
        setModel(val);
        break;
      case 'mcpServer':
        setMcpServer(val);
        break;
      case 'mcpTool':
        setMcpTool(val);
        break;
      case 'mcpInput':
        setMcpInput(val);
        break;
      case 'statusMessage':
        setStatusMessage(val);
        break;
      case 'timeout':
        setTimeoutSec(val);
        break;
    }
    setSubView({kind: 'main'});
  };

  const cycleField = (id: FieldId) => {
    setSubmitError('');
    if (id === 'scope') {
      const idx = SCOPES.indexOf(scope());
      setScope(SCOPES[(idx + 1) % SCOPES.length]!);
      return;
    }
    if (id === 'handlerType') {
      const idx = HANDLER_TYPES.indexOf(handlerType());
      const next = HANDLER_TYPES[(idx + 1) % HANDLER_TYPES.length]!;
      setHandlerType(next);
      if (next !== 'command' && next !== 'http') setIsAsync(false);
      return;
    }
    if (id === 'async') {
      setIsAsync(prev => {
        const next = !prev;
        if (next) setOnFailure('continue');
        return next;
      });
      return;
    }
    if (id === 'onFailure') {
      if (!canBlockEvent() || (supportsAsync() && isAsync())) {
        setOnFailure('continue');
        return;
      }
      setOnFailure(prev => (prev === 'block' ? 'continue' : 'block'));
      return;
    }
    if (id === 'enabled') {
      setEnabled(prev => !prev);
    }
  };

  const activateField = (id: FieldId) => {
    if (props.busy) return;
    setSubmitError('');
    if (id === 'action-save') {
      handleSave();
      return;
    }
    if (id === 'action-test') {
      handleTest();
      return;
    }
    if (id === 'event') {
      setSubView({kind: 'event-picker'});
      return;
    }
    if (id === 'scope') {
      setSubView({kind: 'scope-picker'});
      return;
    }
    if (id === 'handlerType') {
      setSubView({kind: 'type-picker'});
      return;
    }
    if (id === 'async' || id === 'onFailure' || id === 'enabled') {
      cycleField(id);
      return;
    }

    const prompts: Partial<
      Record<FieldId, {label: string; placeholder: string; description: string; multiline?: boolean}>
    > = {
      matcher: {
        label: 'Matcher',
        placeholder: matcherSuggestion(event()),
        description: `Regex/tool matcher for ${event()}. Leave empty to match all targets.`,
      },
      command: {
        label: 'Command',
        placeholder: 'e.g. npx prettier --write "$FILE"',
        description: 'Shell command executed when the hook triggers.',
      },
      httpUrl: {
        label: 'HTTP Webhook URL',
        placeholder: 'https://hooks.example.com/events',
        description: 'HTTPS endpoint for public hosts, or http://localhost for local loopback.',
      },
      httpHeaders: {
        label: 'HTTP Headers',
        placeholder: 'Authorization: Bearer $WEBHOOK_TOKEN',
        description: 'Optional headers in "Key: Value" format separated by ";".',
      },
      httpEnvVars: {
        label: 'Allowed Env Vars',
        placeholder: 'WEBHOOK_TOKEN, SLACK_SECRET',
        description: 'Optional comma-separated env var names allowed for header interpolation.',
      },
      prompt: {
        label: handlerType() === 'agent' ? 'Agent Prompt' : 'Prompt',
        placeholder: 'Evaluate whether this action follows repository policy…',
        description: 'Prompt text evaluated when this hook fires.',
        multiline: true,
      },
      model: {
        label: 'Model Override',
        placeholder: 'Leave empty to use session default model',
        description: 'Optional model identifier override for this prompt/agent hook.',
      },
      mcpServer: {
        label: 'MCP Server',
        placeholder: 'e.g. github',
        description: 'Configured MCP server name matching [A-Za-z0-9_-]{1,32}.',
      },
      mcpTool: {
        label: 'MCP Tool',
        placeholder: 'e.g. create_comment',
        description: 'MCP tool name matching [A-Za-z0-9_-]{1,64}.',
      },
      mcpInput: {
        label: 'MCP JSON Input',
        placeholder: '{"strict": true}',
        description: 'Optional JSON object passed as input to the MCP tool.',
      },
      statusMessage: {
        label: 'Status Message',
        placeholder: 'Short progress label shown when hook runs',
        description: 'Optional message (max 160 chars) shown while the hook executes.',
      },
      timeout: {
        label: 'Timeout (seconds)',
        placeholder: `1..${maxTimeoutFor(event(), handlerType())}`,
        description: `Default ${defaultTimeoutFor(event(), handlerType())}s, maximum ${maxTimeoutFor(event(), handlerType())}s for ${event()}/${handlerType()}.`,
      },
    };
    const spec = prompts[id];
    if (spec) {
      setSubView({kind: 'text-prompt', fieldId: id, ...spec});
    }
  };

  const options = createMemo<OpenDialogSelectOption<FieldId>[]>(() => {
    const ev = event();
    const type = handlerType();
    const sc = scope();
    const rows: OpenDialogSelectOption<FieldId>[] = [
      {
        id: 'scope',
        value: 'scope',
        title: 'Scope',
        category: 'Trigger',
        description:
          sc === 'user'
            ? '~/.cosmew/settings.json — active immediately'
            : sc === 'local'
              ? '.cosmew/settings.local.json — SHA-256 trust required'
              : '.cosmew/settings.json — shared, SHA-256 trust required',
        footer: sc === 'user' ? 'User ✓' : sc === 'local' ? 'Local ⚠' : 'Project ⚠',
        footerTone: sc === 'user' ? 'success' : 'warning',
      },
      {
        id: 'event',
        value: 'event',
        title: 'Event',
        category: 'Trigger',
        description: HOOK_EVENT_DESCRIPTIONS[ev],
        footer: ev,
        footerTone: 'accent',
      },
    ];

    if (supportsMatcher()) {
      rows.push({
        id: 'matcher',
        value: 'matcher',
        title: 'Matcher',
        category: 'Trigger',
        description: matcher() ? safeText(matcher()) : matcherSuggestion(ev),
        footer: matcher() ? safeText(matcher()) : 'All',
        footerTone: matcher() ? 'path' : 'dim',
      });
    }

    rows.push({
      id: 'handlerType',
      value: 'handlerType',
      title: 'Handler Type',
      category: 'Handler',
      description: 'command · http · prompt · agent · mcp_tool',
      footer: type,
      footerTone: 'accent',
    });

    if (type === 'command') {
      const cmd = command().trim();
      rows.push({
        id: 'command',
        value: 'command',
        title: 'Command',
        category: 'Handler',
        description: cmd ? safeText(cmd) : 'Press Enter to enter shell command',
        footer: cmd ? 'Set ✓' : 'Required',
        footerTone: cmd ? 'success' : 'warning',
      });
    } else if (type === 'http') {
      const u = httpUrl().trim();
      rows.push(
        {
          id: 'httpUrl',
          value: 'httpUrl',
          title: 'URL',
          category: 'Handler',
          description: u ? safeText(u) : 'https://... or http://localhost:...',
          footer: u ? 'Set ✓' : 'Required',
          footerTone: u ? 'success' : 'warning',
        },
        {
          id: 'httpHeaders',
          value: 'httpHeaders',
          title: 'Headers',
          category: 'Handler',
          description: httpHeaders().trim() ? safeText(httpHeaders()) : 'Optional (Key: Value; ...)',
          footer: httpHeaders().trim() ? 'Set' : 'Optional',
          footerTone: 'dim',
        },
        {
          id: 'httpEnvVars',
          value: 'httpEnvVars',
          title: 'Allowed env vars',
          category: 'Handler',
          description: httpEnvVars().trim() ? safeText(httpEnvVars()) : 'Optional comma-separated env names',
          footer: httpEnvVars().trim() ? 'Set' : 'Optional',
          footerTone: 'dim',
        },
      );
    } else if (type === 'prompt' || type === 'agent') {
      const pr = prompt().trim();
      rows.push(
        {
          id: 'prompt',
          value: 'prompt',
          title: type === 'agent' ? 'Agent prompt' : 'Prompt',
          category: 'Handler',
          description: pr ? safeText(pr) : 'Press Enter to write prompt template',
          footer: pr ? 'Set ✓' : 'Required',
          footerTone: pr ? 'success' : 'warning',
        },
        {
          id: 'model',
          value: 'model',
          title: 'Model',
          category: 'Handler',
          description: model().trim() ? safeText(model()) : 'Default session model',
          footer: model().trim() ? safeText(model().trim()) : 'Default',
          footerTone: 'dim',
        },
      );
    } else if (type === 'mcp_tool') {
      const srv = mcpServer().trim();
      const tool = mcpTool().trim();
      rows.push(
        {
          id: 'mcpServer',
          value: 'mcpServer',
          title: 'MCP Server',
          category: 'Handler',
          description: srv || 'Required server name',
          footer: srv || 'Required',
          footerTone: srv ? 'success' : 'warning',
        },
        {
          id: 'mcpTool',
          value: 'mcpTool',
          title: 'MCP Tool',
          category: 'Handler',
          description: tool || 'Required tool name',
          footer: tool || 'Required',
          footerTone: tool ? 'success' : 'warning',
        },
        {
          id: 'mcpInput',
          value: 'mcpInput',
          title: 'JSON Input',
          category: 'Handler',
          description: mcpInput().trim() ? safeText(mcpInput()) : 'Optional JSON object',
          footer: mcpInput().trim() ? 'Set' : 'Optional',
          footerTone: 'dim',
        },
      );
    }

    rows.push(
      {
        id: 'timeout',
        value: 'timeout',
        title: 'Timeout (sec)',
        category: 'Options',
        description: `1..${maxTimeoutFor(ev, type)}s (default ${defaultTimeoutFor(ev, type)}s)`,
        footer: timeoutSec().trim() ? `${timeoutSec().trim()}s` : `${defaultTimeoutFor(ev, type)}s`,
        footerTone: 'dim',
      },
      {
        id: 'statusMessage',
        value: 'statusMessage',
        title: 'Status message',
        category: 'Options',
        description: statusMessage().trim() ? safeText(statusMessage()) : 'Optional progress message',
        footer: statusMessage().trim() ? 'Set' : 'Optional',
        footerTone: 'dim',
      },
    );

    if (supportsAsync()) {
      rows.push({
        id: 'async',
        value: 'async',
        title: 'Async (background)',
        category: 'Options',
        description: isAsync() ? 'Runs non-blocking in background' : 'Runs synchronously before continuing',
        footer: isAsync() ? 'Yes' : 'No',
        footerTone: isAsync() ? 'accent' : 'dim',
      });
    }

    const effectiveFailure = !canBlockEvent()
      ? 'continue (observe-only)'
      : supportsAsync() && isAsync()
        ? 'continue (async)'
        : onFailure();
    rows.push({
      id: 'onFailure',
      value: 'onFailure',
      title: 'On failure',
      category: 'Options',
      description: 'Behavior when hook returns an error or times out',
      footer: effectiveFailure,
      footerTone: effectiveFailure === 'block' ? 'warning' : 'dim',
    });

    if (props.mode === 'edit') {
      rows.push({
        id: 'enabled',
        value: 'enabled',
        title: 'Enabled',
        category: 'Options',
        description: enabled() ? 'Hook runs when triggered' : 'Hook stays saved but disabled',
        footer: enabled() ? 'Enabled ✓' : 'Disabled ○',
        footerTone: enabled() ? 'success' : 'dim',
      });
    }

    rows.push(
      {
        id: 'action-save',
        value: 'action-save',
        title: props.mode === 'edit' ? 'Save changes' : `Save hook to ${sc}`,
        category: 'Actions',
        description: 'Validate and write hook definition to settings',
        footer: 'Ctrl+S',
        footerTone: 'success',
      },
      {
        id: 'action-test',
        value: 'action-test',
        title: 'Dry-run / Test hook',
        category: 'Actions',
        description: 'Run safe dry-run matcher & validation check before saving',
        footer: 'Ctrl+T',
        footerTone: 'path',
      },
    );

    return rows;
  });

  const detailLines = createMemo<readonly string[]>(() => {
    const built = buildValidatedDraft();
    const scopeHint =
      scope() === 'user'
        ? 'User scope: activates immediately on save.'
        : 'Repo scope: requires SHA-256 trust approval in /permissions.';
    if (!built.ok) {
      return [`Validation: ${safeText(built.errors[0] ?? 'Incomplete hook definition.')}`, scopeHint];
    }
    const compactJson = JSON.stringify({
      hooks: {[event()]: [{...(built.matcher ? {matcher: built.matcher} : {}), hooks: [built.definition]}]},
    });
    return [`Preview: ${safeText(compactJson)}`, scopeHint];
  });

  const effectiveNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (submitError()) return {text: submitError(), tone: 'error'};
    return props.notice;
  });

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<FieldId>[]>(() => {
    const list: OpenDialogSelectKeybind<FieldId>[] = [
      {
        id: 'save',
        chord: 'ctrl+s',
        title: 'save',
        tone: 'success',
        disabled: props.busy,
        onTrigger: () => handleSave(),
      },
      {
        id: 'test',
        chord: 'ctrl+t',
        title: 'test',
        tone: 'path',
        disabled: props.busy,
        onTrigger: () => handleTest(),
      },
    ];
    if (props.mode === 'add' && props.onOpenPasteJson) {
      list.push({
        id: 'paste-json',
        chord: 'ctrl+j',
        title: 'paste json',
        disabled: props.busy,
        onTrigger: () => props.onOpenPasteJson?.(),
      });
    }
    return list;
  });

  const isToggleOrEnum = (id: FieldId | undefined) =>
    id === 'scope' || id === 'handlerType' || id === 'async' || id === 'onFailure' || id === 'enabled';

  return (
    <Switch>
      <Match when={subView().kind === 'event-picker'}>
        <OpenDialogSelect<HookEventName>
          title="Select Hook Event"
          placeholder="Search 20 lifecycle hook events…"
          current={event()}
          options={HOOK_EVENTS.map(ev => ({
            id: ev,
            value: ev,
            title: ev,
            description: HOOK_EVENT_DESCRIPTIONS[ev],
            footer: MATCHER_EVENT_SET.has(ev) ? 'Matcher' : 'Global',
            footerTone: (MATCHER_EVENT_SET.has(ev) ? 'path' : 'dim') as UiThemeToken,
          }))}
          selectLabel="choose"
          closeLabel="esc back"
          onSelect={opt => {
            setEvent(opt.value);
            if (HOOK_UNBLOCKABLE_EVENTS.has(opt.value)) setOnFailure('continue');
            setSubView({kind: 'main'});
          }}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={() => setSubView({kind: 'main'})}
        />
      </Match>

      <Match when={subView().kind === 'scope-picker'}>
        <OpenDialogSelect<HookSettingsScope>
          title="Select Hook Scope"
          filterable={false}
          current={scope()}
          options={[
            {
              id: 'user',
              value: 'user',
              title: 'User (~/.cosmew/settings.json)',
              description: 'Personal settings — active immediately',
              footer: 'Active now',
              footerTone: 'success',
            },
            {
              id: 'local',
              value: 'local',
              title: 'Local (.cosmew/settings.local.json)',
              description: 'Repository local — requires SHA-256 trust in /permissions',
              footer: 'SHA-256 trust',
              footerTone: 'warning',
            },
            {
              id: 'project',
              value: 'project',
              title: 'Project (.cosmew/settings.json)',
              description: 'Shared repository settings — requires SHA-256 trust in /permissions',
              footer: 'SHA-256 trust',
              footerTone: 'warning',
            },
          ]}
          selectLabel="choose"
          closeLabel="esc back"
          onSelect={opt => {
            setScope(opt.value);
            setSubView({kind: 'main'});
          }}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={() => setSubView({kind: 'main'})}
        />
      </Match>

      <Match when={subView().kind === 'type-picker'}>
        <OpenDialogSelect<HookHandlerType>
          title="Select Handler Type"
          filterable={false}
          current={handlerType()}
          options={[
            {
              id: 'command',
              value: 'command',
              title: 'command',
              description: 'Run a shell command',
              footer: 'Shell',
              footerTone: 'accent',
            },
            {
              id: 'http',
              value: 'http',
              title: 'http',
              description: 'POST event payload to HTTPS / localhost webhook',
              footer: 'Webhook',
              footerTone: 'path',
            },
            {
              id: 'prompt',
              value: 'prompt',
              title: 'prompt',
              description: 'Evaluate a single-turn LLM prompt check',
              footer: 'Model',
              footerTone: 'path',
            },
            {
              id: 'agent',
              value: 'agent',
              title: 'agent',
              description: 'Run an agentic prompt evaluation',
              footer: 'Agent',
              footerTone: 'path',
            },
            {
              id: 'mcp_tool',
              value: 'mcp_tool',
              title: 'mcp_tool',
              description: 'Invoke a configured MCP server tool',
              footer: 'MCP',
              footerTone: 'path',
            },
          ]}
          selectLabel="choose"
          closeLabel="esc back"
          onSelect={opt => {
            setHandlerType(opt.value);
            if (opt.value !== 'command' && opt.value !== 'http') setIsAsync(false);
            setSubView({kind: 'main'});
          }}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={() => setSubView({kind: 'main'})}
        />
      </Match>

      <Match when={subView().kind === 'text-prompt'}>
        {(() => {
          const view = subView() as Extract<BuilderSubView, {kind: 'text-prompt'}>;
          return (
            <OpenDialogPrompt
              title={view.label}
              subtitle={`${event()} · ${handlerType()}`}
              description={view.description}
              placeholder={view.placeholder}
              initialValue={fieldValue(view.fieldId)}
              multiline={view.multiline}
              submitLabel="Apply"
              width={props.width}
              embedded={props.embedded}
              isActive={props.isActive}
              onConfirm={val => applyFieldValue(view.fieldId, val)}
              onCancel={() => setSubView({kind: 'main'})}
            />
          );
        })()}
      </Match>

      <Match when={subView().kind === 'main'}>
        <OpenDialogSelect<FieldId>
          title={props.mode === 'edit' ? `Edit Hook · ${event()}` : `Add Hook · ${event()}`}
          subtitle={
            props.preset?.sourceLabel && props.mode === 'add' ? `From ${safeText(props.preset.sourceLabel)}` : undefined
          }
          filterable={false}
          options={options()}
          notice={effectiveNotice()}
          detailLines={() => detailLines()}
          spaceMode="always"
          spaceLabel={active => (isToggleOrEnum(active?.value) ? 'cycle' : undefined)}
          onSpace={opt => {
            if (!props.busy && isToggleOrEnum(opt.value)) cycleField(opt.value);
          }}
          selectLabel={active => {
            const id = active?.value;
            if (!id) return undefined;
            if (id === 'action-save') return 'save';
            if (id === 'action-test') return 'test';
            if (id === 'async' || id === 'onFailure' || id === 'enabled') return 'toggle';
            return 'edit';
          }}
          closeLabel="esc back"
          onSelect={opt => activateField(opt.value)}
          keybinds={keybinds()}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={props.onCancel}
        />
      </Match>
    </Switch>
  );
}
