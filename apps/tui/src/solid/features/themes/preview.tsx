/** @jsxImportSource @opentui/solid */
import {Box, Text} from '../../ui';
import {useTheme} from '../../contexts/theme';
import {CodeBlock, DiffView, useUiTheme} from '../../ui';

import {SAMPLE_DIFF} from '../../../theme/preview-sample';
export {SAMPLE_DIFF} from '../../../theme/preview-sample';

/**
 * Renders under a ThemePreviewScope: every colour comes from the scoped context, never from the engine's
 * active theme, so moving the picker cursor repaints only this box.
 */
export function ThemePreview(props: {
  width: number;
  compact: boolean;
  /** Short terminals: keep only the first lines, most telling first (status colours right after the title). */
  maxLines?: number;
}) {
  const theme = useTheme();
  const {engine, color} = theme;
  const ui = useUiTheme();
  const muted = () => color('foregroundMuted');
  const colors = engine.colorCapability;
  const lines = () =>
    [
      <Text bold color={color('markdownHeading')} wrap="truncate-end">
        {`Preview · ${theme.manifest.name}`}
      </Text>,
      <Text wrap="truncate-end" color={muted()}>
        <Text color={color('success')}>✓ Done</Text> · <Text color={color('warning')}>! Warning</Text> ·{' '}
        <Text color={color('error')}>× Error</Text> · <Text color={color('info')}>i Info</Text>
      </Text>,
      <Text wrap="truncate-end" backgroundColor={ui.color('userMessage')} color={color('foreground')}>
        {'❯ fix the greeting'}
      </Text>,
      <Text wrap="truncate-end" color={color('foreground')}>
        <Text color={ui.color('toolSuccess')}>⏺ </Text>
        <Text bold>Update</Text>(<Text color={ui.color('path')}>src/app.ts</Text>)
      </Text>,
      props.compact ? null : <DiffView diff={SAMPLE_DIFF} width={props.width} language="javascript" />,
      <Text wrap="truncate-end">
        <Text bold color={color('markdownHeading')}>
          # Release notes
        </Text>
        <Text color={muted()}> · </Text>
        <Text color={color('markdownCode')}>`theme`</Text>
      </Text>,
      <Text wrap="truncate-end" color={muted()}>
        <Text color={ui.color('command')}>/config</Text> · <Text color={ui.color('bashMode')}>Bash</Text> ·{' '}
        <Text color={ui.color('thinking')}>✻ Thinking</Text>
      </Text>,
      <CodeBlock
        code={'echo "$HOME" # shell'}
        language="bash"
        label={false}
        width={props.width}
        foreground={color('foreground')}
      />,
      props.compact ? null : (
        <Text wrap="truncate-end">
          <Text color={muted()}>Terminal colors </Text>
          <Text color={colors === 'none' ? muted() : ui.color('command')}>
            {colors === 'none' ? 'Off' : colors === 'truecolor' ? 'Truecolor' : `${colors} colors`}
          </Text>
        </Text>
      ),
    ].filter(line => line !== null);
  return (
    <Box flexDirection="column" width={props.width} minWidth={0} backgroundColor={color('background')}>
      {props.maxLines === undefined ? lines() : lines().slice(0, Math.max(1, props.maxLines))}
    </Box>
  );
}
