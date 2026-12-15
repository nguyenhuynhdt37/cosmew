/** @jsxImportSource @opentui/solid */
import {children, createContext, createMemo, createSignal, Show, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useDialogFullScreen, useDialogRows} from './dialog-layout';
import {openDialogInset} from './open-dialog-chrome';
import type {OpenDialogLayoutProps} from './open-dialog-types';
import {Box} from '../primitives/primitives';

export {
  isPrimaryMouseClick,
  OPEN_DIALOG_INSET,
  OpenDialogDetailStrip,
  OpenDialogHeader,
  openDialogInset,
  OpenDialogTabs,
} from './open-dialog-chrome';
export {OpenDialogFooter} from './open-dialog-footer';
export type {
  OpenDialogDetailStripProps,
  OpenDialogFooterAction,
  OpenDialogFooterProps,
  OpenDialogHeaderProps,
  OpenDialogLayoutProps,
  OpenDialogStatusNotice,
  OpenDialogTabItem,
  OpenDialogTabsProps,
} from './open-dialog-types';

const OpenDialogBodyRowsContext = createContext<Accessor<number>>(() => 12);
export const useOpenDialogBodyRows = () => useContext(OpenDialogBodyRowsContext);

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
