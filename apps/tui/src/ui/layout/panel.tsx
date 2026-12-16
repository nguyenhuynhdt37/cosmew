/** @jsxImportSource @opentui/solid */
import {children, createMemo, createSignal, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box} from '../primitives/primitives';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {Rule} from '../primitives/rule';
import {useUiTheme} from '../tokens/ui-theme';
import {useDialogFullScreen, useDialogRows} from '../dialog/dialog-layout';
import {isPanelControl} from '../primitives/panel-controls';
import {SectionHeader} from './section-header';
import {StudioCloseButton} from './studio-chrome';
export interface PanelProps {
  children: JSX.Element;
  title?: string;
  subtitle?: string;
  headerExtra?: JSX.Element;
  footer?: JSX.Element;
  onClose?: () => void;
  showClose?: boolean;
  footerDivider?: boolean;
  width?: number;
  focused?: boolean;
  padding?: number;
  tone?: 'info' | 'accent';
  ruleStyle?: 'panel' | 'dialog';
  accent?: string;
}
export function Panel(props: PanelProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const overlay = useOverlay();
  const rows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const [controlsHeight, setControlsHeight] = createSignal(0);
  const [footerHeight, setFooterHeight] = createSignal(0);
  const nodes = children(() => props.children);
  const resolvedHeaderExtra = children(() => props.headerExtra);
  const hasHeaderExtra = createMemo(() =>
    resolvedHeaderExtra.toArray().some(node => node != null && typeof node !== 'boolean'),
  );
  const resolvedFooter = children(() => props.footer);
  const hasFooter = createMemo(() => resolvedFooter.toArray().some(node => node != null && typeof node !== 'boolean'));
  const bg = () => theme.color('background');
  const ruleAccent = () => props.accent ?? ui.readableRule();
  const fillViewport = () => Boolean(fullScreen() && rows());
  const sections = createMemo(() => {
    // React Children.toArray bỏ qua các phần tử con điều kiện rỗng; chúng không thể
    // trở thành vùng điều khiển fallback hay đẩy lùi footer thật.
    const resolved = nodes.toArray().filter(node => node != null && typeof node !== 'boolean');
    const firstControl = resolved.findIndex(isPanelControl);
    const split =
      firstControl < 0
        ? fillViewport() && hasFooter()
          ? resolved.length
          : Math.max(0, resolved.length - 1)
        : firstControl;
    return {body: resolved.slice(0, split), controls: resolved.slice(split)};
  });
  const effectiveControlsHeight = () => (sections().controls.length > 0 ? controlsHeight() : 0);
  const effectiveFooterHeight = () => (hasFooter() ? footerHeight() : 0);
  const expandOuter = () => Boolean(fillViewport() && hasFooter());
  const expandBody = () => Boolean(expandOuter() && sections().controls.length === 0);
  const paddingX = () => props.padding ?? (props.ruleStyle === 'dialog' ? 1 : 2);
  const showCloseControl = () =>
    Boolean(fillViewport() && !hasHeaderExtra() && props.showClose !== false && (props.width ?? 80) >= 48);
  const showFooterDivider = () =>
    Boolean(fillViewport() && hasFooter() && (rows() ?? 0) >= 18 && props.footerDivider !== false);
  return (
    <Box
      flexDirection="column"
      width={props.width}
      height={fillViewport() ? rows() : undefined}
      minWidth={0}
      overflow="hidden"
      backgroundColor={bg()}
    >
      <Rule width={props.width} color={ruleAccent()} glyph={props.ruleStyle === 'dialog' ? '─' : '▔'} />
      <Box
        flexDirection="column"
        width="100%"
        flexGrow={fillViewport() ? 1 : 0}
        paddingX={paddingX()}
        minWidth={0}
        minHeight={0}
        overflow="hidden"
        backgroundColor={bg()}
      >
        {props.title ? (
          <SectionHeader
            title={props.title}
            subtitle={props.subtitle}
            extra={
              hasHeaderExtra() ? (
                resolvedHeaderExtra()
              ) : showCloseControl() ? (
                <StudioCloseButton onClose={() => (props.onClose ? props.onClose() : overlay.close())} />
              ) : undefined
            }
            accent={ruleAccent() ?? theme.color(props.focused ? (props.tone ?? 'accent') : 'foreground')}
          />
        ) : null}
        {rows() ? (
          <>
            <Box
              flexDirection="column"
              width="100%"
              flexGrow={expandOuter() ? 1 : 0}
              flexShrink={1}
              minHeight={0}
              backgroundColor={bg()}
            >
              <Box
                flexDirection="column"
                width="100%"
                flexGrow={expandBody() ? 1 : 0}
                flexShrink={1}
                minHeight={expandBody() ? 0 : undefined}
                maxHeight={Math.max(
                  0,
                  rows()! - 1 - (props.title ? 1 : 0) - effectiveControlsHeight() - effectiveFooterHeight(),
                )}
                overflow="hidden"
                backgroundColor={bg()}
              >
                <Box
                  flexDirection="column"
                  width="100%"
                  flexGrow={expandBody() ? 1 : 0}
                  flexShrink={expandBody() ? 1 : 0}
                  minHeight={expandBody() ? 0 : undefined}
                  backgroundColor={bg()}
                >
                  {sections().body}
                </Box>
              </Box>
              <Show when={sections().controls.length > 0}>
                <Box
                  flexDirection="column"
                  width="100%"
                  flexShrink={0}
                  overflow="hidden"
                  backgroundColor={bg()}
                  onSizeChange={function () {
                    setControlsHeight(this.height);
                  }}
                >
                  {sections().controls}
                </Box>
              </Show>
            </Box>
            <Show when={hasFooter()}>
              <Box
                flexDirection="column"
                width="100%"
                flexShrink={0}
                overflow="hidden"
                backgroundColor={bg()}
                onSizeChange={function () {
                  setFooterHeight(this.height);
                }}
              >
                <Show when={showFooterDivider()}>
                  <Rule width={Math.max(4, (props.width ?? 80) - paddingX() * 2)} color={ui.color('dim')} glyph="─" />
                </Show>
                {resolvedFooter()}
              </Box>
            </Show>
          </>
        ) : (
          <>
            {nodes()}
            {resolvedFooter()}
          </>
        )}
      </Box>
    </Box>
  );
}
