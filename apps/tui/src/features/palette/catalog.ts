import {SLASH_COMMANDS, type SlashCommandDef} from '@cosmew/sdk';
import {helpVietnamese, vietnameseCommandDescriptions, vietnameseCommandTitles} from '../help/copy';
import {type KeyContext} from '../../keymap/defaults';
import {keyLabel, type Keymap} from '../../keymap/keymap';
import {displayChord, parseChord} from '../../keymap/keystroke';
import {ALL_CATEGORY, type PaletteCommandEntry} from './types';

const COMMAND_KEYBINDINGS: Readonly<
  Record<string, {context: KeyContext; action: string; alias?: Record<string, string>}>
> = {
  '/model': {context: 'Chat', action: 'chat:modelPicker'},
  '/fast': {context: 'Chat', action: 'chat:fastMode'},
  '/undo': {context: 'Chat', action: 'chat:undo', alias: {'ctrl+_': 'ctrl+shift+_'}},
};

const FIXED_COMMAND_SHORTCUTS: Readonly<Record<string, string>> = {
  '/rewind': 'esc esc',
  '/help': '?',
};

function formatBadge(label: string): string {
  return process.platform === 'darwin' ? label.replace(/\balt\+/g, 'opt+') : label;
}

export function shortcutForCommand(keymap: Keymap, item: SlashCommandDef): string | undefined {
  const names = new Set([
    item.command,
    item.command.slice(1),
    ...item.aliases,
    ...item.aliases.map(alias => alias.slice(1)),
  ]);
  for (const table of keymap.bindings.values()) {
    for (const [chordText, action] of table) {
      if (!action.startsWith('command:')) continue;
      const target = action.slice('command:'.length).trim();
      if (!names.has(target)) continue;
      const parsed = parseChord(chordText);
      const label = parsed.ok ? displayChord(parsed.value) : chordText;
      return formatBadge(label);
    }
  }
  const mapped = COMMAND_KEYBINDINGS[item.command];
  if (mapped) {
    const raw = keyLabel(keymap, mapped.context, mapped.action);
    if (raw) {
      return formatBadge(mapped.alias?.[raw] ?? raw);
    }
  }
  return FIXED_COMMAND_SHORTCUTS[item.command];
}

export const foldVietnamese = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Mark}/gu, '')
    .replace(/đ/g, 'd');

export const PALETTE_COMMANDS: readonly PaletteCommandEntry[] = SLASH_COMMANDS.filter(
  item =>
    !item.unavailable &&
    item.handler !== 'unavailable' &&
    item.autocomplete !== false &&
    (item.arguments !== 'required' || item.overlay),
).map(item => ({
  item,
  names: [item.command, ...item.aliases].map(name => name.slice(1).toLowerCase()),
  title: item.title.toLowerCase(),
  search: [item.command, ...item.aliases, item.title, item.description, item.category].join(' ').toLowerCase(),
  searchVi: foldVietnamese(
    [
      item.command,
      ...item.aliases,
      item.title,
      item.description,
      vietnameseCommandTitles[item.command],
      vietnameseCommandDescriptions[item.command],
      helpVietnamese(item.category),
    ].join(' '),
  ),
}));

export const PALETTE_CATEGORIES: readonly string[] = [
  ALL_CATEGORY,
  ...Array.from(new Set(PALETTE_COMMANDS.map(entry => entry.item.category))),
];

export function filterPaletteCommands(params: {
  category: string;
  query: string;
  busy: boolean;
  vietnamese: boolean;
  title: (item: SlashCommandDef) => string;
}): readonly PaletteCommandEntry[] {
  const pool =
    params.category === ALL_CATEGORY
      ? PALETTE_COMMANDS
      : PALETTE_COMMANDS.filter(entry => entry.item.category === params.category);
  const text = params.vietnamese ? foldVietnamese(params.query.trim()) : params.query.trim().toLowerCase();
  const busyWeight = (entry: PaletteCommandEntry) => (params.busy && !entry.item.duringRequest ? 1 : 0);
  if (!text) {
    if (!params.busy) return pool;
    return [...pool].sort((a, b) => busyWeight(a) - busyWeight(b));
  }
  const tokens = text.split(/\s+/);
  const prefix = text.replace(/^\//, '');
  const rank = ({names, title: englishTitle, item}: PaletteCommandEntry) => {
    if (names.includes(prefix)) return 0;
    if (names.some(name => name.startsWith(prefix))) return 1;
    const label = params.vietnamese ? foldVietnamese(params.title(item)) : englishTitle;
    return label.startsWith(text) ? 2 : 3;
  };
  return pool
    .filter(({search, searchVi}) => tokens.every(token => (params.vietnamese ? searchVi : search).includes(token)))
    .map(command => ({command, score: rank(command), busy: busyWeight(command)}))
    .sort((a, b) => a.busy - b.busy || a.score - b.score)
    .map(({command}) => command);
}
