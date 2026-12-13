import type {SkillMetadata} from '@cosmew/contracts';
import {SLASH_COMMANDS} from '@cosmew/sdk';
import {keymapStore} from '../../hooks/keymap/store';
import {shortcutColumns} from '../../hooks/keymap/help';
import {graphemes, stringCells} from '../../ui/text-layout';
import {helpVietnamese} from './copy';

/**
 * Shortcut table of `/help` and of the `?` footer (spec 2/7), column-major as drawn.
 * The table uses the central keymap, including user remaps, for its selected shortcuts.
 */
export function helpShortcutColumns(
  efforts = true,
  transcriptItems = false,
  vim = false,
  language: 'en' | 'vi' = 'en',
): readonly (readonly string[])[] {
  return shortcutColumns(
    keymapStore.get(),
    {efforts, transcriptItems, vim, mac: process.platform === 'darwin'},
    language === 'vi' ? helpVietnamese : undefined,
  );
}

/** Default table (with effort), kept for callers that want a constant. */
export const HELP_SHORTCUT_COLUMNS: readonly (readonly string[])[] = helpShortcutColumns();
export const HELP_INTRO =
  'Cosmew understands your codebase, makes edits with your permission, and runs commands — right from your terminal.';
export const HELP_MORE = 'For more help: see the Cosmew documentation in the repository (docs/).';

function clipToCells(text: string, maxCells: number): string {
  if (stringCells(text) <= maxCells) return text;
  if (maxCells <= 1) return maxCells <= 0 ? '' : '…';
  let result = '';
  let cells = 0;
  for (const {segment} of graphemes.segment(text)) {
    const w = stringCells(segment);
    if (cells + w > maxCells - 1) break;
    result += segment;
    cells += w;
  }
  return `${result}…`;
}

export interface ShortcutRowsOptions {
  efforts?: boolean;
  vim?: boolean;
  transcriptItems?: boolean;
  language?: 'en' | 'vi';
}

/** Rows of the table: 3 columns at >=96, 2 compact columns at 62..95, stacked below 62. */
export function shortcutRows(
  width: number,
  columnWidths: readonly number[] = [26, 33, 34],
  options: ShortcutRowsOptions = {},
): string[] {
  const columns = helpShortcutColumns(
    options.efforts ?? true,
    options.transcriptItems ?? false,
    options.vim ?? false,
    options.language,
  );
  const total = columnWidths.reduce((sum, w) => sum + w, 0);
  const threeColumnThreshold = columnWidths.length === 3 && total === 93 ? 96 : total + 4;
  if (width >= threeColumnThreshold) {
    const effectiveWidths = columns.map((column, at) => {
      const maxColCells = Math.max(0, ...column.map(cell => stringCells(cell)));
      return Math.max(columnWidths[at] ?? 0, at < columns.length - 1 ? maxColCells + 2 : maxColCells);
    });
    if (options.language !== 'vi' || effectiveWidths.reduce((sum, cells) => sum + cells, 0) <= width - 2) {
      const height = Math.max(...columns.map(c => c.length));
      return Array.from({length: height}, (_, row) =>
        columns
          .map((column, at) => {
            const cell = column[row] ?? '';
            const pad = Math.max(0, effectiveWidths[at]! - stringCells(cell));
            return `${cell}${' '.repeat(pad)}`;
          })
          .join('')
          .trimEnd(),
      );
    }
  }
  if (width >= 62) {
    const flat = columns.flat();
    const split = Math.ceil(flat.length / 2);
    const leftCol = flat.slice(0, split);
    const rightCol = flat.slice(split);
    const inner = Math.max(1, width - 2);
    const gap = 2;
    const leftWidth = Math.min(34, Math.max(24, Math.floor((inner - gap) / 2)));
    const rightWidth = Math.max(1, inner - leftWidth - gap);
    return Array.from({length: Math.max(leftCol.length, rightCol.length)}, (_, row) => {
      const left = clipToCells(leftCol[row] ?? '', leftWidth);
      const right = clipToCells(rightCol[row] ?? '', rightWidth);
      if (!right) return left;
      const pad = ' '.repeat(Math.max(0, leftWidth - stringCells(left)));
      return `${left}${pad}${' '.repeat(gap)}${right}`;
    });
  }
  return columns.flat();
}

export interface HelpCommandRow {
  id: string;
  label: string;
  description: string;
  group: string;
  arguments?: 'optional' | 'required';
}

/** Built-in commands for the `Commands` tab, in SDK order. */
export function commandRows(): HelpCommandRow[] {
  return SLASH_COMMANDS.filter(c => c.help !== false).map(c => ({
    id: c.command,
    label: `${c.command}${c.aliases.length ? ` (${c.aliases.join(', ')})` : ''}`,
    description: c.description,
    group: c.category,
    ...(c.arguments ? {arguments: c.arguments} : {}),
  }));
}

/** Built-in commands grouped consecutively by category for `ListPicker` section headers. */
export function groupedCommandRows(): HelpCommandRow[] {
  const rows = commandRows();
  const buckets = new Map<string, HelpCommandRow[]>();
  for (const row of rows) {
    let list = buckets.get(row.group);
    if (!list) buckets.set(row.group, (list = []));
    list.push(row);
  }
  return [...buckets.values()].flat();
}

/** Custom skills and prompt commands grouped by provenance for `Custom commands`. */
export function customCommandRows(skills: readonly SkillMetadata[]): HelpCommandRow[] {
  const groupFor = (skill: SkillMetadata) => {
    if (skill.pluginId) return `Plugin (${skill.pluginId})`;
    if (skill.source === 'project') return 'Project';
    if (skill.source === 'user') return 'User';
    return 'System';
  };
  const order = new Map<string, number>([
    ['Project', 0],
    ['User', 1],
    ['System', 3],
  ]);
  const mapped = skills.map(skill => ({
    id: `/${skill.name}`,
    label: `/${skill.name}`,
    description: skill.description,
    group: groupFor(skill),
  }));
  const buckets = new Map<string, HelpCommandRow[]>();
  for (const row of mapped) {
    let list = buckets.get(row.group);
    if (!list) buckets.set(row.group, (list = []));
    list.push(row);
  }
  return [...buckets.entries()]
    .sort((a, b) => (order.get(a[0]) ?? 2) - (order.get(b[0]) ?? 2) || a[0].localeCompare(b[0]))
    .flatMap(([, rows]) => rows);
}

/** The `?` table: the same columns, without the effort line for a model that advertises no effort levels. */
export function footerShortcutColumns(
  efforts: boolean,
  transcriptItems = false,
  vim = false,
  language: 'en' | 'vi' = 'en',
): readonly (readonly string[])[] {
  return helpShortcutColumns(efforts, transcriptItems, vim, language).map(column =>
    // The `?` table spells the newline key out (reference 02-shortcuts); /help abbreviates it.
    column.map(line => (line.startsWith('\\ then') ? `backslash (\\) then enter for newline` : line)),
  );
}
