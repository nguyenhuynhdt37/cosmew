/** @jsxImportSource @opentui/solid */
import {children, createEffect, createMemo, createSignal, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box} from '../primitives/primitives';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {spacing, type DialogFrameSpec} from '../tokens/design';
import {SectionHeader} from '../layout/section-header';
import {Rule} from '../primitives/rule';
import {StudioCloseButton} from '../layout/studio-chrome';
import {useUiTheme} from '../tokens/ui-theme';
import {
  BodyRows,
  DialogFullScreen,
  DialogRows,
  useDialogBodyRows,
  useDialogFullScreen,
  useDialogRows,
} from './dialog-context';
import {DialogBody} from './dialog-body';

export {DialogBody, useDialogBodyRows, useDialogFullScreen, useDialogRows};

export function LiveDialog(props: {rows?: number; fullScreen?: boolean; children: JSX.Element}) {
  const theme = useTheme();
  const parentFullScreen = useDialogFullScreen();
  const isFullScreen = () => props.fullScreen ?? parentFullScreen();
  return (
    <DialogFullScreen.Provider value={isFullScreen}>
      <DialogRows.Provider value={() => props.rows}>
        <Box
          flexDirection="column"
          width="100%"
          height={isFullScreen() && props.rows ? props.rows : undefined}
          maxHeight={props.rows}
          minHeight={0}
          flexShrink={0}
          overflow="hidden"
          backgroundColor={theme.color('background')}
        >
          {props.children}
        </Box>
      </DialogRows.Provider>
    </DialogFullScreen.Provider>
  );
}

/** Chỉ phần thân nhường hàng khi đổi kích thước. Các vùng ghim đo đúng số hàng terminal thực tế. */
export function DialogFrame(
  props: DialogFrameSpec<JSX.Element> & {
    width: number;
    accent?: string;
    ruleGlyph?: '─' | '▔' | false;
    headerExtra?: JSX.Element;
    onClose?: () => void;
    showClose?: boolean;
    footerDivider?: boolean;
  },
) {
  const rows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const overlay = useOverlay();
  const terminal = useTerminalSize();
  const theme = useTheme();
  const ui = useUiTheme();
  const [top, setTop] = createSignal(1);
  const [optionsHeight, setOptionsHeight] = createSignal(0);
  const [footerHeight, setFooterHeight] = createSignal(0);
  const resolvedOptions = children(() => props.options);
  const resolvedHeaderExtra = children(() => props.headerExtra);
  const hasHeaderExtra = createMemo(() =>
    resolvedHeaderExtra.toArray().some(node => node != null && typeof node !== 'boolean'),
  );
  const resolvedFooter = children(() => props.footer);
  const hasFooter = createMemo(() => resolvedFooter.toArray().some(node => node != null && typeof node !== 'boolean'));
  createEffect(() => {
    if (!resolvedOptions()) setOptionsHeight(0);
  });
  const fillViewport = () => Boolean(fullScreen() && rows());
  const showCloseControl = () =>
    Boolean(fillViewport() && !hasHeaderExtra() && props.showClose !== false && props.width >= 48);
  const showFooterDivider = () =>
    Boolean(fillViewport() && hasFooter() && (rows() ?? 0) >= 18 && props.footerDivider !== false);
  const available = () =>
    Math.max(
      0,
      (rows() ?? terminal().rows) - Number(props.ruleGlyph !== false) - top() - optionsHeight() - footerHeight(),
    );
  return (
    <Box
      width={props.width}
      height={fillViewport() ? rows() : undefined}
      flexDirection="column"
      flexShrink={0}
      minWidth={0}
      overflow="hidden"
      backgroundColor={theme.color('background')}
    >
      {props.ruleGlyph === false ? null : (
        <Rule width={props.width} color={props.accent} glyph={props.ruleGlyph ?? '─'} />
      )}
      <Box
        flexDirection="column"
        width="100%"
        flexGrow={fillViewport() ? 1 : 0}
        paddingX={spacing.inset}
        minWidth={0}
        minHeight={0}
        overflow="hidden"
        backgroundColor={theme.color('background')}
      >
        <Box
          flexDirection="column"
          width="100%"
          flexShrink={0}
          backgroundColor={theme.color('background')}
          onSizeChange={function () {
            setTop(this.height);
          }}
        >
          <SectionHeader
            {...props.header}
            accent={props.accent}
            extra={
              hasHeaderExtra() ? (
                resolvedHeaderExtra()
              ) : showCloseControl() ? (
                <StudioCloseButton onClose={() => (props.onClose ? props.onClose() : overlay.close())} />
              ) : undefined
            }
          />
          {props.subject}
        </Box>
        <Box
          flexDirection="column"
          width="100%"
          flexGrow={fillViewport() ? 1 : 0}
          minHeight={0}
          minWidth={0}
          backgroundColor={theme.color('background')}
        >
          <BodyRows.Provider value={available}>{props.body}</BodyRows.Provider>
          <Show when={resolvedOptions()}>
            <Box
              flexDirection="column"
              width="100%"
              flexShrink={0}
              backgroundColor={theme.color('background')}
              onSizeChange={function () {
                setOptionsHeight(this.height);
              }}
            >
              {resolvedOptions()}
            </Box>
          </Show>
        </Box>
        <Box
          flexDirection="column"
          width="100%"
          flexShrink={0}
          backgroundColor={theme.color('background')}
          onSizeChange={function () {
            setFooterHeight(this.height);
          }}
        >
          <Show when={showFooterDivider()}>
            <Rule width={Math.max(4, props.width - spacing.inset * 2)} color={ui.color('dim')} glyph="─" />
          </Show>
          {resolvedFooter()}
        </Box>
      </Box>
    </Box>
  );
}
