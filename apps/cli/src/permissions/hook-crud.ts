import {
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  parseHookHandlerDefinition,
  type HookEventName,
  type HookHandlerDefinition,
  type PermissionSettingsScope,
  type StoredSettingsHookEntry,
} from '@cosmew/contracts';
import {
  MAX_HOOKS_PER_FILE,
  formatHookLocatorId,
  getHooksTable,
  insertHookIntoTable,
  locateRawMatcherEntry,
  parseHookLocatorId,
  removeHookFromTable,
  validateHookDefinition,
  validateHookEvent,
  validateHookMatcher,
  validateHookScope,
  type HookSourceKind,
} from './hook-table-store';
import {createCosmewError, isFileIgnoredDiagnostic, isPlainRecord} from './settings-io';
import type {LoadedSettingsFile, SettingsFileLoader} from './settings-loader';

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
    if (!loaded.exists || !loaded.text.trim() || loaded.diagnostics.some(isFileIgnoredDiagnostic)) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(loaded.text);
    } catch {
      continue;
    }
    if (!isPlainRecord(raw)) continue;
    const hooksTable = getHooksTable(raw, sourceKind, false);
    if (!hooksTable) continue;
    const ignoreSchemaKey = sourceKind === 'hooks' && raw.hooks === undefined;
    const trusted = loader.isTrusted(loaded);
    let totalHooks = 0;
    const eventMatcherOffsets = new Map<HookEventName, number>();
    for (const [rawEventName, entriesValue] of Object.entries(hooksTable)) {
      if (ignoreSchemaKey && rawEventName === '$schema' && typeof entriesValue === 'string') continue;
      const event = normalizeHookEventName(rawEventName);
      if (!event || !Array.isArray(entriesValue)) continue;
      const baseOffset = eventMatcherOffsets.get(event) ?? 0;
      eventMatcherOffsets.set(event, baseOffset + entriesValue.length);
      for (let localMatcherIndex = 0; localMatcherIndex < entriesValue.length; localMatcherIndex++) {
        const matcherIndex = baseOffset + localMatcherIndex;
        const normalizedEntry = normalizeHookMatcherEntry(entriesValue[localMatcherIndex]);
        if (!normalizedEntry) continue;
        let matcher: string | undefined;
        if (normalizedEntry.matcher !== undefined) {
          if (
            typeof normalizedEntry.matcher !== 'string' ||
            normalizedEntry.matcher.length > 200 ||
            /[\u0000-\u001f]/.test(normalizedEntry.matcher)
          ) {
            continue;
          }
          const trimmed = normalizedEntry.matcher.trim();
          if (trimmed) matcher = trimmed;
        }
        for (let handlerIndex = 0; handlerIndex < normalizedEntry.hooks.length; handlerIndex++) {
          if (totalHooks >= MAX_HOOKS_PER_FILE) break;
          const parsed = parseHookHandlerDefinition(
            normalizedEntry.hooks[handlerIndex],
            {
              event,
              scope,
              matcher,
              maxCommandChars: 2000,
              timeoutMode: 'reject',
              labelPrefix: `hooks.${event}`,
            },
            [],
          );
          if (!parsed) continue;
          entries.push({
            id: formatHookLocatorId(scope, sourceKind, event, matcherIndex, handlerIndex),
            scope,
            filePath: loaded.path,
            trusted,
            event,
            ...(matcher ? {matcher} : {}),
            matcherIndex,
            handlerIndex,
            definition: parsed.definition,
            configured: parsed.configured,
          });
          totalHooks++;
        }
      }
    }
  }
  return entries;
}

export function addStoredHook(
  loader: SettingsFileLoader,
  scope: PermissionSettingsScope,
  event: HookEventName,
  definition: HookHandlerDefinition,
  matcher?: string,
): StoredSettingsHookEntry {
  const validScope = validateHookScope(scope);
  const validEvent = validateHookEvent(event);
  const cleanMatcher = validateHookMatcher(matcher);
  const cleanDefinition = validateHookDefinition(validScope, validEvent, definition, cleanMatcher);
  let inserted: {matcherIndex: number; handlerIndex: number} | undefined;
  // Security invariant: writing a hook to repository settings (`project` / `local`) NEVER auto-trusts.
  loader.mutate(
    validScope,
    raw => {
      const hooksTable = getHooksTable(raw, 'settings', true)!;
      inserted = insertHookIntoTable(hooksTable, validEvent, cleanDefinition, cleanMatcher, false);
    },
    {preserveTrust: validScope === 'user'},
  );
  const expectedId = formatHookLocatorId(
    validScope,
    'settings',
    validEvent,
    inserted!.matcherIndex,
    inserted!.handlerIndex,
  );
  const created = listStoredHooks(loader).find(entry => entry.id === expectedId);
  if (!created) {
    throw createCosmewError('STORAGE', 'Hook was saved but could not be reloaded from settings.');
  }
  return created;
}

