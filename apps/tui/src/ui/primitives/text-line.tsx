/** @jsxImportSource @opentui/solid */
import type {JSX} from '@opentui/solid';
import {Box, Text, type TextProps} from './primitives';
import {useTheme} from '../../contexts/theme';
import {safeText, RESULT_PREFIX} from './text-layout';
export {
  RESULT_INDENT,
  RESULT_PREFIX,
  emphasizeDigits,
  graphemes,
  leadingSlashCommand,
  safeText,
  stringCells,
  truncatePath,
  truncateRuns,
  truncateText,
  wrapRuns,
  wrapText,
  wrapTextPreservingSpaces,
  type WrapRun,
} from './text-layout';
export interface TextLineProps extends Omit<TextProps, 'children'> {
  children: string;
  width?: number;
}
/** Dòng văn bản đã làm sạch trong một khung duy nhất với ngắt dòng nhận biết grapheme. */
export function TextLine(props: TextLineProps) {
  return (
    <Box width={props.width === undefined ? undefined : Math.max(1, props.width)} minWidth={0}>
      <Text {...props} flexGrow={1} minWidth={0} preserveWhitespace wrap={props.wrap ?? 'wrap'}>
        {safeText(props.children)}
      </Text>
    </Box>
  );
}

export interface ResultLineProps {
  children: JSX.Element;
  width?: number;
}
/** Ký hiệu nối `  ⎿  ` kèm phần thân treo lề: các dòng ngắt luôn thẳng hàng dưới ký tự đầu tiên. */
export function ResultLine(props: ResultLineProps) {
  const {color} = useTheme();
  return (
    <Box width={props.width} minWidth={0}>
      <Text color={color('foregroundMuted')}>{RESULT_PREFIX}</Text>
      <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
        {props.children}
      </Box>
    </Box>
  );
}
