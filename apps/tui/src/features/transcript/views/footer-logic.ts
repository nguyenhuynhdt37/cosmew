import {safeText, stringCells} from '../../../ui/primitives/text-layout';

export interface DetailedFooterInput {
  width: number;
  toggleKey: string;
  showAllKey?: string;
  editorKey?: string;
  helpKey?: string;
  editorName?: string;
  showingAll?: boolean;
  searchActive?: boolean;
  /** Activity prefix, distinct from the transient right-hand status in B2. */
  status?: 'dialog waiting' | 'working';
  badge?: string;
  rightStatus?: string;
  virtualScroll?: boolean;
  suppressShowAll?: boolean;
  nextMatchKey?: string;
  previousMatchKey?: string;
  scrollKeys?: string;
}

const singleLine = (text: string) => safeText(text).replace(/[\r\n]/g, ' ');
function truncate(text: string, width: number): string {
  if (stringCells(text) <= width) return text;
  if (width < 1) return '';
  let clipped = '';
  for (const char of text) {
    if (stringCells(clipped + char) > width - 1) break;
    clipped += char;
  }
  return clipped + '…';
}

/** Detailed transcript footer: keep the toggle key visible at narrow widths and separate left/right cleanly. */
export function composeDetailedFooter(input: DetailedFooterInput): {left: string; right: string} {
  const {
    width,
    status,
    showingAll = false,
    searchActive = false,
    virtualScroll = true,
    suppressShowAll = false,
  } = input;
  const label = (value: string | undefined, fallback: string) => singleLine(value ?? fallback);
  const toggle = label(input.toggleKey, 'ctrl+o');
  const prefix = [status, 'Showing detailed transcript', `${toggle} to toggle`].filter(Boolean).join(' · ');
  const open = `${label(input.editorKey, 'v')} to open in ${label(input.editorName, 'editor')}`;
  const help = `${label(input.helpKey, '?')} for shortcuts`;
  const full = `${label(input.scrollKeys, '↑/↓')} to scroll · ${open} · ${help}`;
  const verbose = status ? '' : 'verbose ';
  const rightStatus = input.rightStatus ? singleLine(input.rightStatus) + ' ' : '';
  const explicitRight = Boolean(rightStatus || input.badge);
  const right = rightStatus || (input.badge ? singleLine(input.badge) + ' ' : verbose);
  // Upstream's strict fit test uses the independent status or verbose, not the search badge.
  const fits = 2 + stringCells(`${prefix} · ${full}`) + stringCells(rightStatus || verbose) < width;
  const variant = searchActive
    ? `${label(input.nextMatchKey, 'n')}/${label(input.previousMatchKey, 'N')} to navigate`
    : virtualScroll
      ? fits
        ? full
        : help
      : suppressShowAll
        ? open
        : `${label(input.showAllKey, 'ctrl+e')} to ${showingAll ? 'collapse' : 'show all'}`;
  const available = Math.max(0, Math.floor(width) - 2);
  const primary = `${prefix} · ${variant}`;
  const rightRaw = right.trimEnd();
  const fitsWith = (left: string, badgeText: string) =>
    stringCells(left) + (badgeText ? stringCells(badgeText) + 1 : 0) <= available;

  if (fitsWith(primary, rightRaw)) {
    const paddedRight = stringCells(primary) + (right ? stringCells(right) + 1 : 0) <= available ? right : rightRaw;
    return {left: primary, right: paddedRight};
  }
  if (!searchActive && fitsWith(prefix, rightRaw)) {
    const paddedRight = stringCells(prefix) + (right ? stringCells(right) + 1 : 0) <= available ? right : rightRaw;
    return {left: prefix, right: paddedRight};
  }
  const compactLeft = searchActive
    ? [status, `${toggle} back`, `${label(input.nextMatchKey, 'n')}/${label(input.previousMatchKey, 'N')} nav`]
        .filter(Boolean)
        .join(' · ')
    : [status, 'Detailed transcript', `${toggle} back`].filter(Boolean).join(' · ');
  const keptRight = explicitRight || fitsWith(compactLeft, rightRaw) ? rightRaw : '';
  const clippedRight = truncate(keptRight, available);
  const gap = clippedRight ? 1 : 0;
  return {
    left: truncate(compactLeft, Math.max(0, available - stringCells(clippedRight) - gap)),
    right: clippedRight,
  };
}
