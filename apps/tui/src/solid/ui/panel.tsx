/** @jsxImportSource @opentui/solid */
import {children, createMemo, createSignal} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box} from './primitives';
import {useTheme} from '../contexts/theme';
import {Rule} from './rule';
import {useUiTheme} from './ui-theme';
import {useDialogRows} from './dialog-layout';
import {isPanelControl} from './panel-controls';
import {SectionHeader} from './section-header';
export interface PanelProps {
  children: JSX.Element;
  title?: string;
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
  const rows = useDialogRows();
  const [controlsHeight, setControlsHeight] = createSignal(0);
  const nodes = children(() => props.children);
  const sections = createMemo(() => {
    // React Children.toArray omits empty conditional children; they cannot
    // become the fallback control section or displace the real footer.
    const resolved = nodes.toArray().filter(node => node != null && typeof node !== 'boolean');
    const firstControl = resolved.findIndex(isPanelControl);
    const split = firstControl < 0 ? Math.max(0, resolved.length - 1) : firstControl;
    return {body: resolved.slice(0, split), controls: resolved.slice(split)};
  });
  const bg = () => theme.color('background');
  const ruleAccent = () => props.accent ?? ui.readableRule();
  return (
    <Box flexDirection="column" width={props.width} minWidth={0} overflow="hidden" backgroundColor={bg()}>
      <Rule width={props.width} color={ruleAccent()} glyph={props.ruleStyle === 'dialog' ? '─' : '▔'} />
      <Box
        flexDirection="column"
        width="100%"
        paddingX={props.padding ?? (props.ruleStyle === 'dialog' ? 1 : 2)}
        minWidth={0}
        overflow="hidden"
        backgroundColor={bg()}
      >
        {props.title ? (
          <SectionHeader
            title={props.title}
            accent={ruleAccent() ?? theme.color(props.focused ? (props.tone ?? 'accent') : 'foreground')}
          />
        ) : null}
        {rows() ? (
          <>
            <Box
              flexDirection="column"
              width="100%"
              flexShrink={1}
              maxHeight={Math.max(0, rows()! - 1 - (props.title ? 1 : 0) - controlsHeight())}
              overflow="hidden"
              backgroundColor={bg()}
            >
              <Box flexDirection="column" width="100%" flexShrink={0} backgroundColor={bg()}>
                {sections().body}
              </Box>
            </Box>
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
          </>
        ) : (
          nodes()
        )}
      </Box>
    </Box>
  );
}
