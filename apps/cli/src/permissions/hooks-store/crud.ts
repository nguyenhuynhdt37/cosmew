import type {
  HookEventName,
  HookHandlerDefinition,
  PermissionSettingsScope,
  StoredSettingsHookEntry,
} from '@cosmew/contracts';
import {createCosmewError} from '../settings-io';
import type {SettingsFileLoader} from '../settings-loader';
import {
  formatHookLocatorId,
  parseHookLocatorId,
  validateHookDefinition,
  validateHookEvent,
  validateHookMatcher,
  validateHookScope,
  type ParsedHookLocatorId,
} from './locator';
import {listStoredHooks} from './reader';
import {
  getHooksTable,
  insertHookIntoTable,
  removeHookFromTable,
  replaceHookInTable,
  setHookEnabledInTable,
} from './table';

export {listStoredHooks};

function mutateHookTarget(
  loader: SettingsFileLoader,
  parsedId: ParsedHookLocatorId,
  change: (raw: Record<string, unknown>) => void,
  preserveTrust: boolean,
): void {
  if (parsedId.sourceKind === 'hooks') {
    loader.mutateHooksFile(parsedId.scope as 'user' | 'project', change, {preserveTrust});
  } else {
    loader.mutate(parsedId.scope, change, {preserveTrust});
  }
}

function reloadStoredHook(loader: SettingsFileLoader, id: string, message: string): StoredSettingsHookEntry {
  const entry = listStoredHooks(loader).find(item => item.id === id);
  if (!entry) throw createCosmewError('STORAGE', message);
  return entry;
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
  // Bất biến bảo mật: ghi hook vào settings của repository (`project` / `local`) KHÔNG BAO GIỜ tự động tin cậy.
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
  return reloadStoredHook(loader, expectedId, 'Hook was saved but could not be reloaded from settings.');
}

function moveStoredHookAcrossScopes(
  loader: SettingsFileLoader,
  id: string,
  nextScope: PermissionSettingsScope,
  validEvent: HookEventName,
  cleanDefinition: HookHandlerDefinition,
  cleanMatcher: string | undefined,
): StoredSettingsHookEntry {
  // Di chuyển giữa các phạm vi: thêm vào tệp đích trước, rồi xóa khỏi tệp nguồn (hoàn tác nếu bước xóa thất bại).
  const added = addStoredHook(loader, nextScope, validEvent, cleanDefinition, cleanMatcher);
  try {
    const removed = removeStoredHook(loader, id);
    if (!removed) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  } catch (error) {
    try {
      removeStoredHook(loader, added.id);
    } catch {
      /* hoàn tác hết mức có thể */
    }
    throw error;
  }
  return added;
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
  if (!parsedId) throw createCosmewError('INVALID_INPUT', `Invalid hook identifier "${id}".`);
  const existing = listStoredHooks(loader).find(entry => entry.id === id);
  if (!existing) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  const nextScope = targetScope !== undefined ? validateHookScope(targetScope) : existing.scope;
  const validEvent = validateHookEvent(event);
  const cleanMatcher = validateHookMatcher(matcher);
  const cleanDefinition = validateHookDefinition(nextScope, validEvent, definition, cleanMatcher);

  if (nextScope !== existing.scope) {
    return moveStoredHookAcrossScopes(loader, id, nextScope, validEvent, cleanDefinition, cleanMatcher);
  }
  const preserveTrust = nextScope === 'user';
  if (validEvent === existing.event && cleanMatcher === existing.matcher) {
    mutateHookTarget(
      loader,
      parsedId,
      raw => replaceHookInTable(raw, parsedId, id, cleanDefinition, cleanMatcher),
      preserveTrust,
    );
    return reloadStoredHook(loader, id, 'Updated hook could not be reloaded from settings.');
  }
  // Event hoặc matcher thay đổi trong cùng một tệp: xóa bản cũ và chèn bản mới trong một thao tác ghi nguyên tử.
  let inserted: {matcherIndex: number; handlerIndex: number} | undefined;
  mutateHookTarget(
    loader,
    parsedId,
    raw => {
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
      if (!removed) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
      const targetTable = getHooksTable(raw, parsedId.sourceKind, true)!;
      inserted = insertHookIntoTable(targetTable, validEvent, cleanDefinition, cleanMatcher, ignoreSchemaKey);
    },
    preserveTrust,
  );
  const expectedId = formatHookLocatorId(
    parsedId.scope,
    parsedId.sourceKind,
    validEvent,
    inserted!.matcherIndex,
    inserted!.handlerIndex,
  );
  return reloadStoredHook(loader, expectedId, 'Updated hook could not be reloaded from settings.');
}

export function removeStoredHook(loader: SettingsFileLoader, id: string): boolean {
  const parsedId = parseHookLocatorId(id);
  if (!parsedId) return false;
  const existing = listStoredHooks(loader).find(entry => entry.id === id);
  if (!existing) return false;
  let removed = false;
  // Xóa một hook chỉ siết chặt quyền hơn; giữ nguyên trạng thái tin cậy hiện có.
  mutateHookTarget(
    loader,
    parsedId,
    raw => {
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
    },
    true,
  );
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
  if (!parsedId) throw createCosmewError('INVALID_INPUT', `Invalid hook identifier "${id}".`);
  const existing = listStoredHooks(loader).find(entry => entry.id === id);
  if (!existing) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
  // Tắt hook chỉ siết chặt quyền (giữ nguyên tin cậy); bật lại hook của repo không bao giờ được tự động tin cậy.
  const preserveTrust = enabled ? parsedId.scope === 'user' : true;
  mutateHookTarget(loader, parsedId, raw => setHookEnabledInTable(raw, parsedId, id, enabled), preserveTrust);
  return reloadStoredHook(loader, id, 'Updated hook could not be reloaded from settings.');
}
