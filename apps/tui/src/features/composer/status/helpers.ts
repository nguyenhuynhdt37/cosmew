import type {MouseEvent} from '@opentui/core';
import type {PermissionMode} from '@cosmew/contracts';
import type {DisplayMode} from '@cosmew/sdk';
import {textWidth} from '../../../platform/input/text';
import {compactShortcutLine, footerSuffix, twoColumnShortcutRows} from '../../status/logic';
import {safeText, stringCells, truncateText, wrapText} from '../../../ui/primitives/text-line';
import {
  statusOrder,
  type ComposerFooterAction,
  type StatusField,
  type StatusPart,
  type UpdateBannerLayout,
  type UpdateBannerState,
} from './types';

const compactModes: Record<PermissionMode, string> = {
  default: 'Manual',
  acceptEdits: 'Accept edits',
  plan: 'Plan',
  bypassPermissions: 'Bypass',
};

const vietnameseCompactModes: Record<PermissionMode, string> = {
  default: 'Hỏi quyền',
  acceptEdits: 'Tự duyệt sửa',
  plan: 'Lập kế hoạch',
  bypassPermissions: 'Bỏ hỏi quyền',
};

export function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export function fieldAction(field: StatusField): ComposerFooterAction | undefined {
  return field === 'shell' ? undefined : field;
}

export function partsEqual(prev: readonly StatusPart[], next: readonly StatusPart[]): boolean {
  if (prev.length !== next.length) return false;
  for (let at = 0; at < prev.length; at++) {
    const left = prev[at]!;
    const right = next[at]!;
    if (
      left.field !== right.field ||
      left.label !== right.label ||
      left.color !== right.color ||
      left.key !== right.key ||
      left.start !== right.start ||
      left.end !== right.end
    )
      return false;
  }
  return true;
}

export interface ComputeStatusPartsInput {
  width: number;
  inset: number;
  contentWidth: number;
  mode: PermissionMode;
  modeLabel: string;
  modeHint?: string;
  labelColor?: string;
  language: 'en' | 'vi';
  tr: (en: string, vi: string) => string;
  busy?: boolean;
  interruptKey?: string;
  hasContext: boolean;
  compactRemaining: number | null;
  modelId?: string;
  showHelp?: boolean;
  usage: string;
  contextOnly: string;
  tokensOnly: string;
  bash?: boolean;
  transcriptHint?: string;
  agents?: number;
  shells?: number;
  effort?: string;
  fastMode: boolean;
  goalLabel?: string;
  goalActive: boolean;
  displayMode?: DisplayMode;
  colors: {
    warning?: string;
    bashMode?: string;
    thinking?: string;
    command?: string;
    dim?: string;
  };
}

