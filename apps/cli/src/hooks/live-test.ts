import {
  FutrynError,
  HOOK_EVENTS,
  parseHookHandlerDefinition,
  type ConfiguredHook,
  type HookManagementAction,
  type HookTestResult,
  type HookValidationIssue,
} from '@cosmew/contracts';
import {buildSampleHookInput} from '@cosmew/tools';
import {listPluginHooks, listStoredHooks} from './snapshot';
import {MAX_HOOK_MATCHER_CHARS, createCosmewError, type HooksManagerOptions, type ResolvedHookRecord} from './types';

export function validateMatcherInput(matcher: unknown): string | undefined {
  if (matcher === undefined) return undefined;
  if (typeof matcher !== 'string') {
    throw createCosmewError('INVALID_INPUT', 'Hook matcher must be a string.');
  }
  if (/[\u0000-\u001f\u007f]/.test(matcher)) {
    throw createCosmewError('INVALID_INPUT', 'Hook matcher must not contain control characters.');
  }
  const trimmed = matcher.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_HOOK_MATCHER_CHARS) {
    throw createCosmewError('INVALID_INPUT', `Hook matcher must be at most ${MAX_HOOK_MATCHER_CHARS} characters.`);
  }
  return trimmed;
}

export function assertMutableHookId(id: string, operation: 'edit' | 'remove' | 'toggle'): void {
  if (typeof id !== 'string' || !id.trim()) {
    throw createCosmewError('INVALID_INPUT', 'Hook identifier is required.');
  }
  if (id.startsWith('plugin:')) {
    const verb = operation === 'edit' ? 'edited' : operation === 'remove' ? 'removed' : 'enabled or disabled';
    throw createCosmewError(
      'POLICY',
      `Plugin hooks are owned by their plugin package and cannot be ${verb} in Hooks Manager. Manage the plugin via /plugins instead.`,
    );
  }
}

export function findHookRecordById(options: HooksManagerOptions, id: string): ResolvedHookRecord | undefined {
  const stored = listStoredHooks(options).find(entry => entry.id === id);
  if (stored) {
    const trusted = stored.scope === 'user' || stored.trusted;
    return {
      configured: stored.configured,
      scope: stored.scope,
      trusted,
      ...(!trusted
        ? {
            trustReason: `Cannot run live test on untrusted ${stored.scope} hook "${id}". Approve SHA-256 trust in /permissions before running a live test (dry-run is still allowed).`,
          }
        : {}),
    };
  }
  const plugin = listPluginHooks(options).find(entry => entry.id === id);
  if (plugin) {
    const trusted = plugin.trustState === 'trusted';
    return {
      configured: plugin.configured,
      scope: 'plugin',
      trusted,
      ...(!trusted
        ? {
            trustReason: `Cannot run live test on untrusted plugin hook "${id}" (plugin "${plugin.pluginId}" is ${plugin.trustState}). Approve SHA-256 trust in /plugins before running a live test (dry-run is still allowed).`,
          }
        : {}),
    };
  }
  return undefined;
}

export async function runHookTest(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'test'}>,
  signal?: AbortSignal,
): Promise<HookTestResult> {
  let configured: ConfiguredHook;
  if (action.id !== undefined) {
    const found = findHookRecordById(options, action.id);
    if (!found) {
      throw createCosmewError('NOT_FOUND', `Hook "${action.id}" was not found.`);
    }
    if (action.live === true && !found.trusted) {
      throw createCosmewError(
        'POLICY',
        found.trustReason ??
          `Cannot run live test on untrusted hook "${action.id}". Approve SHA-256 trust first (dry-run is still allowed).`,
      );
    }
    configured = found.configured;
  } else {
    if (!action.event || !(HOOK_EVENTS as readonly string[]).includes(action.event)) {
      throw createCosmewError('INVALID_INPUT', 'Testing an unsaved hook requires a valid event name.');
    }
    if (!action.definition) {
      throw createCosmewError('INVALID_INPUT', 'Testing an unsaved hook requires a hook definition.');
    }
    const cleanMatcher = validateMatcherInput(action.matcher);
    const diagnostics: string[] = [];
    const parsed = parseHookHandlerDefinition(
      action.definition,
      {
        event: action.event,
        scope: 'user',
        matcher: cleanMatcher,
        maxCommandChars: 2000,
        timeoutMode: 'reject',
        labelPrefix: `hooks.${action.event}`,
      },
      diagnostics,
    );
    if (!parsed) {
      throw createCosmewError('INVALID_INPUT', diagnostics[0] ?? 'Invalid hook handler definition.');
    }
    configured = parsed.configured;
  }
  const sampleInput = buildSampleHookInput(configured.event, {
    cwd: options.workspace,
    permissionMode: options.getPermissionMode?.() ?? 'default',
    ...action.sampleInput,
  });
  return options.hookExecutor.testHook(configured, sampleInput, {
    live: action.live,
    signal,
  });
}

export async function runHookValidation(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'validate'}>,
  signal?: AbortSignal,
): Promise<HookValidationIssue[]> {
  const targets: Array<{id: string; configured: ConfiguredHook}> = [];
  if (action.id !== undefined) {
    const found = findHookRecordById(options, action.id);
    if (!found) {
      throw createCosmewError('NOT_FOUND', `Hook "${action.id}" was not found.`);
    }
    targets.push({id: action.id, configured: found.configured});
  } else {
    for (const entry of listStoredHooks(options)) {
      targets.push({id: entry.id, configured: entry.configured});
    }
    for (const entry of listPluginHooks(options)) {
      targets.push({id: entry.id, configured: entry.configured});
    }
  }
  const permissionMode = options.getPermissionMode?.() ?? 'default';
  const issues: HookValidationIssue[] = [];
  for (const target of targets) {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    const sampleInput = buildSampleHookInput(target.configured.event, {
      cwd: options.workspace,
      permissionMode,
    });
    const result = await options.hookExecutor.testHook(target.configured, sampleInput, {
      live: false,
      signal,
    });
    for (const issue of result.issues) {
      issues.push({...issue, hookId: target.id});
    }
  }
  return issues;
}
