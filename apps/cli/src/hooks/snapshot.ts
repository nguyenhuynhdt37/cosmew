import {
  describeHookFlags,
  type ConfiguredHook,
  type HookEventName,
  type HookHandlerDefinition,
  type HooksManagerSnapshot,
  type ManagedHookStatus,
  type ManagedHookView,
  type StoredSettingsHookEntry,
} from '@cosmew/contracts';
import {hookSignature} from './signatures';
import {MAX_DIAGNOSTICS, type HooksManagerOptions, type IndexedPluginHook} from './types';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function redactUnknownValue(value: unknown, redact: (text: string) => string, depth = 0): unknown {
  if (depth > 6) return value;
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(item => redactUnknownValue(item, redact, depth + 1));
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = redactUnknownValue(entry, redact, depth + 1);
    }
    return out;
  }
  return value;
}

function redactHookDefinition(
  definition: HookHandlerDefinition,
  redact: (text: string) => string,
): HookHandlerDefinition {
  const statusMessage = definition.statusMessage ? redact(definition.statusMessage) : undefined;
  if (definition.type === 'command') {
    return {
      ...definition,
      command: redact(definition.command),
      ...(definition.commandWindows ? {commandWindows: redact(definition.commandWindows)} : {}),
      ...(statusMessage ? {statusMessage} : {}),
    };
  }
  if (definition.type === 'http') {
    const headers = definition.headers
      ? Object.fromEntries(Object.entries(definition.headers).map(([key, value]) => [key, redact(value)]))
      : undefined;
    return {
      ...definition,
      url: redact(definition.url),
      ...(headers ? {headers} : {}),
      ...(statusMessage ? {statusMessage} : {}),
    };
  }
  if (definition.type === 'mcp_tool') {
    const input = definition.input
      ? (redactUnknownValue(definition.input, redact) as Record<string, unknown>)
      : undefined;
    return {
      ...definition,
      ...(input ? {input} : {}),
      ...(statusMessage ? {statusMessage} : {}),
    };
  }
  return {
    ...definition,
    prompt: redact(definition.prompt),
    ...(statusMessage ? {statusMessage} : {}),
  };
}

function configuredHookSignature(hook: ConfiguredHook): string {
  const kind = hook.handlerType ?? 'command';
  if (kind === 'http') {
    return hookSignature({
      event: hook.event,
      matcher: hook.matcher,
      definition: {type: 'http', url: hook.httpUrl ?? hook.command},
    });
  }
  if (kind === 'mcp_tool') {
    return hookSignature({
      event: hook.event,
      matcher: hook.matcher,
      definition: {type: 'mcp_tool', server: hook.mcpServer ?? '', tool: hook.mcpTool ?? ''},
    });
  }
  if (kind === 'prompt' || kind === 'agent') {
    return hookSignature({
      event: hook.event,
      matcher: hook.matcher,
      definition: {
        type: kind,
        prompt: hook.promptTemplate ?? hook.command,
        ...(hook.hookModel ? {model: hook.hookModel} : {}),
      },
    });
  }
  return hookSignature({
    event: hook.event,
    matcher: hook.matcher,
    definition: {
      type: 'command',
      command: hook.command,
      ...(hook.commandWindows ? {commandWindows: hook.commandWindows} : {}),
    },
  });
}

export function listStoredHooks(options: HooksManagerOptions): StoredSettingsHookEntry[] {
  return options.permissionSettings.listHooks?.() ?? [];
}

export function listPluginHooks(options: HooksManagerOptions): IndexedPluginHook[] {
  const groups = options.pluginHooks?.() ?? [];
  const out: IndexedPluginHook[] = [];
  for (const group of groups) {
    const perEventIndex = new Map<HookEventName, number>();
    for (const configured of group.hooks) {
      const index = perEventIndex.get(configured.event) ?? 0;
      perEventIndex.set(configured.event, index + 1);
      out.push({
        id: `plugin:${group.pluginId}:${configured.event}:${index}`,
        pluginId: group.pluginId,
        enabled: group.enabled,
        trustState: group.trustState,
        configured,
      });
    }
  }
  return out;
}

export function collectExistingSignatures(options: HooksManagerOptions): Set<string> {
  const signatures = new Set<string>();
  for (const entry of listStoredHooks(options)) {
    signatures.add(
      hookSignature({
        event: entry.event,
        matcher: entry.matcher,
        definition: entry.definition,
      }),
    );
  }
  for (const entry of listPluginHooks(options)) {
    signatures.add(configuredHookSignature(entry.configured));
  }
  return signatures;
}

