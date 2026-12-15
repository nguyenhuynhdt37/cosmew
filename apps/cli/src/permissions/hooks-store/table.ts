import {
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  type HookEventName,
  type HookHandlerDefinition,
} from '@cosmew/contracts';
import {createCosmewError, isPlainRecord} from '../settings-io';
import {MAX_HOOKS_PER_FILE, type HookSourceKind, type ParsedHookLocatorId} from './locator';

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
      if (createIfMissing) {
        throw createCosmewError('INVALID_INPUT', 'Standalone hooks field "hooks" must be an object.');
      }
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
      if (normalized) total += normalized.hooks.length;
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

export function replaceHookInTable(
  raw: Record<string, unknown>,
  parsedId: ParsedHookLocatorId,
  id: string,
  definition: HookHandlerDefinition,
  matcher: string | undefined,
): void {
  const hooksTable = getHooksTable(raw, parsedId.sourceKind, false);
  if (!hooksTable) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  const ignoreSchemaKey = parsedId.sourceKind === 'hooks' && raw.hooks === undefined;
  const located = locateRawMatcherEntry(hooksTable, parsedId.event, parsedId.matcherIndex, ignoreSchemaKey);
  if (!located) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  const rawEntry = located.list[located.localIndex];
  if (isPlainRecord(rawEntry) && Array.isArray(rawEntry.hooks)) {
    if (parsedId.handlerIndex < 0 || parsedId.handlerIndex >= rawEntry.hooks.length) {
      throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
    }
    rawEntry.hooks[parsedId.handlerIndex] = definition;
    return;
  }
  if (parsedId.handlerIndex === 0 && normalizeHookMatcherEntry(rawEntry)) {
    located.list[located.localIndex] = {
      ...(matcher ? {matcher} : {}),
      hooks: [definition],
    };
    return;
  }
  throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
}

export function setHookEnabledInTable(
  raw: Record<string, unknown>,
  parsedId: ParsedHookLocatorId,
  id: string,
  enabled: boolean,
): void {
  const hooksTable = getHooksTable(raw, parsedId.sourceKind, false);
  if (!hooksTable) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  const ignoreSchemaKey = parsedId.sourceKind === 'hooks' && raw.hooks === undefined;
  const located = locateRawMatcherEntry(hooksTable, parsedId.event, parsedId.matcherIndex, ignoreSchemaKey);
  if (!located) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  const rawEntry = located.list[located.localIndex];
  if (isPlainRecord(rawEntry) && Array.isArray(rawEntry.hooks)) {
    const handler = rawEntry.hooks[parsedId.handlerIndex];
    if (!isPlainRecord(handler)) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
    if (enabled) delete handler.enabled;
    else handler.enabled = false;
    return;
  }
  if (parsedId.handlerIndex === 0 && isPlainRecord(rawEntry) && normalizeHookMatcherEntry(rawEntry)) {
    if (enabled) delete rawEntry.enabled;
    else rawEntry.enabled = false;
    return;
  }
  throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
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
    if (rawEntry.hooks.length === 0) located.list.splice(located.localIndex, 1);
  } else if (handlerIndex === 0 && normalizeHookMatcherEntry(rawEntry)) {
    located.list.splice(located.localIndex, 1);
  } else {
    return false;
  }
  if (located.list.length === 0) delete hooksTable[located.key];
  if (sourceKind === 'settings' && Object.keys(hooksTable).length === 0) delete rawRoot.hooks;
  return true;
}