export function updateStoredHook(
  loader: SettingsFileLoader,
  id: string,
  event: HookEventName,
  definition: HookHandlerDefinition,
  matcher?: string,
  targetScope?: PermissionSettingsScope,
): StoredSettingsHookEntry {
  const parsedId = parseHookLocatorId(id);
  if (!parsedId) {
    throw createCosmewError('INVALID_INPUT', `Invalid hook identifier "${id}".`);
  }
  const existing = listStoredHooks(loader).find(entry => entry.id === id);
  if (!existing) {
    throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  }
  const nextScope = targetScope !== undefined ? validateHookScope(targetScope) : existing.scope;
  const validEvent = validateHookEvent(event);
  const cleanMatcher = validateHookMatcher(matcher);
  const cleanDefinition = validateHookDefinition(nextScope, validEvent, definition, cleanMatcher);

  // Moving across scopes: add to target file first, then remove from source file (rollback if remove fails).
  if (nextScope !== existing.scope) {
    const added = addStoredHook(loader, nextScope, validEvent, cleanDefinition, cleanMatcher);
    try {
      const removed = removeStoredHook(loader, id);
      if (!removed) {
        throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
      }
    } catch (error) {
      try {
        removeStoredHook(loader, added.id);
      } catch {
        /* best-effort rollback */
      }
      throw error;
    }
    return added;
  }

  const preserveTrust = nextScope === 'user';
  const mutateTarget = (change: (raw: Record<string, unknown>) => void) => {
    if (parsedId.sourceKind === 'hooks') {
      loader.mutateHooksFile(parsedId.scope as 'user' | 'project', change, {preserveTrust});
    } else {
      loader.mutate(parsedId.scope, change, {preserveTrust});
    }
  };

  // In-place update when scope, sourceKind, event, and matcher are unchanged.
  if (validEvent === existing.event && cleanMatcher === existing.matcher) {
    mutateTarget(raw => {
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
        rawEntry.hooks[parsedId.handlerIndex] = cleanDefinition;
      } else if (parsedId.handlerIndex === 0 && normalizeHookMatcherEntry(rawEntry)) {
        located.list[located.localIndex] = {
          ...(cleanMatcher ? {matcher: cleanMatcher} : {}),
          hooks: [cleanDefinition],
        };
      } else {
        throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
      }
    });
    const updated = listStoredHooks(loader).find(entry => entry.id === id);
    if (!updated) {
      throw createCosmewError('STORAGE', 'Updated hook could not be reloaded from settings.');
    }
    return updated;
  }

  // Event or matcher changed within the same file: remove old and insert new in one atomic write.
  let inserted: {matcherIndex: number; handlerIndex: number} | undefined;
  mutateTarget(raw => {
    const hooksTable = getHooksTable(raw, parsedId.sourceKind, true)!;
    const ignoreSchemaKey = parsedId.sourceKind === 'hooks' && raw.hooks === undefined;
    const removed = removeHookFromTable(
      hooksTable,
      raw,
      parsedId.sourceKind,
      parsedId.event,
      parsedId.matcherIndex,
      parsedId.handlerIndex,
      ignoreSchemaKey,
    );
    if (!removed) {
      throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
    }
    const targetTable = getHooksTable(raw, parsedId.sourceKind, true)!;
    inserted = insertHookIntoTable(targetTable, validEvent, cleanDefinition, cleanMatcher, ignoreSchemaKey);
  });
  const expectedId = formatHookLocatorId(
    parsedId.scope,
    parsedId.sourceKind,
    validEvent,
    inserted!.matcherIndex,
    inserted!.handlerIndex,
  );
  const updated = listStoredHooks(loader).find(entry => entry.id === expectedId);
  if (!updated) {
    throw createCosmewError('STORAGE', 'Updated hook could not be reloaded from settings.');
  }
  return updated;
}

export function removeStoredHook(loader: SettingsFileLoader, id: string): boolean {
  const parsedId = parseHookLocatorId(id);
  if (!parsedId) return false;
  const existing = listStoredHooks(loader).find(entry => entry.id === id);
  if (!existing) return false;
  let removed = false;
  const change = (raw: Record<string, unknown>) => {
    const hooksTable = getHooksTable(raw, parsedId.sourceKind, false);
    if (!hooksTable) return;
    const ignoreSchemaKey = parsedId.sourceKind === 'hooks' && raw.hooks === undefined;
    removed = removeHookFromTable(
      hooksTable,
      raw,
      parsedId.sourceKind,
      parsedId.event,
      parsedId.matcherIndex,
      parsedId.handlerIndex,
      ignoreSchemaKey,
    );
  };
  // Removing a hook strictly tightens permissions; preserve existing trust state.
  if (parsedId.sourceKind === 'hooks') {
    loader.mutateHooksFile(parsedId.scope as 'user' | 'project', change, {preserveTrust: true});
  } else {
    loader.mutate(parsedId.scope, change, {preserveTrust: true});
  }
  return removed;
}

export function setStoredHookEnabled(
  loader: SettingsFileLoader,
  id: string,
  enabled: boolean,
): StoredSettingsHookEntry {
  if (typeof enabled !== 'boolean') {
    throw createCosmewError('INVALID_INPUT', 'Hook enabled flag must be a boolean.');
  }
  const parsedId = parseHookLocatorId(id);
  if (!parsedId) {
    throw createCosmewError('INVALID_INPUT', `Invalid hook identifier "${id}".`);
  }
  const existing = listStoredHooks(loader).find(entry => entry.id === id);
  if (!existing) {
    throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  }
  // Disabling a hook tightens permissions (preserve trust); re-enabling a repo hook must never auto-trust.
  const preserveTrust = enabled ? parsedId.scope === 'user' : true;
  const change = (raw: Record<string, unknown>) => {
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
    } else if (parsedId.handlerIndex === 0 && isPlainRecord(rawEntry) && normalizeHookMatcherEntry(rawEntry)) {
      if (enabled) delete rawEntry.enabled;
      else rawEntry.enabled = false;
    } else {
      throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
    }
  };
  if (parsedId.sourceKind === 'hooks') {
    loader.mutateHooksFile(parsedId.scope as 'user' | 'project', change, {preserveTrust});
  } else {
    loader.mutate(parsedId.scope, change, {preserveTrust});
  }
  const updated = listStoredHooks(loader).find(entry => entry.id === id);
  if (!updated) {
    throw createCosmewError('STORAGE', 'Updated hook could not be reloaded from settings.');
  }
  return updated;
}
