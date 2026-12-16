import {
  HOOK_EVENTS,
  hookDefinitionToConfigured,
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  parseHookHandlerDefinition,
  type HookHandlerDefinition,
  type HookMatcherEntry,
  type HooksConfig,
} from '@cosmew/contracts';
import {isRecord, type ParsedHookSnippetEntry, type ParsedHookSnippetResult, type SettingsFile} from './types';

const MAX_HOOK_SNIPPET_BYTES = 256 * 1024;
const MAX_SNIPPET_ENTRIES = 50;

/** Phân tích đối tượng `HooksConfig` đã chuẩn hoá (hỗ trợ bí danh như `dsh` và mục matcher rút gọn). */
export function parseHooksRecord(
  hooksRaw: Record<string, unknown>,
  diagnostics: string[],
  labelPrefix = 'hooks',
  ignoreSchemaKey = false,
): HooksConfig {
  const out: HooksConfig = {};
  let totalHooks = 0;
  const MAX_HOOKS_PER_FILE = 50;
  for (const [eventName, entriesValue] of Object.entries(hooksRaw)) {
    if (ignoreSchemaKey && eventName === '$schema' && typeof entriesValue === 'string') continue;
    const event = normalizeHookEventName(eventName);
    if (!event) {
      diagnostics.push(`${labelPrefix}.${eventName} is not a supported hook event`);
      continue;
    }
    if (!Array.isArray(entriesValue)) {
      diagnostics.push(`${labelPrefix}.${event} must be an array`);
      continue;
    }
    const parsedEntries: HookMatcherEntry[] = [];
    for (const rawEntry of entriesValue) {
      const entryValue = normalizeHookMatcherEntry(rawEntry);
      if (!entryValue) {
        diagnostics.push(`${labelPrefix}.${event}: ignored invalid matcher entry`);
        continue;
      }
      let matcher: string | undefined;
      if (entryValue.matcher !== undefined) {
        if (
          typeof entryValue.matcher !== 'string' ||
          entryValue.matcher.length > 200 ||
          /[\u0000-\u001f]/.test(entryValue.matcher)
        ) {
          diagnostics.push(`${labelPrefix}.${event}: ignored entry with invalid matcher`);
          continue;
        }
        const trimmed = entryValue.matcher.trim();
        if (trimmed) matcher = trimmed;
      }
      const parsedHooks: HookHandlerDefinition[] = [];
      for (const hookValue of entryValue.hooks) {
        if (totalHooks >= MAX_HOOKS_PER_FILE) {
          diagnostics.push(`${labelPrefix}: ignored entries beyond limit of ${MAX_HOOKS_PER_FILE}`);
          break;
        }
        const parsed = parseHookHandlerDefinition(
          hookValue,
          {
            event,
            scope: 'user',
            matcher,
            maxCommandChars: 2000,
            timeoutMode: 'reject',
            labelPrefix: `${labelPrefix}.${event}`,
          },
          diagnostics,
        );
        if (!parsed) continue;
        parsedHooks.push(parsed.definition);
        totalHooks++;
      }
      if (parsedHooks.length) {
        parsedEntries.push({...(matcher ? {matcher} : {}), hooks: parsedHooks});
      }
    }
    if (parsedEntries.length) {
      out[event] = [...(out[event] ?? []), ...parsedEntries];
    }
  }
  return out;
}

/**
 * Phân tích tệp `hooks.json` độc lập (dạng `{hooks: {...}}` của Claude hoặc `{PreToolUse: [...]}` gốc của Codex / DeepSeek `dsh`).
 */
export function parseStandaloneHooksFile(text: string): {
  hooks: HooksConfig;
  diagnostics: string[];
} {
  const diagnostics: string[] = [];
  if (!text.trim()) return {hooks: {}, diagnostics};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {hooks: {}, diagnostics: ['not valid JSON; the file is ignored']};
  }
  if (!isRecord(raw)) return {hooks: {}, diagnostics: ['the top level must be an object; the file is ignored']};
  if (raw.hooks !== undefined) {
    if (!isRecord(raw.hooks)) return {hooks: {}, diagnostics: ['hooks must be an object']};
    return {hooks: parseHooksRecord(raw.hooks, diagnostics, 'hooks'), diagnostics};
  }
  return {hooks: parseHooksRecord(raw, diagnostics, 'hooks', true), diagnostics};
}

function stripSnippetCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```')) return trimmed;
  const match = /^```(?:jsonc?|json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return match ? match[1]!.trim() : trimmed;
}

