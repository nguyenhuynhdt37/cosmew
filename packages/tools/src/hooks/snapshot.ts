import type {ConfiguredHook, HookEventName, HookInput, HooksSnapshot} from '@cosmew/contracts';
import {matchesHookEventMatcher} from '@cosmew/security';
import {matcherTargetForInput} from './command-inspect';
import type {HookExecutorOptions} from './types';

export function collectMatchedHooks(
  input: HookInput,
  settingsHooks: readonly ConfiguredHook[] | undefined,
  extraHooks: readonly ConfiguredHook[] | undefined,
): ConfiguredHook[] | undefined {
  let matcherTarget: string | undefined;
  let hasMatcherTarget = false;
  let matched: ConfiguredHook[] | undefined;
  const collect = (hooks: readonly ConfiguredHook[] | undefined) => {
    if (!hooks?.length) return;
    for (let i = 0; i < hooks.length; i++) {
      const hook = hooks[i]!;
      if (hook.enabled === false || hook.event !== input.event) continue;
      if (!hasMatcherTarget) {
        matcherTarget = matcherTargetForInput(input);
        hasMatcherTarget = true;
      }
      if (matchesHookEventMatcher(hook.event, hook.matcher, matcherTarget)) {
        (matched ??= []).push(hook);
      }
    }
  };
  collect(settingsHooks);
  collect(extraHooks);
  return matched;
}

export function buildHooksSnapshot(options: HookExecutorOptions): HooksSnapshot {
  const settings = options.getSettings();
  const enabled = options.getPermissionMode() !== 'plan';
  const combinedHooks = [...(settings.hooks ?? []), ...(options.extraHooks?.() ?? [])];
  const hooks = combinedHooks
    .filter(hook => hook.enabled !== false)
    .map(hook => ({
      scope: hook.scope,
      ...(hook.pluginId ? {pluginId: hook.pluginId} : {}),
      event: hook.event,
      ...(hook.matcher ? {matcher: hook.matcher} : {}),
      ...(hook.handlerType ? {handlerType: hook.handlerType} : {}),
      ...(hook.enabled !== undefined ? {enabled: hook.enabled} : {}),
      command: options.redact(hook.command),
      ...(hook.async ? {async: true} : {}),
      ...(hook.statusMessage ? {statusMessage: options.redact(hook.statusMessage)} : {}),
      ...(hook.onFailure ? {onFailure: hook.onFailure} : {}),
      timeoutMs: hook.timeoutMs,
    }));
  const untrustedRepoCount = settings.untrustedHooksCount ?? 0;
  const untrustedPluginCount = options.extraUntrustedHooksCount?.() ?? 0;
  const installedCounts: Partial<Record<HookEventName, number>> = {};
  for (const hook of settings.hooks ?? []) {
    installedCounts[hook.event] = (installedCounts[hook.event] ?? 0) + 1;
  }
  const extraCounts = options.extraInstalledHooksByEvent?.();
  if (extraCounts) {
    for (const [ev, count] of Object.entries(extraCounts) as [HookEventName, number][]) {
      if (count > 0) installedCounts[ev] = (installedCounts[ev] ?? 0) + count;
    }
  } else {
    for (const hook of options.extraHooks?.() ?? []) {
      installedCounts[hook.event] = (installedCounts[hook.event] ?? 0) + 1;
    }
  }
  const settingsHookDiags = (settings.diagnostics ?? [])
    .filter(line => /hook/i.test(line))
    .map(line => options.redact(line));
  const extraDiags = (options.extraDiagnostics?.() ?? []).map(line => options.redact(line));
  const diagnostics = [...new Set([...settingsHookDiags, ...extraDiags])].slice(0, 16);

  return {
    supported: true,
    enabled,
    ...(!enabled ? {disabledReason: 'Hooks are disabled in plan mode (read-only).'} : {}),
    hooks,
    untrustedPendingCount: untrustedRepoCount + untrustedPluginCount,
    ...(Object.keys(installedCounts).length ? {installedCounts} : {}),
    ...(untrustedRepoCount > 0 ? {untrustedRepoCount} : {}),
    ...(untrustedPluginCount > 0 ? {untrustedPluginCount} : {}),
    ...(diagnostics.length ? {diagnostics} : {}),
  };
}
