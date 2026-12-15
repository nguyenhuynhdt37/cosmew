import {safeText} from '../../primitives/text-layout';
import type {DisplayRow, OpenDialogSelectOption} from './types';

export function optionKey<T>(option: OpenDialogSelectOption<T>, fallbackIndex: number): string {
  if (option.id) return option.id;
  if (typeof option.value === 'string' || typeof option.value === 'number') return String(option.value);
  return `${option.category ?? ''}:${option.title}:${fallbackIndex}`;
}

function scoreField(haystack: string, token: string): number {
  if (!haystack) return 0;
  if (haystack === token) return 100;
  if (haystack.startsWith(token)) return 65;
  const idx = haystack.indexOf(token);
  if (idx >= 0) {
    const prev = idx > 0 ? haystack[idx - 1] : '';
    const boundary = prev === ' ' || prev === '-' || prev === '_' || prev === '/' || prev === '.' || prev === ':';
    return boundary ? 45 : 28;
  }
  // Ordered fuzzy subsequence match.
  let h = 0;
  let gapPenalty = 0;
  let lastMatch = -1;
  for (let i = 0; i < token.length; i++) {
    const found = haystack.indexOf(token[i]!, h);
    if (found < 0) return 0;
    if (lastMatch >= 0 && found > lastMatch + 1) gapPenalty += Math.min(4, found - lastMatch - 1);
    lastMatch = found;
    h = found + 1;
  }
  return Math.max(4, 16 - Math.min(12, gapPenalty));
}

export function scoreOpenDialogOption<T>(option: OpenDialogSelectOption<T>, rawQuery: string): number {
  const normalized = rawQuery.trim().toLowerCase();
  if (!normalized) return 1;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (!tokens.length) return 1;
  const title = safeText(option.title).toLowerCase();
  const category = safeText(option.category ?? '').toLowerCase();
  const description = safeText(option.description ?? '').toLowerCase();
  const extra = safeText(option.searchText ?? '').toLowerCase();
  const combined = `${title} ${category} ${description} ${extra}`;

  let total = 0;
  for (const token of tokens) {
    const best = Math.max(
      scoreField(title, token) * 3,
      scoreField(category, token) * 1.5,
      scoreField(description, token) * 1.2,
      scoreField(extra, token),
      scoreField(combined, token) * 0.5,
    );
    if (best <= 0) return 0;
    total += best;
  }
  return total;
}

export function filterOpenDialogOptions<T>(
  options: readonly OpenDialogSelectOption<T>[],
  rawQuery: string,
  filterable: boolean,
  skipFilter: boolean,
): OpenDialogSelectOption<T>[] {
  const q = rawQuery.trim();
  const list = options.filter(option => option != null);
  if (!q || !filterable || skipFilter) return list;
  const scored: Array<{option: OpenDialogSelectOption<T>; score: number; order: number}> = [];
  for (let i = 0; i < list.length; i++) {
    const option = list[i]!;
    const score = scoreOpenDialogOption(option, q);
    if (score > 0) scored.push({option, score, order: i});
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order));
  return scored.map(item => item.option);
}

export function findSelectableOption<T>(
  list: readonly OpenDialogSelectOption<T>[],
  from: number,
  direction: 1 | -1,
): number {
  if (!list.length) return 0;
  let idx = Math.max(0, Math.min(list.length - 1, from));
  for (let step = 0; step < list.length; step++) {
    if (!list[idx]!.disabled) return idx;
    idx = (idx + direction + list.length) % list.length;
  }
  return 0;
}

export function buildDisplayRows<T>(list: readonly OpenDialogSelectOption<T>[], searching: boolean): DisplayRow<T>[] {
  const rows: DisplayRow<T>[] = [];
  let lastCategory: string | undefined;
  for (let i = 0; i < list.length; i++) {
    const option = list[i]!;
    const cat = !searching && option.category ? safeText(option.category) : undefined;
    if (cat && cat !== lastCategory) {
      rows.push({kind: 'category', label: cat, key: `cat:${cat}:${i}`});
      lastCategory = cat;
    }
    rows.push({kind: 'option', option, flatIndex: i, key: optionKey(option, i)});
  }
  return rows;
}
