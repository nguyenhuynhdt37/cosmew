import {
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  parseHookHandlerDefinition,
  type HookEventName,
  type PermissionSettingsScope,
  type StoredSettingsHookEntry,
} from '@cosmew/contracts';
import {isFileIgnoredDiagnostic, isPlainRecord} from '../settings-io';
import type {LoadedSettingsFile, SettingsFileLoader} from '../settings-loader';
import {MAX_HOOKS_PER_FILE, formatHookLocatorId, type HookSourceKind} from './locator';
import {getHooksTable} from './table';

function parseRawMatcher(rawMatcher: unknown): {valid: boolean; matcher?: string} {
  if (rawMatcher === undefined) return {valid: true};
  if (typeof rawMatcher !== 'string' || rawMatcher.length > 200 || /[\u0000-\u001f]/.test(rawMatcher)) {
    return {valid: false};
  }
  const trimmed = rawMatcher.trim();
  return {valid: true, ...(trimmed ? {matcher: trimmed} : {})};
}

function appendEventEntries(
  out: StoredSettingsHookEntry[],
  scope: PermissionSettingsScope,
  sourceKind: HookSourceKind,
  filePath: string,
  trusted: boolean,
  event: HookEventName,
  entriesValue: unknown[],
  baseOffset: number,
  remaining: {count: number},
): void {
  for (let localMatcherIndex = 0; localMatcherIndex < entriesValue.length; localMatcherIndex++) {
    const matcherIndex = baseOffset + localMatcherIndex;
    const normalizedEntry = normalizeHookMatcherEntry(entriesValue[localMatcherIndex]);
    if (!normalizedEntry) continue;
    const parsedMatcher = parseRawMatcher(normalizedEntry.matcher);
    if (!parsedMatcher.valid) continue;
    for (let handlerIndex = 0; handlerIndex < normalizedEntry.hooks.length; handlerIndex++) {
      if (remaining.count <= 0) break;
      const parsed = parseHookHandlerDefinition(
        normalizedEntry.hooks[handlerIndex],
        {
          event,
          scope,
          matcher: parsedMatcher.matcher,
          maxCommandChars: 2000,
          timeoutMode: 'reject',
          labelPrefix: `hooks.${event}`,
        },
        [],
      );
      if (!parsed) continue;
      out.push({
        id: formatHookLocatorId(scope, sourceKind, event, matcherIndex, handlerIndex),
        scope,
        filePath,
        trusted,
        event,
        ...(parsedMatcher.matcher ? {matcher: parsedMatcher.matcher} : {}),
        matcherIndex,
        handlerIndex,
        definition: parsed.definition,
        configured: parsed.configured,
      });
      remaining.count--;
    }
  }
}

function collectHooksFromSource(
  loader: SettingsFileLoader,
  scope: PermissionSettingsScope,
  sourceKind: HookSourceKind,
  loaded: LoadedSettingsFile,
  out: StoredSettingsHookEntry[],
): void {
  if (!loaded.exists || !loaded.text.trim() || loaded.diagnostics.some(isFileIgnoredDiagnostic)) return;
  let raw: unknown;
  try {
    raw = JSON.parse(loaded.text);
  } catch {
    return;
  }
  if (!isPlainRecord(raw)) return;
  const hooksTable = getHooksTable(raw, sourceKind, false);
  if (!hooksTable) return;
  const ignoreSchemaKey = sourceKind === 'hooks' && raw.hooks === undefined;
  const trusted = loader.isTrusted(loaded);
  const remaining = {count: MAX_HOOKS_PER_FILE};
  const eventMatcherOffsets = new Map<HookEventName, number>();
  for (const [rawEventName, entriesValue] of Object.entries(hooksTable)) {
    if (ignoreSchemaKey && rawEventName === '$schema' && typeof entriesValue === 'string') continue;
    const event = normalizeHookEventName(rawEventName);
    if (!event || !Array.isArray(entriesValue)) continue;
    const baseOffset = eventMatcherOffsets.get(event) ?? 0;
    eventMatcherOffsets.set(event, baseOffset + entriesValue.length);
    appendEventEntries(out, scope, sourceKind, loaded.path, trusted, event, entriesValue, baseOffset, remaining);
  }
}

export function listStoredHooks(loader: SettingsFileLoader): StoredSettingsHookEntry[] {
  const sources: Array<{scope: PermissionSettingsScope; sourceKind: HookSourceKind; loaded: LoadedSettingsFile}> = [
    {scope: 'user', sourceKind: 'hooks', loaded: loader.loadHooks('user')},
    {scope: 'user', sourceKind: 'settings', loaded: loader.load('user')},
    {scope: 'project', sourceKind: 'hooks', loaded: loader.loadHooks('project')},
    {scope: 'project', sourceKind: 'settings', loaded: loader.load('project')},
    {scope: 'local', sourceKind: 'settings', loaded: loader.load('local')},
  ];
  const entries: StoredSettingsHookEntry[] = [];
  for (const {scope, sourceKind, loaded} of sources) {
    collectHooksFromSource(loader, scope, sourceKind, loaded, entries);
  }
  return entries;
}
