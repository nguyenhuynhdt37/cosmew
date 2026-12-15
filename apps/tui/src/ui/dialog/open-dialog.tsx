/** @jsxImportSource @opentui/solid */
import {children, createContext, createMemo, createSignal, For, Show, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useDialogFullScreen, useDialogRows} from './dialog-layout';
import {isPrimaryMouseClick, openDialogInset} from './open-dialog-chrome';
import {Box, Text} from '../primitives/primitives';
import {Rule} from '../primitives/rule';
import {safeText, stringCells} from '../primitives/text-line';
import {useUiTheme, type UiThemeToken} from '../tokens/ui-theme';

export {
  isPrimaryMouseClick,
  OPEN_DIALOG_INSET,
  OpenDialogDetailStrip,
  OpenDialogHeader,
  openDialogInset,
  OpenDialogTabs,
} from './open-dialog-chrome';
export type {
  OpenDialogDetailStripProps,
  OpenDialogHeaderProps,
  OpenDialogStatusNotice,
  OpenDialogTabItem,
  OpenDialogTabsProps,
} from './open-dialog-chrome';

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
