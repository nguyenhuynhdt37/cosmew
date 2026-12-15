import {
  HOOK_EVENTS,
  PERMISSION_SETTINGS_SCOPES,
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  parseHookHandlerDefinition,
  type HookEventName,
  type HookHandlerDefinition,
  type PermissionSettingsScope,
} from '@cosmew/contracts';
import {createCosmewError, isPlainRecord} from './settings-io';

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

export function getHooksTable(
  raw: Record<string, unknown>,
  sourceKind: HookSourceKind,
  createIfMissing: boolean,
): Record<string, unknown> | undefined {
  if (sourceKind === 'settings') {
    if (raw.hooks === undefined) {
      return createIfMissing ? ((raw.hooks = {}) as Record<string, unknown>) : undefined;
    }
    if (!isPlainRecord(raw.hooks)) {
      if (createIfMissing) throw createCosmewError('INVALID_INPUT', 'Settings field "hooks" must be an object.');
      return undefined;
    }
    return raw.hooks;
  }
  if (raw.hooks !== undefined) {
    if (!isPlainRecord(raw.hooks)) {
      if (createIfMissing)
        throw createCosmewError('INVALID_INPUT', 'Standalone hooks field "hooks" must be an object.');
      return undefined;
    }
    return raw.hooks;
  }
  return raw;
}

function collectRawEventArrays(
  hooksTable: Record<string, unknown>,
  targetEvent: HookEventName,
  ignoreSchemaKey: boolean,
): Array<{key: string; list: unknown[]}> {
  const matched: Array<{key: string; list: unknown[]}> = [];
  for (const [key, value] of Object.entries(hooksTable)) {
    if (ignoreSchemaKey && key === '$schema' && typeof value === 'string') continue;
    if (normalizeHookEventName(key) === targetEvent && Array.isArray(value)) {
      matched.push({key, list: value});
    }
  }
  return matched;
}

export function locateRawMatcherEntry(
  hooksTable: Record<string, unknown>,
  targetEvent: HookEventName,
  matcherIndex: number,
  ignoreSchemaKey: boolean,
): {key: string; list: unknown[]; localIndex: number} | undefined {
  let offset = 0;
  for (const item of collectRawEventArrays(hooksTable, targetEvent, ignoreSchemaKey)) {
    if (matcherIndex < offset + item.list.length) {
      return {key: item.key, list: item.list, localIndex: matcherIndex - offset};
    }
    offset += item.list.length;
  }
  return undefined;
}

function computeRawMatcherIndex(
  hooksTable: Record<string, unknown>,
  targetEvent: HookEventName,
  targetKey: string,
  localIndex: number,
  ignoreSchemaKey: boolean,
): number {
  let offset = 0;
  for (const item of collectRawEventArrays(hooksTable, targetEvent, ignoreSchemaKey)) {
    if (item.key === targetKey) return offset + localIndex;
    offset += item.list.length;
  }
  return localIndex;
}

function countRawHooksInTable(hooksTable: Record<string, unknown>, ignoreSchemaKey: boolean): number {
  let total = 0;
  for (const [key, value] of Object.entries(hooksTable)) {
    if (ignoreSchemaKey && key === '$schema' && typeof value === 'string') continue;
    if (!normalizeHookEventName(key) || !Array.isArray(value)) continue;
    for (const rawEntry of value) {
      const normalized = normalizeHookMatcherEntry(rawEntry);
      if (!normalized) continue;
      total += normalized.hooks.length;
    }
  }
  return total;
}

function extractCanonicalMatcher(rawEntry: Record<string, unknown>): {valid: boolean; matcher?: string} {
  if (rawEntry.matcher === undefined) return {valid: true};
  if (
    typeof rawEntry.matcher !== 'string' ||
    rawEntry.matcher.length > 200 ||
    /[\u0000-\u001f]/.test(rawEntry.matcher)
  ) {
    return {valid: false};
  }
  const trimmed = rawEntry.matcher.trim();
  return {valid: true, ...(trimmed ? {matcher: trimmed} : {})};
}

export function insertHookIntoTable(
  hooksTable: Record<string, unknown>,
  event: HookEventName,
  definition: HookHandlerDefinition,
  matcher: string | undefined,
  ignoreSchemaKey: boolean,
): {matcherIndex: number; handlerIndex: number} {
  if (countRawHooksInTable(hooksTable, ignoreSchemaKey) >= MAX_HOOKS_PER_FILE) {
    throw createCosmewError('POLICY', `Cannot add more than ${MAX_HOOKS_PER_FILE} hooks to a single settings file.`);
  }
  if (hooksTable[event] === undefined) {
    hooksTable[event] = [];
  } else if (!Array.isArray(hooksTable[event])) {
    throw createCosmewError('INVALID_INPUT', `hooks.${event} must be an array.`);
  }
  const entries = hooksTable[event] as unknown[];
  for (let localIndex = 0; localIndex < entries.length; localIndex++) {
    const rawEntry = entries[localIndex];
    if (!isPlainRecord(rawEntry) || !Array.isArray(rawEntry.hooks)) continue;
    const existing = extractCanonicalMatcher(rawEntry);
    if (!existing.valid) continue;
    if (existing.matcher === matcher) {
      rawEntry.hooks.push(definition);
      return {
        matcherIndex: computeRawMatcherIndex(hooksTable, event, event, localIndex, ignoreSchemaKey),
        handlerIndex: rawEntry.hooks.length - 1,
      };
    }
  }
  entries.push({...(matcher ? {matcher} : {}), hooks: [definition]});
  return {
    matcherIndex: computeRawMatcherIndex(hooksTable, event, event, entries.length - 1, ignoreSchemaKey),
    handlerIndex: 0,
  };
}

export function removeHookFromTable(
  hooksTable: Record<string, unknown>,
  rawRoot: Record<string, unknown>,
  sourceKind: HookSourceKind,
  event: HookEventName,
  matcherIndex: number,
  handlerIndex: number,
  ignoreSchemaKey: boolean,
): boolean {
  const located = locateRawMatcherEntry(hooksTable, event, matcherIndex, ignoreSchemaKey);
  if (!located) return false;
  const rawEntry = located.list[located.localIndex];
  if (isPlainRecord(rawEntry) && Array.isArray(rawEntry.hooks)) {
    if (handlerIndex < 0 || handlerIndex >= rawEntry.hooks.length) return false;
    rawEntry.hooks.splice(handlerIndex, 1);
    if (rawEntry.hooks.length === 0) {
      located.list.splice(located.localIndex, 1);
    }
  } else if (handlerIndex === 0 && normalizeHookMatcherEntry(rawEntry)) {
    located.list.splice(located.localIndex, 1);
  } else {
    return false;
  }
  if (located.list.length === 0) {
    delete hooksTable[located.key];
  }
  if (sourceKind === 'settings' && Object.keys(hooksTable).length === 0) {
    delete rawRoot.hooks;
  }
  return true;
}