function buildStoredHookView(entry: StoredSettingsHookEntry, redact: (text: string) => string): ManagedHookView {
  const status: ManagedHookStatus = !entry.trusted
    ? 'untrusted'
    : entry.configured.enabled === false
      ? 'disabled'
      : 'active';
  const flags = describeHookFlags(entry.configured);
  if (entry.configured.enabled === false) flags.push('disabled');
  if (!entry.trusted) flags.push('untrusted');
  return {
    id: entry.id,
    scope: entry.scope,
    status,
    enabled: entry.configured.enabled !== false,
    editable: true,
    filePath: entry.filePath,
    locator: {
      scope: entry.scope,
      filePath: entry.filePath,
      event: entry.event,
      matcherIndex: entry.matcherIndex,
      handlerIndex: entry.handlerIndex,
    },
    event: entry.event,
    ...(entry.matcher ? {matcher: entry.matcher} : {}),
    handlerType: entry.configured.handlerType ?? entry.definition.type,
    command: redact(entry.configured.command),
    definition: redactHookDefinition(entry.definition, redact),
    ...(entry.configured.async ? {async: true} : {}),
    ...(entry.configured.statusMessage ? {statusMessage: redact(entry.configured.statusMessage)} : {}),
    ...(entry.configured.onFailure ? {onFailure: entry.configured.onFailure} : {}),
    timeoutMs: entry.configured.timeoutMs,
    flags,
    ...(!entry.trusted
      ? {diagnostic: 'Untrusted repository settings file; approve SHA-256 trust in /permissions before it runs.'}
      : {}),
  };
}

function buildPluginHookView(entry: IndexedPluginHook, redact: (text: string) => string): ManagedHookView {
  const hookDisabled = !entry.enabled || entry.configured.enabled === false;
  const status: ManagedHookStatus = hookDisabled
    ? 'plugin-disabled'
    : entry.trustState === 'trusted'
      ? 'plugin-active'
      : 'plugin-untrusted';
  const flags = describeHookFlags(entry.configured);
  if (hookDisabled) flags.push('disabled');
  if (!hookDisabled && entry.trustState !== 'trusted') flags.push('untrusted');
  return {
    id: entry.id,
    scope: 'plugin',
    status,
    enabled: !hookDisabled,
    editable: false,
    pluginId: entry.pluginId,
    event: entry.configured.event,
    ...(entry.configured.matcher ? {matcher: entry.configured.matcher} : {}),
    handlerType: entry.configured.handlerType ?? 'command',
    command: redact(entry.configured.command),
    ...(entry.configured.async ? {async: true} : {}),
    ...(entry.configured.statusMessage ? {statusMessage: redact(entry.configured.statusMessage)} : {}),
    ...(entry.configured.onFailure ? {onFailure: entry.configured.onFailure} : {}),
    timeoutMs: entry.configured.timeoutMs,
    flags,
    ...(status === 'plugin-untrusted'
      ? {diagnostic: `Plugin "${entry.pluginId}" requires SHA-256 trust approval in /plugins before its hooks run.`}
      : {}),
  };
}

function collectSnapshotDiagnostics(options: HooksManagerOptions, redact: (text: string) => string): string[] {
  const settingsDiagnostics = (options.permissionSettings.snapshot().diagnostics ?? [])
    .filter(line => /hook/i.test(line))
    .map(line => redact(line));
  const executorDiagnostics = (options.hookExecutor.snapshot().diagnostics ?? []).map(line => redact(line));
  return [...new Set([...settingsDiagnostics, ...executorDiagnostics])].slice(0, MAX_DIAGNOSTICS);
}

export function buildHooksSnapshot(
  options: HooksManagerOptions,
  redact: (text: string) => string,
): HooksManagerSnapshot {
  const permissionMode = options.getPermissionMode?.() ?? 'default';
  const enabled = permissionMode !== 'plan';
  const disabledReason = enabled ? undefined : 'Hooks are disabled in plan mode.';
  const paths = options.permissionSettings.settingsPaths?.();
  const hooks: ManagedHookView[] = [];
  const installedCounts: Partial<Record<HookEventName, number>> = {};
  let activeCount = 0;
  let disabledCount = 0;
  let untrustedRepoCount = 0;
  let untrustedPluginCount = 0;

  for (const entry of listStoredHooks(options)) {
    const view = buildStoredHookView(entry, redact);
    hooks.push(view);
    installedCounts[view.event] = (installedCounts[view.event] ?? 0) + 1;
    if (view.status === 'active') activeCount++;
    else if (view.status === 'disabled') disabledCount++;
    else untrustedRepoCount++;
  }
  for (const entry of listPluginHooks(options)) {
    const view = buildPluginHookView(entry, redact);
    hooks.push(view);
    installedCounts[view.event] = (installedCounts[view.event] ?? 0) + 1;
    if (view.status === 'plugin-active') activeCount++;
    else if (view.status === 'plugin-disabled') disabledCount++;
    else untrustedPluginCount++;
  }

  return {
    supported: true,
    enabled,
    ...(disabledReason ? {disabledReason} : {}),
    userConfigPath: paths?.user ?? '',
    ...(paths?.local ? {localConfigPath: paths.local} : {}),
    ...(paths?.project ? {projectConfigPath: paths.project} : {}),
    hooks,
    installedCounts,
    activeCount,
    disabledCount,
    untrustedRepoCount,
    untrustedPluginCount,
    diagnostics: collectSnapshotDiagnostics(options, redact),
  };
}
