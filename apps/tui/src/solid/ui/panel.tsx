/** @jsxImportSource @opentui/solid */
import {children, createMemo, createSignal} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box, Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {safeText} from './text-line';
import {Rule} from './rule';
import {useUiTheme} from './ui-theme';
import {useDialogRows} from './dialog-layout';
import {isPanelControl} from './panel-controls';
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
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      <Rule width={props.width} color={props.accent} glyph={props.ruleStyle === 'dialog' ? '─' : '▔'} />
      <Box flexDirection="column" paddingX={props.padding ?? (props.ruleStyle === 'dialog' ? 1 : 2)} minWidth={0}>
        {props.title ? (
          <Text
            bold
            color={
              props.accent ?? ui.color('rule') ?? theme.color(props.focused ? (props.tone ?? 'accent') : 'foreground')
            }
          >
            {safeText(props.title)}
          </Text>
        ) : null}
        {rows() ? (
          <>
            <Box
              flexDirection="column"
              flexShrink={1}
              maxHeight={Math.max(0, rows()! - 1 - (props.title ? 1 : 0) - controlsHeight())}
              overflow="hidden"
            >
              <Box flexDirection="column" flexShrink={0}>
                {sections().body}
              </Box>
            </Box>
            <Box
              flexDirection="column"
              flexShrink={0}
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
