/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Match, Show, Switch} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {type PermissionMode} from '@cosmew/contracts';
import type {DisplayMode} from '@cosmew/sdk';
import {textWidth} from '../../../input/text';
import {
  compactShortcutLine,
  contextCells,
  contextLeft,
  fitShortcutWidths,
  footerSuffix,
  formatTokens,
  modeLine,
  modeParts,
  shortcutWidths,
  twoColumnShortcutRows,
} from '../status/logic';
import {compactUsage} from '../../../core/features/usage/logic';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage, useTranslateText} from '../../contexts/ui-language';
import {
  Box,
  DialogFrame,
  KeyHint,
  safeText,
  stringCells,
  Text,
  TextLine,
  truncateText,
  useUiTheme,
  wrapText,
} from '../../ui';
import {NoticeLine} from '../../ui/notices';
import {useTerminalSize} from '../../contexts/terminal-size';
import {createKeybindings} from '../../contexts/keymap';

export {contextCells, contextLeft, footerSuffix, formatTokens, modeLine, modeParts, shortcutWidths};

export type ComposerFooterAction =
  | 'mode'
  | 'cycleMode'
  | 'model'
  | 'effort'
  | 'effortCommand'
  | 'fast'
  | 'usage'
  | 'compact'
  | 'tasks'
  | 'goal'
  | 'transcript'
  | 'help'
  | 'displayMode'
  | 'interrupt';

export interface ComposerFooterProps {
  mode: PermissionMode;
  bash?: boolean;
  busy?: boolean;
  interruptKey?: string;
  model?: string;
  effort?: string;
  fastMode?: boolean;
  costUSD?: number | null;
  showHelp?: boolean;
  agents?: number;
  shells?: number;
  message?: string;
  exitKey?: string;
  remaining?: number | null;
  context?: {usedTokens: number; modelLimitTokens: number | null; remainingUntilAutoCompact?: number | null};
  transcriptHint?: string;
  goalChip?: {label: string; active: boolean};
  displayMode?: DisplayMode;
  shortcuts?: readonly (readonly string[])[];
  width: number;
  isActive?: boolean;
  onAction?: (action: ComposerFooterAction) => void;
}

const statusOrder = [
  'mode',
  'model',
  'effort',
  'fast',
  'goal',
  'usage',
  'compact',
  'interrupt',
  'shell',
  'effortCommand',
  'help',
  'tasks',
  'transcript',
  'cycleMode',
  'displayMode',
] as const;
type StatusField = (typeof statusOrder)[number];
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

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

function fieldAction(field: StatusField): ComposerFooterAction | undefined {
  return field === 'shell' ? undefined : field;
}

interface StatusPart {
  field: StatusField;
  label: string;
  color?: string;
  key?: string;
  start: number;
  end: number;
}

