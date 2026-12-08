/** @jsxImportSource @opentui/solid */
import {children, createContext, createMemo, createSignal, For, Show, useContext, type Accessor} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../contexts/input-scope';
import {useOverlay} from '../contexts/overlay';
import {useTerminalSize} from '../contexts/terminal-size';
import {useTheme} from '../contexts/theme';
import {useDialogFullScreen, useDialogRows} from './dialog-layout';
import {Box, Text} from './primitives';
import {Rule} from './rule';
import {safeText, stringCells, truncateText} from './text-line';
import {useUiTheme, type UiThemeToken} from './ui-theme';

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

const OpenDialogBodyRowsContext = createContext<Accessor<number>>(() => 12);
export const useOpenDialogBodyRows = () => useContext(OpenDialogBodyRowsContext);

export interface OpenDialogFooterAction {
  id: string;
  title: string;
  keybind?: string;
  disabled?: boolean;
  tone?: UiThemeToken;
  onTrigger?: () => void;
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

export interface OpenDialogFooterProps {
  secondary?: readonly OpenDialogFooterAction[];
  primary?: readonly OpenDialogFooterAction[];
  width: number;
  inset?: number;
  isActive?: boolean;
}

function FooterActionButton(props: {action: OpenDialogFooterAction; enabled: Accessor<boolean>}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const [hovered, setHovered] = createSignal(false);
  const interactive = () => Boolean(!props.action.disabled && props.action.onTrigger);
  const titleColor = () => {
    if (props.action.disabled) return theme.color('foregroundSubtle');
    if (props.action.tone) return ui.color(props.action.tone);
    return theme.color('foreground');
  };
  const keyColor = () => (props.action.disabled ? theme.color('foregroundSubtle') : theme.color('foregroundMuted'));

  return (
    <Box
      flexDirection="row"
      flexShrink={0}
      gap={1}
      paddingLeft={theme.colors ? 1 : 0}
      paddingRight={theme.colors ? 1 : 0}
      backgroundColor={hovered() && interactive() && theme.colors ? theme.color('selection') : undefined}
      onMouseOver={() => {
        if (interactive()) setHovered(true);
      }}
      onMouseOut={() => setHovered(false)}
      onMouseDown={event => {
        if (!isPrimaryMouseClick(event)) return;
        event.stopPropagation();
        if (props.enabled() && interactive()) props.action.onTrigger?.();
      }}
    >
      <Text
        color={titleColor()}
        dimColor={props.action.disabled}
        inverse={Boolean(hovered() && interactive() && !theme.colors)}
      >
        {safeText(props.action.title)}
      </Text>
      <Show when={props.action.keybind}>
        {keybind => (
          <Text color={keyColor()} dimColor={props.action.disabled}>
            {safeText(keybind())}
          </Text>
        )}
      </Show>
    </Box>
  );
}

function actionCells(action: OpenDialogFooterAction, padded: boolean): number {
  const titleW = stringCells(safeText(action.title));
  const keyW = action.keybind ? 1 + stringCells(safeText(action.keybind)) : 0;
  return titleW + keyW + (padded ? 2 : 0);
}

/** Full-bleed OpenCode raised footer band: secondary (dialog-level) on the left, primary (item-level) on the right. */
export function OpenDialogFooter(props: OpenDialogFooterProps) {
  const theme = useTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const inset = () => props.inset ?? openDialogInset(props.width);
  const innerWidth = () => Math.max(10, props.width - inset() * 2);

  const fitted = createMemo(() => {
    const primary = props.primary ?? [];
    const secondary = props.secondary ?? [];
    const padded = theme.colors;
    const gap = 1;
    const widthOf = (list: readonly OpenDialogFooterAction[]) =>
      list.reduce((sum, item, idx) => sum + actionCells(item, padded) + (idx > 0 ? gap : 0), 0);

    // Always prioritize primary actions; trim secondary from the right on narrow terminals.
    const visiblePrimary: OpenDialogFooterAction[] = [];
    let primaryUsed = 0;
    for (const item of primary) {
      const nextW = actionCells(item, padded) + (visiblePrimary.length > 0 ? gap : 0);
      if (visiblePrimary.length > 0 && primaryUsed + nextW > innerWidth()) break;
      visiblePrimary.push(item);
      primaryUsed += nextW;
    }

    const remainingForSecondary = Math.max(0, innerWidth() - primaryUsed - (visiblePrimary.length > 0 ? 2 : 0));
    const visibleSecondary: OpenDialogFooterAction[] = [];
    let secondaryUsed = 0;
    for (const item of secondary) {
      const nextW = actionCells(item, padded) + (visibleSecondary.length > 0 ? gap : 0);
      if (secondaryUsed + nextW > remainingForSecondary) break;
      visibleSecondary.push(item);
      secondaryUsed += nextW;
    }

    return {
      primary: visiblePrimary,
      secondary: visibleSecondary,
      total: widthOf(visiblePrimary) + widthOf(visibleSecondary),
    };
  });

  const hasAny = () => fitted().primary.length > 0 || fitted().secondary.length > 0;
  const bandBg = () => (theme.colors ? theme.color('backgroundElevated') : undefined);

  return (
    <Show when={hasAny()}>
      <Box flexDirection="column" width="100%" flexShrink={0} minWidth={0}>
        <Show when={!theme.colors}>
          <Rule width={props.width} glyph="─" />
        </Show>
        <Box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          width="100%"
          minWidth={0}
          flexShrink={0}
          paddingLeft={inset()}
          paddingRight={inset()}
          backgroundColor={bandBg()}
        >
          <Box flexDirection="row" flexShrink={1} minWidth={0} gap={1} backgroundColor={bandBg()}>
            <For each={fitted().secondary}>{action => <FooterActionButton action={action} enabled={enabled} />}</For>
          </Box>
          <Box flexDirection="row" flexShrink={0} gap={1} backgroundColor={bandBg()}>
            <For each={fitted().primary}>{action => <FooterActionButton action={action} enabled={enabled} />}</For>
          </Box>
        </Box>
      </Box>
    </Show>
  );
}

export interface OpenDialogLayoutProps {
  width: number;
  header: JSX.Element;
  tabs?: JSX.Element;
  subheader?: JSX.Element;
  detail?: JSX.Element;
  footer?: JSX.Element;
  children: JSX.Element;
  /** When embedded inside another full-viewport host (like Extensions Hub), skip outer top padding. */
  embedded?: boolean;
}

/** Full-viewport layout modeled after OpenCode's DialogLayout: clean header, flexible 1-column list body, fixed detail strip, full-bleed raised footer. */
export function OpenDialogLayout(props: OpenDialogLayoutProps) {
  const theme = useTheme();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const inset = () => openDialogInset(props.width);
  const fillViewport = () => Boolean(fullScreen() && dialogRows());

  const [topHeight, setTopHeight] = createSignal(2);
  const [detailHeight, setDetailHeight] = createSignal(0);
  const [footerHeight, setFooterHeight] = createSignal(1);

  const resolvedTabs = children(() => props.tabs);
  const resolvedSubheader = children(() => props.subheader);
  const resolvedDetail = children(() => props.detail);
  const resolvedFooter = children(() => props.footer);

  const hasNode = (resolved: Accessor<JSX.Element> & {toArray: () => JSX.Element[]}) =>
    resolved.toArray().some(node => node != null && typeof node !== 'boolean');

  const totalRows = () => dialogRows() ?? terminal().rows ?? 24;
  const bodyRows = createMemo(() => {
    const dHeight = hasNode(resolvedDetail) ? detailHeight() : 0;
    const fHeight = hasNode(resolvedFooter) ? footerHeight() : 0;
    const topPad = props.embedded ? 0 : 1;
    return Math.max(3, totalRows() - topPad - topHeight() - dHeight - fHeight);
  });

  return (
    <Box
      flexDirection="column"
      width={props.width}
      height={fillViewport() ? dialogRows() : undefined}
      maxHeight={dialogRows()}
      minWidth={0}
      minHeight={0}
      overflow="hidden"
      backgroundColor={theme.color('background')}
    >
      <Box
        flexDirection="column"
        width="100%"
        flexShrink={0}
        paddingTop={props.embedded ? 0 : 1}
        paddingLeft={inset()}
        paddingRight={inset()}
        backgroundColor={theme.color('background')}
        onSizeChange={function () {
          setTopHeight(Math.max(1, this.height - (props.embedded ? 0 : 1)));
        }}
      >
        {props.header}
        <Show when={hasNode(resolvedTabs)}>
          <Box width="100%" minWidth={0} flexShrink={0}>
            {resolvedTabs()}
          </Box>
        </Show>
        <Show when={hasNode(resolvedSubheader)}>
          <Box width="100%" minWidth={0} flexShrink={0}>
            {resolvedSubheader()}
          </Box>
        </Show>
      </Box>

      <Box
        flexDirection="column"
        width="100%"
        flexGrow={fillViewport() ? 1 : 0}
        flexShrink={1}
        minWidth={0}
        minHeight={0}
        overflow="hidden"
        backgroundColor={theme.color('background')}
      >
        <OpenDialogBodyRowsContext.Provider value={bodyRows}>{props.children}</OpenDialogBodyRowsContext.Provider>
      </Box>

      <Show when={hasNode(resolvedDetail)}>
        <Box
          flexDirection="column"
          width="100%"
          flexShrink={0}
          minWidth={0}
          backgroundColor={theme.color('background')}
          onSizeChange={function () {
            setDetailHeight(this.height);
          }}
        >
          {resolvedDetail()}
        </Box>
      </Show>

      <Show when={hasNode(resolvedFooter)}>
        <Box
          flexDirection="column"
          width="100%"
          flexShrink={0}
          minWidth={0}
          backgroundColor={theme.color('background')}
          onSizeChange={function () {
            setFooterHeight(this.height);
          }}
        >
          {resolvedFooter()}
        </Box>
      </Show>
    </Box>
  );
}
