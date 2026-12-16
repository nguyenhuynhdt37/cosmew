/** @jsxImportSource @opentui/solid */
import {Box, Text} from '../../ui/primitives/primitives';
import {useTheme} from '../../contexts/theme';
import {useUiText} from '../../contexts/ui-language';
import {CodeBlock} from '../../ui/content/code-block';
import {DiffView} from '../../ui/content/diff';
import {useUiTheme} from '../../ui/tokens/ui-theme';

import {SAMPLE_DIFF} from '../../theme/preview-sample';
export {SAMPLE_DIFF} from '../../theme/preview-sample';

/**
 * Render trong ThemePreviewScope: mọi màu sắc đều lấy từ context cục bộ, không lấy từ theme đang kích hoạt
 * của engine, nên di chuyển con trỏ bộ chọn chỉ vẽ lại đúng khung này.
 */
export function ThemePreview(props: {
  width: number;
  compact: boolean;
  /** Terminal thấp: chỉ giữ các dòng đầu, ưu tiên phần rõ nhất trước (màu trạng thái ngay sau tiêu đề). */
  maxLines?: number;
}) {
  const theme = useTheme();
  const copy = useUiText(
    {
      preview: 'Preview',
      done: 'Done',
      warning: 'Warning',
      error: 'Error',
      info: 'Info',
      prompt: 'fix the greeting',
      update: 'Update',
      releaseNotes: 'Release notes',
      thinking: 'Thinking',
      terminalColors: 'Terminal colors',
      off: 'Off',
      colors: (count: string) => `${count} colors`,
    },
    {
      preview: 'Xem trước',
      done: 'Xong',
      warning: 'Cảnh báo',
      error: 'Lỗi',
      info: 'Thông tin',
      prompt: 'sửa lời chào',
      update: 'Cập nhật',
      releaseNotes: 'Ghi chú phát hành',
      thinking: 'Đang suy nghĩ',
      terminalColors: 'Màu terminal',
      off: 'Tắt',
      colors: (count: string) => `${count} màu`,
    },
  );
  const {engine, color} = theme;
  const ui = useUiTheme();
  const muted = () => color('foregroundMuted');
  const colors = engine.colorCapability;
  const lines = () =>
    [
      <Text bold color={color('markdownHeading')} wrap="truncate-end">
        {`${copy().preview} · ${theme.manifest.name}`}
      </Text>,
      <Text wrap="truncate-end" color={muted()}>
        <Text color={color('success')}>{`✓ ${copy().done}`}</Text> ·{' '}
        <Text color={color('warning')}>{`! ${copy().warning}`}</Text> ·{' '}
        <Text color={color('error')}>{`× ${copy().error}`}</Text> ·{' '}
        <Text color={color('info')}>{`i ${copy().info}`}</Text>
      </Text>,
      <Text wrap="truncate-end" backgroundColor={ui.color('userMessage')} color={color('foreground')}>
        {`❯ ${copy().prompt}`}
      </Text>,
      <Text wrap="truncate-end" color={color('foreground')}>
        <Text color={ui.color('toolSuccess')}>⏺ </Text>
        <Text bold>{copy().update}</Text>(<Text color={ui.color('path')}>src/app.ts</Text>)
      </Text>,
      props.compact ? null : <DiffView diff={SAMPLE_DIFF} width={props.width} language="javascript" />,
      <Text wrap="truncate-end">
        <Text bold color={color('markdownHeading')}>
          {`# ${copy().releaseNotes}`}
        </Text>
        <Text color={muted()}> · </Text>
        <Text color={color('markdownCode')}>`theme`</Text>
      </Text>,
      <Text wrap="truncate-end" color={muted()}>
        <Text color={ui.color('command')}>/config</Text> · <Text color={ui.color('bashMode')}>Bash</Text> ·{' '}
        <Text color={ui.color('thinking')}>{`✻ ${copy().thinking}`}</Text>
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
          <Text color={muted()}>{`${copy().terminalColors} `}</Text>
          <Text color={colors === 'none' ? muted() : ui.color('command')}>
            {colors === 'none' ? copy().off : colors === 'truecolor' ? 'Truecolor' : copy().colors(colors)}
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
