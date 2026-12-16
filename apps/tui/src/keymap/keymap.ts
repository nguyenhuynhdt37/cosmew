import {DEFAULT_BINDINGS, KEY_CONTEXTS, actionsOf, isKeyContext, type KeyContext} from './defaults';
import {displayChord, formatChord, isReserved, parseChord, type Chord} from './keystroke';

/** Phím tắt hiệu lực: mặc định được phủ đè bằng tệp người dùng đã kiểm định. */
export interface Keymap {
  /** context -> chuỗi tổ hợp phím chuẩn -> action id */
  bindings: ReadonlyMap<KeyContext, ReadonlyMap<string, string>>;
  /** context -> các tiền tố tổ hợp phím chuẩn (ngắn hơn hẳn một tổ hợp đã gán) */
  prefixes: ReadonlyMap<KeyContext, ReadonlySet<string>>;
  /** Các lỗi kiểm định của tệp người dùng; phím mặc định vẫn giữ hiệu lực cho mọi mục lỗi. */
  warnings: readonly string[];
}
export interface UserBindingBlock {
  context?: unknown;
  bindings?: unknown;
}
const COMMAND_PREFIX = 'command:';

function emptyMaps() {
  return {
    bindings: new Map<KeyContext, Map<string, string>>(KEY_CONTEXTS.map(context => [context, new Map()])),
    prefixes: new Map<KeyContext, Set<string>>(KEY_CONTEXTS.map(context => [context, new Set()])),
  };
}
function rebuildPrefixes(maps: ReturnType<typeof emptyMaps>) {
  for (const [context, table] of maps.bindings) {
    const prefixes = maps.prefixes.get(context)!;
    prefixes.clear();
    for (const text of table.keys()) {
      const parts = text.split(' ');
      for (let n = 1; n < parts.length; n++) prefixes.add(parts.slice(0, n).join(' '));
    }
  }
}
export function defaultKeymap(): Keymap {
  const maps = emptyMaps();
  for (const entry of DEFAULT_BINDINGS)
    for (const keys of entry.keys) {
      const chord = parseChord(keys);
      if (chord.ok) maps.bindings.get(entry.context)!.set(formatChord(chord.value), entry.action);
    }
  rebuildPrefixes(maps);
  return {...maps, warnings: []};
}
/**
 * Phủ đè nội dung `~/.cosmew/keybindings.json`. Mọi mục không hợp lệ bị bỏ qua kèm cảnh báo và giữ nguyên mặc định
 * cho phím đó; phần còn lại của tệp vẫn áp dụng. Không bao giờ ném lỗi.
 */
export function buildKeymap(userText?: string): Keymap {
  const base = defaultKeymap();
  if (userText === undefined) return base;
  const warnings: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(userText);
  } catch (error) {
    return {...base, warnings: [`keybindings.json is not valid JSON (${(error as Error).message}); defaults kept.`]};
  }
  const blocks = (parsed as {bindings?: unknown} | null)?.bindings;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(blocks))
    return {...base, warnings: ['keybindings.json needs {"bindings": [...]}; defaults kept.']};
  const maps = emptyMaps();
  for (const [context, table] of base.bindings)
    for (const [chord, action] of table) maps.bindings.get(context)!.set(chord, action);
  const seen = new Map<string, string>();
  for (const [at, raw] of (blocks as UserBindingBlock[]).entries()) {
    const label = `bindings[${at}]`;
    if (!raw || typeof raw !== 'object' || typeof raw.context !== 'string') {
      warnings.push(`${label}: "context" must be a string.`);
      continue;
    }
    if (!isKeyContext(raw.context)) {
      warnings.push(`${label}: unknown context "${raw.context}" (known: ${KEY_CONTEXTS.join(', ')}).`);
      continue;
    }
    if (!raw.bindings || typeof raw.bindings !== 'object' || Array.isArray(raw.bindings)) {
      warnings.push(`${label}: "bindings" must be an object of key -> action.`);
      continue;
    }
    const context = raw.context;
    for (const [keys, action] of Object.entries(raw.bindings as Record<string, unknown>)) {
      const chord = parseChord(keys);
      if (!chord.ok) {
        warnings.push(`${context}: ${chord.error}`);
        continue;
      }
      if (
        chord.value.length === 1 &&
        (isReserved(chord.value[0]!) || (context === 'Vim' && formatChord(chord.value) === 'escape'))
      ) {
        warnings.push(`${context}: "${keys}" is reserved and cannot be rebound.`);
        continue;
      }
      if (action !== null && typeof action !== 'string') {
        warnings.push(`${context}: the action of "${keys}" must be a string or null.`);
        continue;
      }
      if (typeof action === 'string' && !actionsOf(context).has(action) && !action.startsWith(COMMAND_PREFIX)) {
        warnings.push(`${context}: unknown action "${action}" for "${keys}".`);
        continue;
      }
      if (action === COMMAND_PREFIX || action === `${COMMAND_PREFIX}/`) {
        warnings.push(`${context}: "${keys}" needs a command name after "command:".`);
        continue;
      }
      const canonical = formatChord(chord.value);
      const slot = `${context}\0${canonical}`;
      if (seen.has(slot)) warnings.push(`${context}: "${keys}" is bound more than once (the later entry wins).`);
      seen.set(slot, keys);
      if (action === null) maps.bindings.get(context)!.delete(canonical);
      else maps.bindings.get(context)!.set(canonical, action);
    }
  }
  rebuildPrefixes(maps);
  return {...maps, warnings};
}
export function lookup(keymap: Keymap, context: KeyContext, chord: Chord): string | undefined {
  return keymap.bindings.get(context)?.get(formatChord(chord));
}
export function hasPrefix(keymap: Keymap, context: KeyContext, chord: Chord): boolean {
  return keymap.prefixes.get(context)?.has(formatChord(chord)) ?? false;
}
/** Các tổ hợp phím được gán cho một hành động trong context, theo thứ tự bảng. */
export function chordsFor(keymap: Keymap, context: KeyContext, action: string): string[] {
  const found: string[] = [];
  for (const [text, bound] of keymap.bindings.get(context) ?? []) if (bound === action) found.push(text);
  return found;
}
/** Tổ hợp phím đầu tiên của hành động dạng văn bản trợ giúp (`ctrl+x ctrl+k`, `opt+p`), hoặc undefined nếu chưa gán. */
export function keyLabel(keymap: Keymap, context: KeyContext, action: string): string | undefined {
  const first = chordsFor(keymap, context, action)[0];
  if (!first) return undefined;
  const chord = parseChord(first);
  return chord.ok ? displayChord(chord.value) : first;
}
/** Mọi tổ hợp phím của một hành động dưới dạng văn bản trợ giúp. */
export function keyLabels(keymap: Keymap, context: KeyContext, action: string): string[] {
  return chordsFor(keymap, context, action).map(text => {
    const chord = parseChord(text);
    return chord.ok ? displayChord(chord.value) : text;
  });
}