function flattenHooksConfigEntries(hooks: HooksConfig): ParsedHookSnippetEntry[] {
  const entries: ParsedHookSnippetEntry[] = [];
  for (const event of HOOK_EVENTS) {
    for (const entry of hooks[event] ?? []) {
      for (const definition of entry.hooks) {
        entries.push({
          event,
          ...(entry.matcher ? {matcher: entry.matcher} : {}),
          definition,
          configured: hookDefinitionToConfigured('user', event, entry.matcher, definition),
        });
      }
    }
  }
  return entries;
}

function parseSingleEventHookObject(
  rawObj: Record<string, unknown>,
  problems: string[],
  labelPrefix: string,
): ParsedHookSnippetEntry[] {
  const rawEvent = rawObj.event;
  if (typeof rawEvent !== 'string' || !rawEvent.trim()) {
    problems.push(`${labelPrefix}.event must be a supported hook event name`);
    return [];
  }
  const event = normalizeHookEventName(rawEvent.trim());
  if (!event) {
    problems.push(`${labelPrefix}.event "${rawEvent}" is not a supported hook event`);
    return [];
  }
  const entryCandidate: Record<string, unknown> = {...rawObj};
  delete entryCandidate.event;
  const normalizedRawEntry =
    isRecord(entryCandidate.definition) && entryCandidate.hooks === undefined
      ? {
          ...(entryCandidate.matcher !== undefined ? {matcher: entryCandidate.matcher} : {}),
          hooks: [entryCandidate.definition],
        }
      : entryCandidate;
  const hooks = parseHooksRecord({[event]: [normalizedRawEntry]}, problems, labelPrefix);
  return flattenHooksConfigEntries(hooks);
}

/**
 * Phân tích đoạn JSON hook dán vào theo mọi định dạng phổ biến:
 * - `{ "hooks": { "PreToolUse": [...] } }`
 * - `{ "PreToolUse": [...] }`
 * - một đối tượng hook đơn (hoặc mảng đối tượng) mang trường `"event"`.
 */
export function parseHooksSnippet(rawText: string): ParsedHookSnippetResult {
  if (typeof rawText !== 'string') {
    return {entries: [], problems: ['Hook snippet must be a string.']};
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_HOOK_SNIPPET_BYTES) {
    return {entries: [], problems: ['Hook snippet exceeds 256 KiB size limit.']};
  }
  const stripped = stripSnippetCodeFence(rawText);
  if (!stripped) {
    return {entries: [], problems: ['Hook snippet is empty.']};
  }
  let raw: unknown;
  try {
    raw = JSON.parse(stripped);
  } catch {
    return {entries: [], problems: ['Snippet is not valid JSON.']};
  }
  const problems: string[] = [];
  if (Array.isArray(raw)) {
    const entries: ParsedHookSnippetEntry[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (entries.length >= MAX_SNIPPET_ENTRIES) {
        problems.push(`snippet: ignored entries beyond limit of ${MAX_SNIPPET_ENTRIES}`);
        break;
      }
      const item = raw[i];
      if (!isRecord(item)) {
        problems.push(`snippet[${i}]: ignored non-object hook entry`);
        continue;
      }
      const parsed = parseSingleEventHookObject(item, problems, `snippet[${i}]`);
      for (const entry of parsed) {
        if (entries.length >= MAX_SNIPPET_ENTRIES) {
          problems.push(`snippet: ignored entries beyond limit of ${MAX_SNIPPET_ENTRIES}`);
          break;
        }
        entries.push(entry);
      }
    }
    return {entries, problems};
  }
  if (!isRecord(raw)) {
    return {entries: [], problems: ['Hook snippet must be a JSON object.']};
  }
  if (typeof raw.event === 'string') {
    return {entries: parseSingleEventHookObject(raw, problems, 'snippet'), problems};
  }
  if (raw.hooks !== undefined) {
    if (!isRecord(raw.hooks)) {
      return {entries: [], problems: ['hooks must be an object']};
    }
    const hooks = parseHooksRecord(raw.hooks, problems, 'hooks');
    return {entries: flattenHooksConfigEntries(hooks), problems};
  }
  const hooks = parseHooksRecord(raw, problems, 'hooks', true);
  return {entries: flattenHooksConfigEntries(hooks), problems};
}

/** Tổng số command hook được cấu hình trong tệp settings đã phân tích. */
export function countSettingsHooks(file: SettingsFile): number {
  let count = 0;
  for (const event of HOOK_EVENTS) {
    for (const entry of file.hooks[event] ?? []) count += entry.hooks.length;
  }
  return count;
}