function partsEqual(prev: readonly StatusPart[], next: readonly StatusPart[]): boolean {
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

export function ComposerFooter(props: ComposerFooterProps) {
  const ui = useUiTheme();
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const triggerAction = (event: MouseEvent, action: ComposerFooterAction | undefined) => {
    if (!action || !props.onAction || !enabled() || !isPrimaryClick(event)) return;
    event.stopPropagation();
    props.onAction(action);
  };
  const inset = createMemo(() => (props.width <= 2 || (props.busy && props.width < 36) ? 0 : 2));
  const contentWidth = createMemo(() => Math.max(1, props.width - 2));
  const mode = createMemo(() => props.mode);
  const model = createMemo(() => props.model);
  const effort = createMemo(() => props.effort);
  const fastMode = createMemo(() => !!props.fastMode);
  const hasContext = createMemo(() => Boolean(props.context));
  const usedTokens = createMemo(() => props.context?.usedTokens);
  const modelLimitTokens = createMemo(() => props.context?.modelLimitTokens ?? null);
  const compactRemaining = createMemo(() => props.remaining ?? props.context?.remainingUntilAutoCompact ?? null);
  const goalLabel = createMemo(() => props.goalChip?.label);
  const goalActive = createMemo(() => Boolean(props.goalChip?.active));
  const displayMode = createMemo(() => props.displayMode);
  const hasAction = createMemo(() => Boolean(props.onAction));
  const usage = createMemo(() => {
    const used = usedTokens();
    return compactUsage(
      hasContext() && used !== undefined ? {usedTokens: used, modelLimitTokens: modelLimitTokens()} : undefined,
      props.costUSD,
    );
  });
  const contextOnly = createMemo(() => {
    const used = usedTokens();
    return compactUsage(
      hasContext() && used !== undefined ? {usedTokens: used, modelLimitTokens: modelLimitTokens()} : undefined,
      null,
    );
  });
  const tokensOnly = createMemo(() => {
    const used = usedTokens();
    return hasContext() && used !== undefined ? compactUsage({usedTokens: used, modelLimitTokens: null}, null) : '';
  });
  const agents = createMemo(() => props.agents);
  const shells = createMemo(() => props.shells);
  const modeInfo = createMemo(() => modeParts(mode(), language()));
  const labelColor = createMemo(() =>
    mode() === 'bypassPermissions'
      ? ui.color('bypass')
      : mode() === 'plan'
        ? ui.color('planMode')
        : mode() === 'acceptEdits'
          ? theme.color('warning')
          : ui.color('dim'),
  );
  const parts = createMemo<StatusPart[]>(
    () => {
      const text = (value: string) => safeText(value).replace(/\s+/g, ' ').trim();
      const segments = new Map<
        StatusField,
        {field: StatusField; label: string; color?: string; key?: string; width: number}
      >();
      let room = Math.max(1, props.width - inset());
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

      const modeLabel = modeInfo().label;
      const compactMode = (language() === 'vi' ? vietnameseCompactModes : compactModes)[mode()];
      if (props.busy && props.width < 56) add('mode', [compactMode], labelColor());
      else
        add(
          'mode',
          [props.width > 24 && props.width <= 40 ? modeLabel.replace(/^\S+ /, '') : modeLabel, compactMode],
          labelColor(),
        );

      if (props.busy) {
        const key = text(props.interruptKey ?? 'Esc').split('/')[0]!;
        if (key && key !== 'unbound')
          add('interrupt', [tr('to interrupt', 'để dừng')], undefined, key.replace(/^esc$/i, 'Esc'));
        if (!segments.has('interrupt')) add('interrupt', [tr('to interrupt', 'để dừng')], undefined, 'Ctrl+C');
      }
      const compact = compactRemaining();
      if (hasContext() && compact != null && compact <= 20) {
        add(
          'compact',
          [tr(`compact in ${compact}%`, `nén sau ${compact}%`), tr(`${compact}% left`, `còn ${compact}%`)],
          theme.color('warning'),
        );
      }
      const modelId = model();
      if (modelId && room >= 7) {
        const width = Math.max(10, Math.floor(contentWidth() / 2));
        // Leave room for help in the idle composer if both labels can be identified.
        const helpWidth = props.showHelp && !props.busy ? textWidth(tr(' · ? help', ' · ? trợ giúp')) : 0;
        const modelRoom = room - 3 - (room - 3 >= helpWidth + 8 ? helpWidth : 0);
        add('model', [truncateText(text(modelId), Math.min(width, modelRoom))]);
      }
      add('usage', [usage(), contextOnly(), tokensOnly()]);
      if (props.bash) add('shell', [tr('for shell mode', 'để chạy shell'), 'shell'], ui.color('bashMode'), '!');
      if (props.transcriptHint) add('transcript', [text(props.transcriptHint)]);
      const taskHints = footerSuffix({agents: agents(), shells: shells()}, language());
      if (taskHints.length) add('tasks', [taskHints.join(' · '), taskHints.at(-1)!]);
      if (props.showHelp && !props.busy) add('help', [tr('help', 'trợ giúp')], undefined, '?');

      const effortLabel = effort();
      if (effortLabel) add('effort', [`◐ ${text(effortLabel)}`], ui.color('thinking'));
      if (fastMode()) add('fast', [tr('⚡ fast', '⚡ nhanh')], theme.color('warning'));
      const goal = goalLabel();
      if (goal) add('goal', [text(goal)], goalActive() ? ui.color('thinking') : theme.color('warning'));
      if (effortLabel) add('effortCommand', ['/effort'], ui.color('command'));
      if (props.width >= 80 && modeInfo().hint)
        add('cycleMode', [
          modeInfo()
            .hint.trim()
            .replace(/^\(|\)$/g, ''),
        ]);
      const viewMode = displayMode();
      if (viewMode && props.width >= 96 && !props.busy) {
        add(
          'displayMode',
          [viewMode === 'inline' ? tr('inline', 'trong terminal') : tr('fullscreen', 'toàn màn hình')],
          ui.color('dim'),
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
    },
    [],
    {equals: partsEqual},
  );

  const handleStatusClick = (event: MouseEvent) => {
    if (!props.onAction || !enabled() || !isPrimaryClick(event)) return;
    const target = event.currentTarget ?? event.target;
    const col = event.x - (target?.x ?? inset());
    const limit = Math.max(1, props.width - inset());
    if (col < 0 || col >= limit) return;
    const hit = parts().find(part => col >= part.start && col < part.end);
    const action = hit ? fieldAction(hit.field) : undefined;
    if (!action) return;
    event.stopPropagation();
    props.onAction(action);
  };

  // Single-Text hit-tested status row keeps the hot streaming path at two Yoga nodes total.
  const statusLine = () => (
    <Box width={props.width} height={1} paddingLeft={inset()} flexShrink={0} minWidth={0}>
      <Text
        color={ui.color('dim')}
        minWidth={0}
        wrap="truncate-end"
        onMouseDown={hasAction() ? handleStatusClick : undefined}
      >
        <For each={parts()}>
          {(part, index) => (
            <Text>
              {index() ? ' · ' : ''}
              {part.key ? <KeyHint keys={part.key} label={part.label} /> : <Text color={part.color}>{part.label}</Text>}
            </Text>
          )}
        </For>
      </Text>
    </Box>
  );

  return (
    <Switch fallback={statusLine()}>
      <Match when={props.exitKey}>
        {key => (
          <Box paddingLeft={props.width >= 20 ? 2 : 0} width={props.width} flexShrink={0} minWidth={0}>
            <Text wrap="truncate-end" minWidth={0}>
              <KeyHint
                keys={props.width < 24 ? `${tr('Press', 'Nhấn')} ${key().replace('+', '-')}` : key()}
                label={props.width < 24 ? tr('again', 'lần nữa') : tr('again to exit', 'lần nữa để thoát')}
                essential
              />
            </Text>
          </Box>
        )}
      </Match>
      <Match when={props.shortcuts}>
        {columns => {
          const widths = createMemo(() => fitShortcutWidths(columns(), contentWidth()));
          return props.width >= 96 ? (
            <Box width={props.width} paddingLeft={2}>
              <For each={columns()}>
                {(column, index) => (
                  <Box
                    width={widths()[index()]}
                    paddingRight={index() < columns().length - 1 ? 2 : 0}
                    flexDirection="column"
                    minWidth={0}
                  >
                    <For each={column}>
                      {label => (
                        <Text color={ui.color('dim')} wrap="wrap">
                          {label}
                        </Text>
                      )}
                    </For>
                  </Box>
                )}
              </For>
            </Box>
          ) : (
            <ShortcutList columns={columns()} width={props.width} />
          );
        }}
      </Match>
      <Match when={props.message}>
        {message => {
          const pad = () => (props.width >= 4 ? 2 : 0);
          return (
            <Box flexDirection="column" width={props.width} minWidth={0}>
              <Box paddingLeft={pad()} width={props.width} minWidth={0}>
                <NoticeLine width={Math.max(1, props.width - pad())} text={message()} />
              </Box>
              {statusLine()}
            </Box>
          );
        }}
      </Match>
      <Match when={compactRemaining() != null && !hasContext()}>
        <Box
          width={props.width}
          paddingLeft={props.width >= 4 ? 2 : 0}
          justifyContent="flex-end"
          minWidth={0}
          onMouseDown={event => triggerAction(event, 'compact')}
        >
          <Text
            color={ui.color('dim')}
            wrap={props.width < 20 ? 'truncate-end' : 'wrap'}
            minWidth={0}
          >{`${tr('Context left until auto-compact', 'Ngữ cảnh còn lại trước khi tự nén')}: ${compactRemaining()}%`}</Text>
        </Box>
      </Match>
    </Switch>
  );
}

function ShortcutList(props: {columns: readonly (readonly string[])[]; width: number}) {
  const terminal = useTerminalSize();
  const tr = useTranslateText();
  const [offset, setOffset] = createSignal(0);
  const padding = () => (props.width >= 6 ? 1 : 0);
  const width = () => Math.max(1, props.width - padding() * 4);
  const rows = createMemo(() => {
    if (props.width >= 64) {
      return twoColumnShortcutRows(props.columns, width());
    }
    const compact = props.columns.flat().map(compactShortcutLine);
    // On sub-64 column terminals, promote editor shortcut above suspend on page 1 so common editing keys stay visible.
    const editIdx = compact.findIndex(line => line.includes(tr('edit', '$EDITOR')));
    const suspendIdx = compact.findIndex(line => line.includes(tr('suspend', 'tạm dừng')));
    if (editIdx > suspendIdx && suspendIdx >= 0) {
      const [editLine] = compact.splice(editIdx, 1);
      compact.splice(suspendIdx, 0, editLine!);
    }
    const result: string[] = [];
    const columnWidth = Math.floor((width() - 2) / 2);
    const short = columnWidth >= 1 ? compact.filter(line => stringCells(line) <= columnWidth) : [];
    for (let at = 0; at < short.length; at += 2) {
      const left = short[at]!;
      result.push(short[at + 1] ? left + ' '.repeat(columnWidth + 2 - stringCells(left)) + short[at + 1] : left);
    }
    for (const line of compact)
      if (columnWidth < 1 || stringCells(line) > columnWidth) result.push(...wrapText(line, width()));
    return result;
  });
  const available = () => Math.max(2, terminal().rows - 7);
  const clipped = () => rows().length > available();
  const limit = () => available() - Number(clipped());
  const max = () => Math.max(0, rows().length - limit());
  const first = () => Math.min(offset(), max());
  const scroll = (delta: number) => void setOffset(Math.max(0, Math.min(max(), first() + delta)));
  createKeybindings(
    {},
    {
      rawFirst: true,
      onKey: (_input, key) => {
        if (!clipped() || key.eventType === 'release' || (!key.pageUp && !key.pageDown)) return;
        scroll((key.pageUp ? -1 : 1) * limit());
        return true;
      },
    },
  );
  const ui = useUiTheme();
  return (
    <Box
      width={props.width}
      paddingX={padding()}
      minWidth={0}
      flexDirection="column"
      onMouseScroll={event => {
        if (event.scroll) scroll(event.scroll.direction === 'up' ? -1 : 1);
      }}
    >
      <DialogFrame
        width={Math.max(1, props.width - padding() * 2)}
        ruleGlyph={false}
        header={{title: tr('Shortcuts · Esc close', 'Phím tắt · Esc để đóng')}}
        body={
          <For each={rows().slice(first(), first() + limit())}>
            {label => (
              <Text color={ui.color('dim')} wrap="truncate-end" minWidth={0}>
                {label}
              </Text>
            )}
          </For>
        }
        footer={
          clipped() ? (
            <Text wrap="truncate-end" minWidth={0}>
              <KeyHint
                keys="PgUp/PgDn"
                label={tr(`· +${rows().length - limit()} more lines`, `· còn ${rows().length - limit()} dòng`)}
              />
            </Text>
          ) : undefined
        }
      />
    </Box>
  );
}

/** Count reflects backend SANDBOX_DENIED outcomes in the current turn, not an OS log monitor. */
export function SandboxBanner(props: {enabled: boolean; count: number; isActive?: boolean; onClick?: () => void}) {
  const tr = useTranslateText();
  const enabled = useInputEnabled(() => props.isActive !== false);
  return (
    <Show when={props.enabled && props.count > 0}>
      <TextLine
        onMouseDown={
          props.onClick
            ? event => {
                if (!enabled() || !isPrimaryClick(event)) return;
                event.stopPropagation();
                props.onClick?.();
              }
            : undefined
        }
      >
        {tr(
          `⧈ Sandbox blocked ${props.count} ${props.count === 1 ? 'operation' : 'operations'}`,
          `⧈ Sandbox đã chặn ${props.count} thao tác`,
        )}
      </TextLine>
    </Show>
  );
}

export type UpdateBannerState =
  | {
      kind: 'available';
      currentVersion: string;
      latestVersion: string;
    }
  | {
      kind: 'updated';
      version: string;
    };

export interface UpdateBannerProps {
  banner?: UpdateBannerState | null;
  width: number;
  inset?: number;
  isActive?: boolean;
  onUpdate?: () => void;
  onDismiss?: () => void;
}

interface UpdateBannerLayout {
  pad: number;
  kind: UpdateBannerState['kind'];
  prefix: string;
  command: string;
  tail: string;
  dismiss: string;
  totalWidth: number;
  dismissStart?: number;
  dismissEnd?: number;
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

/** Persistent single-row update notice above the footer in both Fullscreen and Inline modes. */
export function UpdateBanner(props: UpdateBannerProps) {
  const {language} = useUiLanguage();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const layout = createMemo(() =>
    formatUpdateBannerLayout(props.banner, props.width, Boolean(props.onDismiss), props.inset, language()),
  );

  const handleClick = (event: MouseEvent) => {
    const current = layout();
    if (!current || !enabled() || !isPrimaryClick(event)) return;
    const target = event.currentTarget ?? event.target;
    const col = event.x - (target?.x ?? current.pad);
    if (col < 0 || col >= current.totalWidth) return;
    event.stopPropagation();
    if (
      current.dismissStart !== undefined &&
      current.dismissEnd !== undefined &&
      col >= current.dismissStart &&
      col < current.dismissEnd &&
      props.onDismiss
    ) {
      props.onDismiss();
      return;
    }
    if (current.kind === 'available') {
      props.onUpdate?.();
    } else {
      props.onDismiss?.();
    }
  };

  return (
    <Show when={layout()}>
      {current => (
        <Box width={props.width} height={1} paddingLeft={current().pad} flexShrink={0} minWidth={0}>
          <Text
            wrap="truncate-end"
            minWidth={0}
            onMouseDown={props.onUpdate || props.onDismiss ? handleClick : undefined}
          >
            <Text color={ui.color(current().kind === 'available' ? 'accent' : 'success')}>{current().prefix}</Text>
            <Show when={current().command}>
              <Text color={ui.color('command')} bold>
                {current().command}
              </Text>
            </Show>
            <Show when={current().tail}>
              <Text color={ui.color('dim')}>{current().tail}</Text>
            </Show>
            <Show when={current().dismiss}>
              <Text color={ui.color('dim')}>{current().dismiss}</Text>
            </Show>
          </Text>
        </Box>
      )}
    </Show>
  );
}

/** Session analysis mode is independent of permission mode and the OS sandbox switch. */
export function SessionModeBanner(props: {
  mode: 'chat' | 'plan' | 'review';
  width: number;
  isActive?: boolean;
  onClick?: () => void;
}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const enabled = useInputEnabled(() => props.isActive !== false);
  return (
    <Show when={props.mode !== 'chat'}>
      <TextLine
        width={props.width}
        color={ui.color('planMode')}
        wrap="truncate-end"
        onMouseDown={
          props.onClick
            ? event => {
                if (!enabled() || !isPrimaryClick(event)) return;
                event.stopPropagation();
                props.onClick?.();
              }
            : undefined
        }
      >
        {tr(
          `${props.mode === 'review' ? 'Review' : 'Plan'} · read-only · /chat to implement`,
          `${props.mode === 'review' ? 'Đánh giá' : 'Lập kế hoạch'} · chỉ đọc · /chat để triển khai`,
        )}
      </TextLine>
    </Show>
  );
}