export function computeStatusParts(input: ComputeStatusPartsInput): StatusPart[] {
  const {tr} = input;
  const text = (value: string) => safeText(value).replace(/\s+/g, ' ').trim();
  const segments = new Map<
    StatusField,
    {field: StatusField; label: string; color?: string; key?: string; width: number}
  >();
  let room = Math.max(1, input.width - input.inset);
  const add = (field: StatusField, choices: string[], color?: string, key?: string) => {
    const separator = segments.size ? 3 : 0;
    const safeKey = key ? safeText(key) : undefined;
    let chosen: {label: string; width: number} | undefined;
    for (const choice of choices) {
      if (!choice) continue;
      const width = textWidth(safeKey ? `${safeKey} ${safeText(choice)}` : safeText(choice));
      if (width <= room - separator) {
        chosen = {label: choice, width};
        break;
      }
    }
    if (!chosen) return;
    segments.set(field, {field, label: chosen.label, color, key, width: chosen.width});
    room -= separator + chosen.width;
  };

  const compactMode = (input.language === 'vi' ? vietnameseCompactModes : compactModes)[input.mode];
  if (input.busy && input.width < 56) add('mode', [compactMode], input.labelColor);
  else
    add(
      'mode',
      [input.width > 24 && input.width <= 40 ? input.modeLabel.replace(/^\S+ /, '') : input.modeLabel, compactMode],
      input.labelColor,
    );

  if (input.busy) {
    const key = text(input.interruptKey ?? 'Esc').split('/')[0]!;
    if (key && key !== 'unbound')
      add('interrupt', [tr('to interrupt', 'để dừng')], undefined, key.replace(/^esc$/i, 'Esc'));
    if (!segments.has('interrupt')) add('interrupt', [tr('to interrupt', 'để dừng')], undefined, 'Ctrl+C');
  }
  const compact = input.compactRemaining;
  if (input.hasContext && compact != null && compact <= 20) {
    add(
      'compact',
      [tr(`compact in ${compact}%`, `nén sau ${compact}%`), tr(`${compact}% left`, `còn ${compact}%`)],
      input.colors.warning,
    );
  }
  if (input.modelId && room >= 7) {
    const width = Math.max(10, Math.floor(input.contentWidth / 2));
    // Chừa chỗ cho trợ giúp ở composer khi rảnh nếu cả hai nhãn đều nhận diện được.
    const helpWidth = input.showHelp && !input.busy ? textWidth(tr(' · ? help', ' · ? trợ giúp')) : 0;
    const modelRoom = room - 3 - (room - 3 >= helpWidth + 8 ? helpWidth : 0);
    add('model', [truncateText(text(input.modelId), Math.min(width, modelRoom))]);
  }
  add('usage', [input.usage, input.contextOnly, input.tokensOnly]);
  if (input.bash) add('shell', [tr('for shell mode', 'để chạy shell'), 'shell'], input.colors.bashMode, '!');
  if (input.transcriptHint) add('transcript', [text(input.transcriptHint)]);
  const taskHints = footerSuffix({agents: input.agents, shells: input.shells}, input.language);
  if (taskHints.length) add('tasks', [taskHints.join(' · '), taskHints.at(-1)!]);
  if (input.showHelp && !input.busy) add('help', [tr('help', 'trợ giúp')], undefined, '?');

  if (input.effort) add('effort', [`◐ ${text(input.effort)}`], input.colors.thinking);
  if (input.fastMode) add('fast', [tr('⚡ fast', '⚡ nhanh')], input.colors.warning);
  if (input.goalLabel)
    add('goal', [text(input.goalLabel)], input.goalActive ? input.colors.thinking : input.colors.warning);
  if (input.effort) add('effortCommand', ['/effort'], input.colors.command);
  if (input.width >= 80 && input.modeHint) add('cycleMode', [input.modeHint.trim().replace(/^\(|\)$/g, '')]);
  if (input.displayMode && input.width >= 96 && !input.busy) {
    add(
      'displayMode',
      [input.displayMode === 'inline' ? tr('inline', 'trong terminal') : tr('fullscreen', 'toàn màn hình')],
      input.colors.dim,
    );
  }

  const ordered: StatusPart[] = [];
  let cursor = 0;
  for (const field of statusOrder) {
    const segment = segments.get(field);
    if (!segment) continue;
    if (ordered.length > 0) cursor += 3;
    ordered.push({
      field: segment.field,
      label: segment.label,
      color: segment.color,
      key: segment.key,
      start: cursor,
      end: cursor + segment.width,
    });
    cursor += segment.width;
  }
  return ordered;
}

export function buildShortcutListRows(
  columns: readonly (readonly string[])[],
  outerWidth: number,
  innerWidth: number,
  tr: (en: string, vi: string) => string,
): string[] {
  if (outerWidth >= 64) {
    return twoColumnShortcutRows(columns, innerWidth);
  }
  const compact = columns.flat().map(compactShortcutLine);
  // Trên terminal dưới 64 cột, đẩy phím tắt trình soạn thảo lên trước phím tạm dừng ở trang 1 để giữ phím sửa thông dụng.
  const editIdx = compact.findIndex(line => line.includes(tr('edit', '$EDITOR')));
  const suspendIdx = compact.findIndex(line => line.includes(tr('suspend', 'tạm dừng')));
  if (editIdx > suspendIdx && suspendIdx >= 0) {
    const [editLine] = compact.splice(editIdx, 1);
    compact.splice(suspendIdx, 0, editLine!);
  }
  const result: string[] = [];
  const columnWidth = Math.floor((innerWidth - 2) / 2);
  const short = columnWidth >= 1 ? compact.filter(line => stringCells(line) <= columnWidth) : [];
  for (let at = 0; at < short.length; at += 2) {
    const left = short[at]!;
    result.push(short[at + 1] ? left + ' '.repeat(columnWidth + 2 - stringCells(left)) + short[at + 1] : left);
  }
  for (const line of compact)
    if (columnWidth < 1 || stringCells(line) > columnWidth) result.push(...wrapText(line, innerWidth));
  return result;
}

