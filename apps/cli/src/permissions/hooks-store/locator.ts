import {
  HOOK_EVENTS,
  PERMISSION_SETTINGS_SCOPES,
  parseHookHandlerDefinition,
  type HookEventName,
  type HookHandlerDefinition,
  type PermissionSettingsScope,
} from '@cosmew/contracts';
import {createCosmewError} from '../settings-io';

export const MAX_HOOKS_PER_FILE = 50;
const MAX_HOOK_MATCHER_CHARS = 128;

export type HookSourceKind = 'settings' | 'hooks';

export interface ParsedHookLocatorId {
  scope: PermissionSettingsScope;
  sourceKind: HookSourceKind;
  event: HookEventName;
  matcherIndex: number;
  handlerIndex: number;
}

export function formatHookLocatorId(
  scope: PermissionSettingsScope,
  sourceKind: HookSourceKind,
  event: HookEventName,
  matcherIndex: number,
  handlerIndex: number,
): string {
  return `${scope}:${sourceKind}:${event}:${matcherIndex}:${handlerIndex}`;
}

export function parseHookLocatorId(id: string): ParsedHookLocatorId | undefined {
  if (typeof id !== 'string') return undefined;
  const parts = id.split(':');
  if (parts.length !== 5) return undefined;
  const [scopeRaw, sourceKindRaw, eventRaw, matcherIdxRaw, handlerIdxRaw] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!(PERMISSION_SETTINGS_SCOPES as readonly string[]).includes(scopeRaw)) return undefined;
  if (sourceKindRaw !== 'settings' && sourceKindRaw !== 'hooks') return undefined;
  if (sourceKindRaw === 'hooks' && scopeRaw === 'local') return undefined;
  if (!(HOOK_EVENTS as readonly string[]).includes(eventRaw)) return undefined;
  if (!/^\d+$/.test(matcherIdxRaw) || !/^\d+$/.test(handlerIdxRaw)) return undefined;
  const matcherIndex = Number(matcherIdxRaw);
  const handlerIndex = Number(handlerIdxRaw);
  if (!Number.isSafeInteger(matcherIndex) || !Number.isSafeInteger(handlerIndex)) return undefined;
  return {
    scope: scopeRaw as PermissionSettingsScope,
    sourceKind: sourceKindRaw,
    event: eventRaw as HookEventName,
    matcherIndex,
    handlerIndex,
  };
}

export function validateHookScope(scope: unknown): PermissionSettingsScope {
  if (typeof scope !== 'string' || !(PERMISSION_SETTINGS_SCOPES as readonly string[]).includes(scope)) {
    throw createCosmewError('INVALID_INPUT', `Unsupported hook settings scope "${String(scope)}".`);
  }
  return scope as PermissionSettingsScope;
}

export function validateHookEvent(event: unknown): HookEventName {
  if (typeof event !== 'string' || !(HOOK_EVENTS as readonly string[]).includes(event)) {
    throw createCosmewError('INVALID_INPUT', `Unsupported hook event "${String(event)}".`);
  }
  return event as HookEventName;
}

export function validateHookMatcher(matcher: unknown): string | undefined {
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

export function validateHookDefinition(
  scope: PermissionSettingsScope,
  event: HookEventName,
  definition: unknown,
  matcher: string | undefined,
): HookHandlerDefinition {
  const diagnostics: string[] = [];
  const parsed = parseHookHandlerDefinition(
    definition,
    {
      event,
      scope,
      matcher,
      maxCommandChars: 2000,
      timeoutMode: 'reject',
      labelPrefix: `hooks.${event}`,
    },
    diagnostics,
  );
  if (!parsed) {
    throw createCosmewError('INVALID_INPUT', diagnostics[0] ?? 'Invalid hook handler definition.');
  }
  return parsed.definition;
}
