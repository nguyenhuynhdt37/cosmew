/** @jsxImportSource @opentui/solid */
import {children, createMemo, createSignal, For, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {Box, Text} from '../primitives/primitives';
import {Rule} from '../primitives/rule';
import {safeText, truncateText} from '../primitives/text-line';
import {useUiTheme} from '../tokens/ui-theme';

/** Horizontal inset matching OpenCode's spacious 3-cell dialog gutter on wide terminals. */
export const OPEN_DIALOG_INSET = 3;

export function openDialogInset(width: number): number {
  if (width < 52) return 1;
  if (width < 72) return 2;
  return OPEN_DIALOG_INSET;
}

export function isPrimaryMouseClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export interface OpenDialogTabItem<T extends string = string> {
  id: T;
  label: string;
  compactLabel?: string;
  count?: number;
  disabled?: boolean;
}

export interface OpenDialogHeaderProps {
  title?: string;
  subtitle?: string;
  left?: JSX.Element;
  closeLabel?: string;
  showClose?: boolean;
  onClose?: () => void;
  width: number;
  isActive?: boolean;
}

/** Single-line OpenCode-style dialog header with title or embedded search on the left and clickable `esc` on the right. */
export function OpenDialogHeader(props: OpenDialogHeaderProps) {
  const theme = useTheme();
  const overlay = useOverlay();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const [closeHovered, setCloseHovered] = createSignal(false);
  const closeLabel = () => safeText(props.closeLabel ?? 'esc');
  const closeAction = () => {
    if (!enabled()) return;
    if (props.onClose) props.onClose();
    else overlay.close();
  };
  const resolvedLeft = children(() => props.left);
  const hasLeft = createMemo(() => resolvedLeft.toArray().some(node => node != null && typeof node !== 'boolean'));

  return (
    <Box
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      width="100%"
      minWidth={0}
      flexShrink={0}
      gap={2}
    >
      <Box flexDirection="row" flexGrow={1} flexShrink={1} minWidth={0} gap={1}>
        <Show
          when={hasLeft()}
          fallback={
            <>
              <Text bold color={theme.color('foreground')} wrap="truncate-end">
                {safeText(props.title ?? '')}
              </Text>
              <Show when={props.subtitle && props.width >= 56}>
                <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                  {safeText(props.subtitle ?? '')}
                </Text>
              </Show>
            </>
          }
        >
          {resolvedLeft()}
        </Show>
      </Box>
      <Show when={props.showClose !== false}>
        <Box
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={closeHovered() && theme.colors ? theme.color('backgroundElevated') : undefined}
          onMouseOver={() => setCloseHovered(true)}
          onMouseOut={() => setCloseHovered(false)}
          onMouseDown={event => {
            if (!isPrimaryMouseClick(event)) return;
            event.stopPropagation();
            closeAction();
          }}
        >
          <Text
            color={closeHovered() ? theme.color('foreground') : theme.color('foregroundMuted')}
            inverse={Boolean(closeHovered() && !theme.colors)}
          >
            {closeLabel()}
          </Text>
        </Box>
      </Show>
    </Box>
  );
}

export interface OpenDialogTabsProps<T extends string> {
  tabs: readonly OpenDialogTabItem<T>[];
  selected: T;
  onSelect: (tab: T) => void;
  width: number;
  isActive?: boolean;
}

/** Single-line minimal tab strip inspired by OpenCode — zero heavy chrome, instant click & Tab cycling. */
export function OpenDialogTabs<T extends string>(props: OpenDialogTabsProps<T>) {
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const compact = () => props.width < 68;
  const [hovered, setHovered] = createSignal<string | undefined>();

  return (
    <Show when={props.tabs.length > 0}>
      <Box flexDirection="row" flexWrap="no-wrap" width="100%" minWidth={0} gap={compact() ? 1 : 2} flexShrink={0}>
        <For each={props.tabs}>
          {tab => {
            const active = () => tab.id === props.selected;
            const isHovered = () => hovered() === tab.id && !tab.disabled;
            const labelText = () => {
              const base = safeText(compact() && tab.compactLabel ? tab.compactLabel : tab.label);
              const withCount = tab.count !== undefined ? `${base} (${tab.count})` : base;
              if (active() && !theme.colors) return `[${withCount}]`;
              return theme.colors ? ` ${withCount} ` : withCount;
            };
            const bg = () => {
              if (!theme.colors) return undefined;
              if (active()) return theme.color('selection');
              if (isHovered()) return theme.color('backgroundElevated');
              return undefined;
            };
            const fg = () => {
              if (tab.disabled) return theme.color('foregroundSubtle');
              if (active()) return ui.color('accent');
              if (isHovered()) return theme.color('foreground');
              return theme.color('foregroundMuted');
            };
            return (
              <Box
                flexShrink={0}
                backgroundColor={bg()}
                onMouseOver={() => setHovered(() => tab.id)}
                onMouseOut={() => {
                  if (hovered() === tab.id) setHovered(undefined);
                }}
                onMouseDown={event => {
                  if (!isPrimaryMouseClick(event)) return;
                  event.stopPropagation();
                  if (enabled() && !tab.disabled) props.onSelect(tab.id);
                }}
              >
                <Text
                  bold={active()}
                  inverse={Boolean(active() && !theme.colors)}
                  dimColor={tab.disabled}
                  color={fg()}
                  wrap="truncate-end"
                >
                  {labelText()}
                </Text>
              </Box>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}

export interface OpenDialogStatusNotice {
  text: string;
  tone?: 'info' | 'success' | 'warning' | 'error';
  busy?: boolean;
}

export interface OpenDialogDetailStripProps {
  lines?: readonly string[];
  notice?: OpenDialogStatusNotice;
  width: number;
  inset: number;
}

/** Fixed-footprint 1–3 line detail strip above the footer so item context and status never shift the list. */
export function OpenDialogDetailStrip(props: OpenDialogDetailStripProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const innerWidth = () => Math.max(8, props.width - props.inset * 2);
  const visibleLines = createMemo(() =>
    (props.lines ?? [])
      .map(line => safeText(line).replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, props.notice ? 2 : 3),
  );
  const hasContent = createMemo(() => Boolean(props.notice?.text) || visibleLines().length > 0);
  const noticeColor = () => {
    const tone = props.notice?.tone ?? 'info';
    if (tone === 'error') return ui.color('error');
    if (tone === 'warning') return ui.color('warning');
    if (tone === 'success') return ui.color('success');
    return ui.color('accent');
  };

  return (
    <Show when={hasContent()}>
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexShrink={0}
        paddingLeft={props.inset}
        paddingRight={props.inset}
        backgroundColor={theme.color('background')}
      >
        <Rule width={innerWidth()} color={theme.color('border')} glyph="─" />
        <Show when={props.notice?.text}>
          {text => (
            <Text color={noticeColor()} bold={props.notice?.tone === 'error'} wrap="truncate-end">
              {truncateText(`${props.notice?.busy ? '… ' : ''}${safeText(text())}`, innerWidth())}
            </Text>
          )}
        </Show>
        <For each={visibleLines()}>
          {(line, index) => (
            <Text
              color={index() === 0 ? theme.color('foreground') : theme.color('foregroundMuted')}
              wrap="truncate-end"
            >
              {truncateText(line, innerWidth())}
            </Text>
          )}
        </For>
      </Box>
    </Show>
  );
}