export function formatUpdateBannerLayout(
  banner: UpdateBannerState | null | undefined,
  width: number,
  canDismiss: boolean,
  inset?: number,
  language: 'en' | 'vi' = 'en',
): UpdateBannerLayout | undefined {
  if (!banner || width < 1) return undefined;
  const tr = (en: string, vi: string) => (language === 'vi' ? vi : en);
  const pad = inset !== undefined ? Math.max(0, Math.min(inset, Math.max(0, width - 1))) : width >= 4 ? 2 : 0;
  const innerWidth = Math.max(1, width - pad);
  const dismissSuffix = canDismiss ? ' · ×' : '';

  const pick = (candidates: readonly {prefix: string; command: string; tail: string; dismiss: string}[]) => {
    for (const candidate of candidates) {
      const prefixWidth = textWidth(candidate.prefix);
      const commandWidth = textWidth(candidate.command);
      const tailWidth = textWidth(candidate.tail);
      const dismissWidth = textWidth(candidate.dismiss);
      const totalWidth = prefixWidth + commandWidth + tailWidth + dismissWidth;
      if (totalWidth <= innerWidth) {
        return {
          pad,
          kind: banner.kind,
          ...candidate,
          totalWidth,
          ...(dismissWidth > 0
            ? {
                dismissStart: prefixWidth + commandWidth + tailWidth,
                dismissEnd: totalWidth,
              }
            : {}),
        };
      }
    }
    return undefined;
  };

  if (banner.kind === 'available') {
    const current = safeText(banner.currentVersion).replace(/^v/i, '').replace(/\s+/g, ' ').trim();
    const latest = safeText(banner.latestVersion).replace(/^v/i, '').replace(/\s+/g, ' ').trim();
    if (!latest) return undefined;
    const versionPair = current ? `v${current} → v${latest}` : `v${latest}`;
    const chosen = pick([
      {
        prefix: tr(`↑ Update available: ${versionPair} · `, `↑ Có bản cập nhật: ${versionPair} · `),
        command: '/update',
        tail: tr(' to upgrade', ' để cập nhật'),
        dismiss: dismissSuffix,
      },
      {
        prefix: tr(`↑ Update ${versionPair} · `, `↑ Cập nhật ${versionPair} · `),
        command: '/update',
        tail: '',
        dismiss: dismissSuffix,
      },
      {prefix: `↑ v${latest} · `, command: '/update', tail: '', dismiss: dismissSuffix},
      {prefix: `↑ v${latest} · `, command: '/update', tail: '', dismiss: ''},
    ]);
    if (chosen) return chosen;
    const fallback = truncateText(`↑ v${latest} · /update`, innerWidth);
    return {
      pad,
      kind: 'available',
      prefix: fallback,
      command: '',
      tail: '',
      dismiss: '',
      totalWidth: textWidth(fallback),
    };
  }

  const version = safeText(banner.version).replace(/^v/i, '').replace(/\s+/g, ' ').trim();
  if (!version) return undefined;
  const chosen = pick([
    {
      prefix: tr(
        `✓ Updated to v${version} · restart Cosmew to apply`,
        `✓ Đã cập nhật v${version} · khởi động lại Cosmew để áp dụng`,
      ),
      command: '',
      tail: '',
      dismiss: dismissSuffix,
    },
    {
      prefix: tr(`✓ Updated to v${version} · restart`, `✓ Đã cập nhật v${version} · khởi động lại`),
      command: '',
      tail: '',
      dismiss: dismissSuffix,
    },
    {
      prefix: tr(`✓ v${version} · restart`, `✓ v${version} · khởi động lại`),
      command: '',
      tail: '',
      dismiss: dismissSuffix,
    },
    {prefix: tr(`✓ v${version} · restart`, `✓ v${version} · khởi động lại`), command: '', tail: '', dismiss: ''},
  ]);
  if (chosen) return chosen;
  const fallback = truncateText(tr(`✓ v${version} · restart`, `✓ v${version} · khởi động lại`), innerWidth);
  return {
    pad,
    kind: 'updated',
    prefix: fallback,
    command: '',
    tail: '',
    dismiss: '',
    totalWidth: textWidth(fallback),
  };
}
